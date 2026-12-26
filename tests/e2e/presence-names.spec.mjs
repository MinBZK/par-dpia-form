// Real-browser check that every list of colleagues shows names: the one behind
// "+N" at a field and the one behind the button under the title. A unit test
// cannot see this. The design system builds those lists itself, inside its
// own elements, from what the page hands it.
// Needs a running dev stack with live samenwerken on in the frontend
// (liveEnabled in the runtime config). The backend side is played here: the
// websocket is answered in the browser, so many colleagues can be in one field.
// Usage: node tests/e2e/presence-names.spec.mjs

import { chromium } from 'playwright'

const FRONTEND_URL = process.env.E2E_FRONTEND_URL || 'https://mybee.snapper-fort.ts.net:8443'
const STEPS = 'nav[aria-label="Stappen navigatie"]'
const HEADER_BUTTON = 'nldd-button[start-icon="person-2"]'
const HEADER_LIST = 'nldd-popover[accessible-label="Ook aanwezig"]'
const FIELD_GROUP = '.form-field__colleagues nldd-avatar-group'
const OPEN_TEXT = 'nldd-text-editor [contenteditable="true"]'

// Sorted late, so it ends up behind "+N" and not among the avatars that show.
const MARKUP_NAME = 'Zoë <b>de</b> & "Co" <img src=x onerror=alert(1)>'
const COLLEAGUES = [
  'Ali Yılmaz',
  'Fenna de Wit-Østergård',
  '李 小龙',
  ...Array.from({ length: 8 }, (_, i) => `Collega ${String(i + 1).padStart(2, '0')}`),
  MARKUP_NAME,
].sort((a, b) => a.localeCompare(b, 'nl'))

// The wire format of Hocuspocus: lib0 variable-length integers and strings.
function varUint(value) {
  const bytes = []
  while (value > 0x7f) { bytes.push(0x80 | (value & 0x7f)); value = Math.floor(value / 128) }
  bytes.push(value)
  return bytes
}
function varString(text) {
  const bytes = [...new TextEncoder().encode(text)]
  return [...varUint(bytes.length), ...bytes]
}
function readUint(bytes, at) {
  let value = 0
  let factor = 1
  for (;;) {
    const byte = bytes[at.i++]
    value += (byte & 0x7f) * factor
    if (byte < 0x80) return value
    factor *= 128
  }
}
function readString(bytes, at) {
  const length = readUint(bytes, at)
  const text = new TextDecoder().decode(bytes.slice(at.i, at.i + length))
  at.i += length
  return text
}

const MESSAGE = { awareness: 1, auth: 2, stateless: 5 }

// Accepts the login, says who the tab is and puts every colleague in `place`.
async function playLiveBackend(page, place) {
  await page.routeWebSocket(/\/api\/v1\/live/, (ws) => {
    ws.onMessage((data) => {
      const bytes = new Uint8Array(data)
      const at = { i: 0 }
      const documentName = readString(bytes, at)
      if (readUint(bytes, at) !== MESSAGE.auth || readUint(bytes, at) !== 0) return
      const send = (type, body) => ws.send(Buffer.from([...varString(documentName), ...varUint(type), ...body]))
      send(MESSAGE.auth, [...varUint(2), ...varString('readonly')])
      send(MESSAGE.stateless, varString(JSON.stringify({ type: 'session', userId: 'u-self', role: 'owner' })))
      const states = COLLEAGUES.map((name, i) => [
        ...varUint(1000 + i),
        ...varUint(1),
        ...varString(JSON.stringify({ user: { id: `u-${i}`, name }, ...place })),
      ])
      const update = [...varUint(states.length), ...states.flat()]
      send(MESSAGE.awareness, [...varUint(update.length), ...update])
    })
  })
}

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
  // Click the card, not the text in it: nldd-card[href] lays an anchor over
  // its content.
  await page.locator('nldd-card:has-text("Cameratoezicht Stationsgebied")').first().click()
  const dpiaItem = page.locator('nldd-card[href^="/assessment/"]:has-text("DPIA")').first()
  await dpiaItem.waitFor({ state: 'visible', timeout: 10_000 })
  await dpiaItem.click()
  await page.waitForURL(/\/assessment\//, { timeout: 10_000 })
  await page.locator(STEPS).waitFor({ state: 'visible', timeout: 15_000 })
}

function sameNames(found, expected, where) {
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    throw new Error(`${where}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`)
  }
}

