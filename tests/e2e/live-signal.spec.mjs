// End-to-end test for the live signal: what a colleague changes shows at
// once, without waiting for the poll.
// Needs a running dev stack with live samenwerken on, in the backend
// (LIVE_ENABLED=true) and in the frontend (liveEnabled in the runtime config),
// and with typing together off: that has typing-together.spec.mjs.
// Usage: node tests/e2e/live-signal.spec.mjs
//
// Two browser contexts play Sam and Noor, the two members of the seeded
// project. Noor changes things, Sam watches.

import { chromium } from 'playwright'

const FRONTEND_URL = process.env.E2E_FRONTEND_URL || 'https://mybee.snapper-fort.ts.net:8443'
const ARRIVE_TIMEOUT_MS = 15_000
// A connected tab polls every 30 seconds, and a signal brings the next poll
// forward to ten seconds after the previous one, plus a random wait of at
// most a second. A change made between 11 and 24 seconds after the watcher's
// last poll can only show within SOON_MS through the signal.
const QUIET_MIN_MS = 11_000
const QUIET_MAX_MS = 24_000
const AUTHOR_MAX_MS = 20_000
const SLOW_POLL_MS = 30_000
const SOON_MS = 3_000
const STEPS = 'nav[aria-label="Stappen navigatie"]'
const HEADER = 'nldd-button[start-icon="person-2"]'
// The first open text field of a step: nldd-text-editor, with a
// contenteditable in its shadow root.
const OPEN_TEXT = 'nldd-text-editor [contenteditable="true"]'
const COMMENTS = '.comment-field-label__btn'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function login(context, email, password) {
  const page = await context.newPage()
  await page.goto(FRONTEND_URL)
  await page.waitForLoadState('networkidle')

  // The frontend uses onLoad='check-sso', so the login button has to be clicked.
  await page.getByRole('button', { name: /inloggen/i }).first().click()
  await page.waitForURL(/\/realms\/invulhulpen\/protocol\/openid-connect\/auth/, { timeout: 15_000 })

  await page.fill('input[name="username"]', email)
  await page.fill('input[name="password"]', password)
  await Promise.all([
    page.waitForURL(u => !u.toString().includes('/realms/'), { timeout: 15_000 }),
    page.click('input[type="submit"], button[type="submit"]'),
  ])
  await page.waitForLoadState('networkidle')
  return page
}

