// End-to-end test for live presence: who else is in the assessment, in which
// step and at which field.
// Needs a running dev stack with live samenwerken on, in the backend
// (LIVE_ENABLED=true) and in the frontend (liveEnabled in the runtime config).
// Usage: node tests/e2e/presence.spec.mjs
//
// Two browser contexts play Sam and Noor, the two members of the seeded project.
// Noor is its owner and Sam can only place comments.
//
// Someone who leaves here closes the connection properly. A connection that
// goes without a close (a laptop that sleeps, a network that drops) is not
// played: until the server notices, that colleague can show at two places.

import { chromium } from 'playwright'

const FRONTEND_URL = process.env.E2E_FRONTEND_URL || 'https://mybee.snapper-fort.ts.net:8443'
// Logging in on the connection, the session signal and the first awareness
// round all have to pass before someone shows.
const ARRIVE_TIMEOUT_MS = 15_000
// The frontend keeps someone who dropped out listed for 8 seconds, on top of
// the time the server takes to notice the closed connection.
const LEAVE_TIMEOUT_MS = 45_000
// A connection that drops is tried again after one to five seconds. Someone
// who is gone stays listed for 8 seconds, so a reconnect that works never
// shows as a colleague leaving. Watched for longer than the 15 seconds after
// which presence renews itself: before the fix both sides lost each other
// until then.
const RECONNECT_TIMEOUT_MS = 8_000
const RECONNECT_WATCH_MS = 20_000
const STEPS = 'nav[aria-label="Stappen navigatie"]'
// The button under the title that names who else is there.
const HEADER = 'nldd-button[start-icon="person-2"]'
// The first open text field of a step: nldd-text-editor, with a
// contenteditable in its shadow root.
const OPEN_TEXT = 'nldd-text-editor [contenteditable="true"]'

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

async function goToStep(page, label) {
  await page.locator(STEPS).getByText(label, { exact: true }).click()
}

// Lets every live socket of a page through and keeps a handle on it, so a
// test can cut the line the way a rollout or a laptop going to sleep does.
async function tapLiveSockets(page) {
  const sockets = []
  await page.routeWebSocket(/\/api\/v1\/live/, (ws) => {
    const server = ws.connectToServer()
    sockets.push({
      drop() {
        ws.close({ code: 1012, reason: 'dropped by the test' })
        server.close()
      },
    })
  })
  return sockets
}