async function runTests() {
  console.log(`E2E presence names test - ${FRONTEND_URL}\n`)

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

  const context = await browser.newContext({ ignoreHTTPSErrors: true })

  try {
    const page = await login(context, 'noor@example.com', 'welkom123')
    const dialogs = []
    page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss() })
    await openDpiaAssessment(page)
    await page.locator(STEPS).getByText('1. Voorstel', { exact: true }).click()
    await page.locator(OPEN_TEXT).first().waitFor({ state: 'visible', timeout: 10_000 })
    const field = await page.locator('.form-field__label label').first()
      .evaluate((label) => label.id.replace(/^label-[^-]+-/, ''))

    await playLiveBackend(page, { namespace: 'dpia', section: '1', field })
    await page.reload()
    await page.locator(STEPS).waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator(STEPS).getByText('1. Voorstel', { exact: true }).click()
    const group = page.locator(FIELD_GROUP).first()

    await test('The list behind "+N" at a field names everyone in it', async () => {
      const more = group.locator('.avatar-group__overflow-button')
      await more.waitFor({ state: 'visible', timeout: 15_000 })
      const shown = await group.locator('nldd-avatar:visible').evaluateAll((avatars) => avatars.map((a) => a.getAttribute('name')))
      await more.click()
      const rows = group.locator('nldd-popover nldd-text-cell')
      await rows.first().waitFor({ state: 'visible', timeout: 5_000 })
      // What the row draws, read from inside the cell.
      const listed = await rows.evaluateAll((cells) => cells.map((cell) => cell.shadowRoot.textContent.trim()))
      if (listed.some((name) => name === '')) throw new Error(`a row without a name: ${JSON.stringify(listed)}`)
      sameNames([...shown, ...listed], COLLEAGUES, 'avatars and the list behind them')
      if (!listed.includes(MARKUP_NAME)) throw new Error('the name with markup is not in the list as it was written')
      await page.keyboard.press('Escape')
    })

    await test('The button under the title names two and counts the rest', async () => {
      const text = await page.locator(HEADER_BUTTON).getAttribute('text')
      const expected = `Ook aanwezig: ${COLLEAGUES[0]}, ${COLLEAGUES[1]} en ${COLLEAGUES.length - 2} anderen`
      if (text !== expected) throw new Error(`expected "${expected}", found "${text}"`)
    })

    await test('The list behind that button names everyone', async () => {
      await page.locator(HEADER_BUTTON).click()
      const rows = page.locator(`${HEADER_LIST} nldd-list-item`)
      await rows.first().waitFor({ state: 'visible', timeout: 5_000 })
      sameNames(await rows.evaluateAll((items) => items.map((item) => item.textContent.trim())), COLLEAGUES, 'the list under the title')
      const initials = await rows.locator('nldd-avatar').evaluateAll((avatars) => avatars.map((a) => a.shadowRoot.textContent.trim()))
      if (initials.some((text) => text === '')) throw new Error(`an avatar without initials: ${JSON.stringify(initials)}`)
      await page.keyboard.press('Escape')
      await rows.first().waitFor({ state: 'hidden', timeout: 5_000 })
    })

    await test('A name with markup stays text everywhere', async () => {
      const injected = await page.evaluate(() => {
        const found = []
        const visit = (root) => {
          for (const el of root.querySelectorAll('*')) {
            if (el.matches('img[src="x"], [onerror]')) found.push(el.outerHTML.slice(0, 80))
            if (el.shadowRoot) visit(el.shadowRoot)
          }
        }
        visit(document)
        return found
      })
      if (injected.length > 0) throw new Error(`markup from a name became an element: ${injected.join(', ')}`)
      if (dialogs.length > 0) throw new Error(`a script from a name ran: ${dialogs.join(', ')}`)
    })

    await test('The row under the field shows a label and no name, and describes the input with every name', async () => {
      const row = page.locator('.form-field__colleagues').first()
      const drawn = (await row.locator('nldd-text').allTextContents()).map((text) => text.trim())
      if (drawn.length !== 1 || drawn[0] !== "Collega's die hier ook aan werken:") {
        throw new Error(`expected the label only, found ${JSON.stringify(drawn)}`)
      }
      const description = row.locator('[id^="presence-"]')
      if (await description.isVisible()) throw new Error('the description of the input is drawn on screen')
      const text = (await description.textContent()).trim()
      const expected = `Collega's die hier ook aan werken: ${new Intl.ListFormat('nl').format(COLLEAGUES)}`
      if (text !== expected) throw new Error(`expected "${expected}", found "${text}"`)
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