async function openDpiaAssessment(page) {
  await page.goto(`${FRONTEND_URL}/projecten`)
  // Not networkidle from here on: the live connection keeps the network busy.
  // Click the card, not the text in it: nldd-card[href] lays an anchor over
  // its content.
  await page.locator('nldd-card:has-text("Cameratoezicht Stationsgebied")').first().click()
  const dpiaItem = page.locator('nldd-card[href^="/assessment/"]:has-text("DPIA")').first()
  await dpiaItem.waitFor({ state: 'visible', timeout: 10_000 })
  await dpiaItem.click()
  await page.waitForURL(/\/assessment\//, { timeout: 10_000 })
  await page.locator(STEPS).waitFor({ state: 'visible', timeout: 15_000 })
}

// The moments a page asked the backend whether something changed.
function watchPolls(page) {
  const polls = []
  page.on('request', (request) => {
    if (/\/sync(\?|$)/.test(request.url())) polls.push(Date.now())
  })
  return polls
}

const sinceLast = (polls) => Date.now() - polls[polls.length - 1]

// Waits for a moment at which the watcher is far from a poll of its own, and
// the one who makes the change is not about to poll either.
async function untilQuiet(watcher, author) {
  const end = Date.now() + 90_000
  for (;;) {
    const quiet = sinceLast(watcher) >= QUIET_MIN_MS && sinceLast(watcher) <= QUIET_MAX_MS
    if (quiet && sinceLast(author) <= AUTHOR_MAX_MS) return
    if (Date.now() > end) throw new Error('no quiet moment between two polls in 90 s: is the live connection up?')
    await wait(200)
  }
}

// The watcher asked once since `before`, and earlier than its own slow poll
// would have.
function askedOnceBecauseOfTheSignal(polls, before, what) {
  const asked = polls.length - before
  if (asked !== 1) throw new Error(`Sam asked ${asked} times for one ${what}`)
  const gap = polls[before] - polls[before - 1]
  if (gap > SLOW_POLL_MS - 2_000) throw new Error(`Sam's poll came ${gap} ms after the previous one: that is the slow poll, not the signal`)
}

async function runTests() {
  console.log(`E2E live signal test - ${FRONTEND_URL}\n`)

  const browser = await chromium.launch({
    headless: true,
    args: ['--ignore-certificate-errors'],
  })

  const passed = []
  const failed = []

  async function test(name, fn) {
    process.stdout.write(`  ${name}... `)
    try {
      const note = await fn()
      passed.push(name)
      console.log(note ? `✓ (${note})` : '✓')
    } catch (e) {
      failed.push({ name, error: e.message })
      console.log('✗')
      console.log(`    ${e.message.split('\n')[0]}`)
    }
  }

  const samCtx = await browser.newContext({ ignoreHTTPSErrors: true })
  const noorCtx = await browser.newContext({ ignoreHTTPSErrors: true })

  try {
    const samPage = await login(samCtx, 'sam@example.com', 'welkom123')
    const noorPage = await login(noorCtx, 'noor@example.com', 'welkom123')
    const samPolls = watchPolls(samPage)
    const noorPolls = watchPolls(noorPage)
    await openDpiaAssessment(samPage)
    await openDpiaAssessment(noorPage)
    if (samPage.url() !== noorPage.url()) {
      throw new Error(`Sam and Noor are not in the same assessment: ${samPage.url()} and ${noorPage.url()}`)
    }
    for (const page of [samPage, noorPage]) {
      await page.locator(STEPS).getByText('1. Voorstel', { exact: true }).click()
      await page.locator(OPEN_TEXT).first().waitFor({ state: 'visible', timeout: 10_000 })
    }

    await test('Both are on the live connection', async () => {
      await samPage.locator(HEADER, { hasText: /Ook aanwezig: Noor/ })
        .waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
      await noorPage.locator(HEADER, { hasText: /Ook aanwezig: Sam/ })
        .waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
    })

    await test('A comment Noor places shows at Sam at once', async () => {
      const samButton = samPage.locator(COMMENTS).first()
      const before = await samButton.getAttribute('accessible-label')
      await noorPage.locator(COMMENTS).first().click()
      const field = noorPage.locator('nldd-multi-line-text-field[accessible-label="Nieuwe opmerking schrijven"] textarea')
      await field.waitFor({ state: 'visible', timeout: 5_000 })
      await field.fill(`Klopt deze grondslag? ${Date.now()}`)

      await untilQuiet(samPolls, noorPolls)
      const pollsBefore = samPolls.length
      const posted = noorPage.waitForResponse((r) => /\/comments$/.test(r.url()) && r.request().method() === 'POST')
      await noorPage.locator('nldd-button[text="Plaats"]').click()
      const status = (await posted).status()
      if (status !== 201 && status !== 200) throw new Error(`placing the comment gave HTTP ${status}`)
      const placed = Date.now()

      while (await samButton.getAttribute('accessible-label') === before) {
        if (Date.now() - placed > SOON_MS) throw new Error(`Sam does not see the comment ${SOON_MS} ms after it was placed`)
        await wait(50)
      }
      const after = Date.now() - placed
      askedOnceBecauseOfTheSignal(samPolls, pollsBefore, 'comment')
      return `${after} ms after it was placed`
    })

    await test('An answer Noor saves reaches Sam at once, and Noor\'s own tab fetches nothing for it', async () => {
      const value = `Signaal ${Date.now()}`
      const noorField = noorPage.locator(OPEN_TEXT).first()
      const samField = samPage.locator(OPEN_TEXT).first()
      // The notice for a change in the step Sam has open, by its own words.
      const told = samPage.locator('nldd-notification[text^="Een collega heeft een wijziging gemaakt in"]')

      await untilQuiet(samPolls, noorPolls)
      const samBefore = samPolls.length
      const noorBefore = noorPolls.length
      const saved = noorPage.waitForResponse((r) => /\/api\/v1\/assessments\/[^/]+$/.test(r.url()) && r.request().method() === 'PUT')
      await noorField.fill(value)
      await noorField.blur()
      const status = (await saved).status()
      if (status !== 200) throw new Error(`saving the answer gave HTTP ${status}`)
      const savedAt = Date.now()

      // Sam gets the new text in the field, or is told that Noor changed it.
      for (;;) {
        const shown = (await samField.innerText().catch(() => '')).trim() === value
        if (shown || await told.first().isVisible().catch(() => false)) break
        if (Date.now() - savedAt > SOON_MS) throw new Error(`Sam does not see the answer ${SOON_MS} ms after it was saved`)
        await wait(50)
      }
      const after = Date.now() - savedAt
      askedOnceBecauseOfTheSignal(samPolls, samBefore, 'answer')

      await wait(SOON_MS)
      const own = noorPolls.length - noorBefore
      if (own !== 0) throw new Error(`Noor's tab asked ${own} times after her own save`)
      return `${after} ms after it was saved`
    })
  } finally {
    await samCtx.close()
    await noorCtx.close()
    await browser.close()
  }

  console.log(`\n${passed.length} passed, ${failed.length} failed`)
  if (failed.length > 0) {
    for (const f of failed) console.log(`  ✗ ${f.name}: ${f.error}`)
    process.exit(1)
  }
}

runTests().catch((e) => {
  console.error('Fatal:', e)
  process.exit(2)
})
