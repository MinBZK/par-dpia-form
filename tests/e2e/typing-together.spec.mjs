// End-to-end test for typing together: two people in the same answers.
// Needs a running dev stack with live samenwerken on, the documents on in the
// backend (DOCUMENTS_ENABLED and DOCUMENT_LEADS) and liveTyping in the frontend.
// Usage: E2E_FRONTEND_URL=... node tests/e2e/typing-together.spec.mjs
//
// Two browser contexts play Sam and Noor. Noor makes a project of her own for
// this, with an assessment for each test, and removes it at the end.

import { chromium } from 'playwright'

const FRONTEND_URL = process.env.E2E_FRONTEND_URL || 'https://mybee.snapper-fort.ts.net:8443'
const ARRIVE_TIMEOUT_MS = 20_000
// A tab without the live connection asks for changes by itself.
const WITHOUT_LIVE_MS = 60_000
// The line about saving shows a save that takes longer than a second. Until
// then it still says when the one before that was done.
const STATUS_SETTLES_MS = 1_200
const STEPS = 'nav[aria-label="Stappen navigatie"]'
const [TO_START, TO_END] = process.platform === 'darwin' ? ['Meta+ArrowUp', 'Meta+ArrowDown'] : ['Control+Home', 'Control+End']

const answer = (value) => ({ value, lastEditedAt: '2026-01-05T09:00:00.000Z' })
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what, look, ms = ARRIVE_TIMEOUT_MS) {
  const end = Date.now() + ms
  for (;;) {
    const found = await look()
    if (found) return found
    if (Date.now() > end) throw new Error(`not within ${ms} ms: ${what}`)
    await wait(50)
  }
}

function expectSame(what, seen, expected) {
  const [a, b] = [JSON.stringify(seen), JSON.stringify(expected)]
  if (a !== b) throw new Error(`${what}: ${a} instead of ${b}`)
}

class Person {
  constructor(context) {
    this.context = context
  }

  async login(email) {
    this.page = await this.context.newPage()
    await this.page.goto(FRONTEND_URL)
    await this.page.waitForLoadState('networkidle')
    // The frontend uses onLoad='check-sso', so the login button has to be clicked.
    await this.page.getByRole('button', { name: /inloggen/i }).first().click()
    await this.page.waitForURL(/\/realms\/invulhulpen\/protocol\/openid-connect\/auth/, { timeout: 15_000 })
    await this.page.fill('input[name="username"]', email)
    await this.page.fill('input[name="password"]', 'welkom123')
    this.context.on('request', (request) => {
      const { authorization } = request.headers()
      if (request.url().includes('/api/') && authorization) this.authorization = authorization
    })
    await Promise.all([
      this.page.waitForURL(u => !u.toString().includes('/realms/'), { timeout: 15_000 }),
      this.page.click('input[type="submit"], button[type="submit"]'),
    ])
    await this.page.goto(`${FRONTEND_URL}/projecten`)
    await until('a request with a token', async () => this.authorization)
  }

  // A call to the API as this person, past the page.
  async api(method, path, data) {
    const response = await this.context.request.fetch(`${FRONTEND_URL}/api/v1${path}`, {
      method, data, headers: { authorization: this.authorization },
    })
    if (!response.ok()) throw new Error(`${method} ${path} gave HTTP ${response.status()}`)
    return response.status() === 204 ? null : response.json()
  }

  async open(id, step) {
    // A test before this one can have closed the page.
    if (this.page.isClosed()) this.page = await this.context.newPage()
    await this.page.goto(`${FRONTEND_URL}/assessment/${id}`)
    await this.goTo(step)
  }

  goTo(step) {
    return this.page.locator(STEPS).getByText(step).first().click()
  }

  field(kind, question) {
    return this.page.locator(`${kind}[input-id="field-${question.replace(/\[\d+\]$/, '')}-${question}"]`)
  }

  editor(question) {
    return this.field('nldd-text-editor', question)
  }

  textOf(question) {
    return this.editor(question).evaluate((editor) => editor.value)
  }

  valueOf(question) {
    return this.field('nldd-text-field', question).evaluate((field) => field.value)
  }

  // Puts the caret in a text: at the end, or after a number of letters.
  async caretAt(question, at) {
    await this.editor(question).locator('[contenteditable="true"]').click()
    await this.page.keyboard.press(at === 'end' ? TO_END : TO_START)
    if (at !== 'end') for (let step = 0; step < at; step++) await this.page.keyboard.press('ArrowRight')
  }

  type(text, delay = 40) {
    return this.page.keyboard.type(text, { delay })
  }

  rowsOf(question) {
    return this.page.locator(`nldd-text-field[input-id^="field-${question}-"]`)
      .evaluateAll((fields) => fields.map((field) => field.getAttribute('input-id')))
  }