async function runTests() {
  console.log(`E2E presence test - ${FRONTEND_URL}\n`)

  const browser = await chromium.launch({
    headless: true,
    args: ['--ignore-certificate-errors'],
  })

  const passed = []
  const failed = []

  async function test(name, fn) {
    process.stdout.write(`  ${name}... `)
    try {
      await fn()
      passed.push(name)
      console.log('✓')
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
    const samSockets = await tapLiveSockets(samPage)
    await openDpiaAssessment(samPage)
    await openDpiaAssessment(noorPage)
    if (samPage.url() !== noorPage.url()) {
      throw new Error(`Sam and Noor are not in the same assessment: ${samPage.url()} and ${noorPage.url()}`)
    }

    await test('Each sees the other under the title, by name', async () => {
      await samPage.locator(HEADER, { hasText: /Ook aanwezig: Noor/ })
        .waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
      await noorPage.locator(HEADER, { hasText: /Ook aanwezig: Sam/ })
        .waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
    })

    await test('The list behind that button names the other in full', async () => {
      await samPage.locator(HEADER).click()
      const rows = samPage.locator('nldd-popover[accessible-label="Ook aanwezig"] nldd-list-item')
      await rows.first().waitFor({ state: 'visible', timeout: 5_000 })
      const names = await rows.evaluateAll((items) => items.map((item) => item.textContent.trim()))
      if (names.length !== 1 || !names[0].includes('Noor')) {
        throw new Error(`expected only Noor in the list, found ${JSON.stringify(names)}`)
      }
      await samPage.keyboard.press('Escape')
      await rows.first().waitFor({ state: 'hidden', timeout: 5_000 })
    })

    await test('Nobody sees themselves', async () => {
      if (await samPage.locator(`nldd-avatar[name*="Sam"], ${HEADER}:has-text("Sam")`).count() > 0) {
        throw new Error('Sam is listed on his own page')
      }
      if (await noorPage.locator(`nldd-avatar[name*="Noor"], ${HEADER}:has-text("Noor")`).count() > 0) {
        throw new Error('Noor is listed on her own page')
      }
    })

    await test('Sam sees in the step list which step Noor is in', async () => {
      await goToStep(noorPage, '1. Voorstel')
      // Her avatar at the end of the row, and her name in what the row says.
      const row = samPage.locator(`${STEPS} nldd-list-item`).filter({ hasText: '1. Voorstel' })
      await row.locator('nldd-avatar[name*="Noor"]')
        .waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
      await row.getByText(/Noor.* is hier/).waitFor({ state: 'attached', timeout: 5_000 })
      if (await samPage.locator(`${STEPS} nldd-avatar`).count() !== 1) {
        throw new Error('Noor is marked at more than one step')
      }
    })

    await test('Sam sees Noor at the field she is in, and nowhere else', async () => {
      await goToStep(samPage, '1. Voorstel')
      const noorTextbox = noorPage.locator(OPEN_TEXT).first()
      await noorTextbox.waitFor({ state: 'visible', timeout: 10_000 })
      await noorTextbox.click()

      const markers = samPage.locator('.form-field__colleagues nldd-avatar[name*="Noor"]')
      await markers.first().waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
      if (await markers.count() !== 1) {
        throw new Error(`Noor is marked at ${await markers.count()} fields, expected 1`)
      }
      // Under the field, in the row that ends with the comment button.
      const row = samPage.locator('.form-field__footer').filter({ has: markers })
      // The sentence on screen. The same words are in the hidden description of
      // the input.
      await row.locator('nldd-text').getByText(/^Noor.* werkt hier ook aan$/)
        .waitFor({ state: 'visible', timeout: 5_000 })
      if (await row.locator('.comment-field-label__btn').count() !== 1) {
        throw new Error('the comment button is not in the row that names Noor')
      }
    })

    await test('The marker leaves the field when Noor moves on', async () => {
      await goToStep(noorPage, '2. Persoonsgegevens')
      await samPage.locator('.form-field__colleagues nldd-avatar[name*="Noor"]')
        .waitFor({ state: 'detached', timeout: ARRIVE_TIMEOUT_MS })
      if (await samPage.locator('.form-field__colleagues nldd-text').count() > 0) {
        throw new Error('the sentence that named Noor at the field is still there')
      }
      await samPage.locator(HEADER, { hasText: /Noor/ })
        .waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
    })

    await test('Noor sees Sam at his step and not at the field he is in: he cannot change the answer', async () => {
      await samPage.locator('nldd-text-editor [contenteditable]').first().click()
      await goToStep(noorPage, '1. Voorstel')
      const row = noorPage.locator(`${STEPS} nldd-list-item`).filter({ hasText: '1. Voorstel' })
      await row.locator('nldd-avatar[name*="Sam"]').waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
      // Longer than the 300 ms a tab waits before it says where it is.
      await noorPage.waitForTimeout(2_000)
      if (await noorPage.locator('.form-field__colleagues nldd-avatar').count() > 0) {
        throw new Error('Sam is shown at a field while he can only read')
      }
    })

    await test('Sam and Noor keep seeing each other when Sam\'s connection drops and comes back', async () => {
      const samSeesNoor = samPage.locator(HEADER, { hasText: /Noor/ })
      const noorSeesSam = noorPage.locator(HEADER, { hasText: /Sam/ })
      const saidGone = (page) => page.locator('p[role="status"]', { hasText: 'niet meer aanwezig' })
      await samSeesNoor.waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
      await noorSeesSam.waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })

      const before = samSockets.length
      const dropped = Date.now()
      for (const socket of samSockets) socket.drop()

      let reconnected = null
      while (Date.now() - dropped < RECONNECT_WATCH_MS) {
        const seconds = ((Date.now() - dropped) / 1000).toFixed(1)
        if (reconnected === null && samSockets.length > before) reconnected = seconds
        if (reconnected === null && Date.now() - dropped > RECONNECT_TIMEOUT_MS) {
          throw new Error(`no new connection ${seconds} s after the drop`)
        }
        if (!await samSeesNoor.isVisible()) throw new Error(`Sam lost Noor ${seconds} s after the drop`)
        if (!await noorSeesSam.isVisible()) throw new Error(`Noor lost Sam ${seconds} s after the drop`)
        if (await saidGone(samPage).count() > 0) throw new Error(`Sam's page said Noor left, ${seconds} s after the drop`)
        if (await saidGone(noorPage).count() > 0) throw new Error(`Noor's page said Sam left, ${seconds} s after the drop`)
        await samPage.waitForTimeout(250)
      }

      // Sam is back under another client id. What he published under the old
      // one may not stay behind: once he moves, Noor has him at one step.
      await goToStep(samPage, '2. Persoonsgegevens')
      await noorPage.locator(`${STEPS} nldd-list-item`).filter({ hasText: '2. Persoonsgegevens' })
        .locator('nldd-avatar[name*="Sam"]').waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
      if (await noorPage.locator(`${STEPS} nldd-avatar`).count() !== 1) {
        throw new Error('Noor has Sam at more than one step after his reconnect')
      }
    })

    await test('Noor disappears for Sam when she leaves', async () => {
      // Without this the test would pass when Noor never showed at all.
      await samPage.locator(HEADER, { hasText: /Noor/ })
        .waitFor({ state: 'visible', timeout: ARRIVE_TIMEOUT_MS })
      await noorCtx.close()
      await samPage.locator(HEADER).waitFor({ state: 'detached', timeout: LEAVE_TIMEOUT_MS })
      if (await samPage.locator(`${STEPS} nldd-avatar`).count() > 0
        || await samPage.locator(STEPS).getByText(/Noor.* is hier/).count() > 0) {
        throw new Error('Noor is gone from the header but still shown in the step list')
      }
    })
  } finally {
    await browser.close()
  }

  console.log(`\n${passed.length} passed, ${failed.length} failed`)
  if (failed.length > 0) {
    console.log('\nFailed tests:')
    for (const f of failed) console.log(`  - ${f.name}: ${f.error.split('\n')[0]}`)
    process.exit(1)
  }
}

runTests().catch(e => { console.error(e); process.exit(1) })