  async choose(question, value) {
    // The names and values are properties, so no selector finds them.
    const option = await until(`the choices of ${question}`, async () => {
      const found = await this.page.evaluateHandle(({ name, value }) => {
        const group = [...document.querySelectorAll('nldd-radio-button-group')].find((each) => each.name === name)
        return [...group?.querySelectorAll('nldd-radio-button-field') ?? []].find((each) => each.value === value)
      }, { name: `group-${question}-${question}`, value })
      return found.asElement()
    })
    await option.click()
  }

  saveStatus() {
    return this.page.locator('nldd-text', { hasText: /pgeslagen/ }).first().innerText()
  }

  async isSaved() {
    await wait(STATUS_SETTLES_MS)
    await until('"Opgeslagen"', async () => (await this.saveStatus()).startsWith('Opgeslagen'), WITHOUT_LIVE_MS)
  }

  // Before a page opens. Playwright leaves a websocket open when a context goes offline.
  async controlConnection({ hasLive = true } = {}) {
    let isOpen = hasLive
    const sockets = new Set()
    await this.context.unrouteAll()
    await this.context.routeWebSocket(/\/api\/v1\/live/, (page) => {
      if (!isOpen) return page.close({ code: 1011 })
      const server = page.connectToServer()
      sockets.add(page)
      page.onClose(() => { sockets.delete(page); server.close() })
      server.onClose(() => { sockets.delete(page); page.close() })
    })
    return async (online) => {
      isOpen = online && hasLive
      await this.context.setOffline(!online)
      if (!online) for (const socket of sockets) await socket.close({ code: 1012 })
    }
  }
}

async function runTests() {
  console.log(`E2E typing together test - ${FRONTEND_URL}\n`)

  const browser = await chromium.launch({ headless: true, args: ['--ignore-certificate-errors'] })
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

  const people = []
  for (let count = 0; count < 2; count++) people.push(new Person(await browser.newContext({ ignoreHTTPSErrors: true })))
  const [sam, noor] = people
  let project

  // A new assessment, open at both in the same step.
  async function together(answers, step) {
    const { id } = await noor.api('POST', `/projects/${project.id}/assessments`, {
      assessmentType: 'dpia', name: 'Samen typen', state: { metadata: { urn: 'urn:nl:dpia:3.0' }, answers },
    })
    await Promise.all(people.map((person) => person.open(id, step)))
    return {
      stored: async () => (await noor.api('GET', `/assessments/${id}`)).state.answers,
      sameText: async (question, text, ms) => {
        for (const person of people) await until(`"${text}"`, async () => await person.textOf(question) === text, ms)
        await Promise.all(people.map((person) => person.isSaved()))
      },
    }
  }

  try {
    await sam.login('sam@example.com')
    await noor.login('noor@example.com')
    project = await noor.api('POST', '/projects', { name: `Samen typen ${Date.now()}` })
    await noor.api('POST', `/projects/${project.id}/members`, { email: 'sam@example.com', role: 'editor' })

    await test('Both type in one text at the same time, and every letter is there once', async () => {
      const { stored, sameText } = await together({ '1.1': answer('Dit is het voorstel.') }, '1. Voorstel')
      await sam.caretAt('1.1', 0)
      await noor.caretAt('1.1', 'end')
      await Promise.all([sam.type('Vooraf: '), noor.type(' Dit komt erachter.')])
      const text = 'Vooraf: Dit is het voorstel. Dit komt erachter.'
      await sameText('1.1', text)
      expectSame('stored', (await stored())['1.1'].value, text)

      await sam.caretAt('1.1', 'end')
      await noor.caretAt('1.1', 'end')
      await Promise.all([sam.type(' abcdef'), noor.type(' 123456')])
      const isSame = async () => {
        const [mine, theirs] = await Promise.all(people.map((person) => person.textOf('1.1')))
        return mine === theirs && mine.length === text.length + 14 && mine
      }
      const both = await until('both texts equal', isSame)
      expectSame('the letters', [...both.slice(text.length)].sort(), [...' abcdef 123456'].sort())
    })

    await test('An accent comes out right while a colleague types in the same line', async () => {
      const { sameText } = await together({ '1.1': answer('Een alinea met een caf erin.') }, '1. Voorstel')
      await sam.caretAt('1.1', 'Een alinea met een caf'.length)
      await noor.caretAt('1.1', 4)
      const input = await sam.context.newCDPSession(sam.page)
      await input.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 })
      await noor.type('lange ')
      await input.send('Input.insertText', { text: 'é' })
      await sameText('1.1', 'Een lange alinea met een café erin.')
    })

    await test('A list is numbered anew while a colleague types in a later item', async () => {
      const { stored, sameText } = await together({ '1.1': answer('1. eerste\n2. tweede\n3. derde') }, '1. Voorstel')
      await sam.caretAt('1.1', '1. eerste'.length)
      await noor.caretAt('1.1', 'end')
      await Promise.all([
        sam.page.keyboard.press('Enter').then(() => sam.type('nieuw')),
        noor.type(' met uitleg'),
      ])
      const text = '1. eerste\n2. nieuw\n3. tweede\n4. derde met uitleg'
      await sameText('1.1', text)
      expectSame('stored', (await stored())['1.1'].value, text)
    })

    await test('A field shows at the other at once, and rows that both add are all there', async () => {
      const { stored } = await together({ '2.1': [{ _index: 0, '2.1.1': answer('Naam') }] }, '2. Persoonsgegevens')
      const question = '2.1.2[0]'
      await sam.field('nldd-text-field', question).locator('input').click()
      await sam.type('Medewerkers')
      await until('Noor sees it', async () => await noor.valueOf(question) === 'Medewerkers')
      await noor.page.locator('.other-answer', { hasText: 'Zojuist gewijzigd' }).waitFor({ timeout: ARRIVE_TIMEOUT_MS })

      await Promise.all(people.map(({ page }) => page.getByRole('button', { name: /voeg extra persoonsgegeven/i }).first().click()))
      for (const person of people) await until('three rows', async () => (await person.rowsOf('2.1.1')).length === 3)
      expectSame('the rows', await sam.rowsOf('2.1.1'), await noor.rowsOf('2.1.1'))
      await Promise.all(people.map((person) => person.isSaved()))
      expectSame('the number of rows stored', (await stored())['2.1'].length, 3)
    })

    await test('What somebody typed without a connection is there when it is back', async () => {
      const setOnline = await sam.controlConnection()
      const { stored, sameText } = await together({ '1.1': answer('Begin. Einde.') }, '1. Voorstel')
      await sam.caretAt('1.1', 'Begin.'.length)
      await sam.type(' Half')
      await until('Noor sees half a word', async () => (await noor.textOf('1.1')).includes('Half'))
      await setOnline(false)
      await sam.type('verwege.')
      await noor.caretAt('1.1', 'end')
      await noor.type(' Noor.')
      await until('Sam is told', async () => await sam.saveStatus() === 'Nog niet opgeslagen', WITHOUT_LIVE_MS)
      await setOnline(true)
      const text = 'Begin. Halfverwege. Einde. Noor.'
      await sameText('1.1', text, WITHOUT_LIVE_MS)
      expectSame('stored', (await stored())['1.1'].value, text)
    })

    await test('A row that a colleague removes takes no other row along', async () => {
      const rows = ['Eerste', 'Tweede', 'Derde'].map((risk, index) => ({ _index: index, '16.1.1': answer(risk) }))
      const { stored } = await together({ '16.1': rows }, 'voor betrokkenen')
      await sam.caretAt('16.1.1[1]', 'end')
      const typing = sam.type(' met nog veel meer tekst van Sam')
      await noor.page.getByRole('button', { name: /^verwijder/i }).nth(1).click()
      await noor.page.getByRole('button', { name: /ga door met verwijderen/i }).click()
      await typing
      for (const person of people) {
        await until('the row is gone', async () => await person.editor('16.1.1[1]').count() === 0)
        expectSame('the other rows', [await person.textOf('16.1.1[0]'), await person.textOf('16.1.1[2]')], ['Eerste', 'Derde'])
      }
      await noor.isSaved()
      expectSame('stored', (await stored())['16.1'].map((row) => row['16.1.1']?.value), ['Eerste', 'Derde'])
    })

    await test('A text comes back once when both hide its question and show it again', async () => {
      const step = '15. Rechten van de betrokkenen'
      const { stored, sameText } = await together({ '15.1.1': answer('true'), '15.1.2': answer('Zo doen we dat.') }, step)
      const chooseBoth = (value) => Promise.all(people.map((person) => person.choose('15.1.1', value)))
      const areShown = (count) => Promise.all(people.map((person) =>
        until(`${count} times on screen`, async () => await person.editor('15.1.2').count() === count)))
      await areShown(1)
      await chooseBoth('false')
      await areShown(0)
      await Promise.all(people.map((person) => person.isSaved()))
      expectSame('stored while it is hidden', (await stored())['15.1.2'], undefined)
      await chooseBoth('true')
      await areShown(1)
      await sameText('15.1.2', 'Zo doen we dat.')
      expectSame('stored', (await stored())['15.1.2'].value, 'Zo doen we dat.')
    })

    await test('Without the live connection it all arrives too, and a tab that closes loses nothing', async () => {
      await sam.controlConnection({ hasLive: false })
      const { stored, sameText } = await together({ '1.1': answer('Het voorstel.') }, '1. Voorstel')
      await sam.caretAt('1.1', 0)
      await noor.caretAt('1.1', 'end')
      await Promise.all([sam.type('Sam. '), noor.type(' Noor.')])
      const text = 'Sam. Het voorstel. Noor.'
      await sameText('1.1', text, WITHOUT_LIVE_MS)

      await sam.caretAt('1.1', 'end')
      await sam.type(' En weg.', 10)
      await sam.page.close({ runBeforeUnload: false })
      await until('the last words are stored', async () => (await stored())['1.1'].value === `${text} En weg.`)
    })
  } finally {
    if (project) await noor.api('DELETE', `/projects/${project.id}`)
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
