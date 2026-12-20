// End-to-end test for the forms that use NLDD's own validation: a new project
// (/projecten) and adding a member (/project/<id>/leden).
// Usage: node tests/e2e/forms.spec.mjs (see tests/e2e/README.md)
//
// Invalid input must not reach the API, and the message must be in the input's
// accessible description, which is what a screen reader reads. The inputs sit
// in the shadow root of nldd-text-field, so the description comes from
// Chromium's own accessibility tree (CDP), not from the DOM.

import { FRONTEND_URL, SAM, login, runSuite } from './helpers.mjs'

// Finds the <input id> through open shadow roots, the way Playwright's CSS
// locators pierce them, and returns its node in Chromium's accessibility tree.
async function axNode(page, inputId) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { result } = await cdp.send('Runtime.evaluate', {
      expression: `(function find(root) {
        const hit = root.getElementById?.(${JSON.stringify(inputId)}) ?? root.querySelector('#' + CSS.escape(${JSON.stringify(inputId)}))
        if (hit) return hit
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) { const found = find(el.shadowRoot); if (found) return found }
        }
        return null
      })(document)`,
    })
    if (!result.objectId) throw new Error(`Invoerveld #${inputId} niet gevonden`)
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false })
    const node = nodes[0]
    return {
      role: node.role?.value ?? '',
      name: node.name?.value ?? '',
      description: node.description?.value ?? '',
      invalid: node.properties?.find(p => p.name === 'invalid')?.value?.value ?? 'false',
    }
  } finally {
    await cdp.detach()
  }
}

async function expectRejected(page, inputId) {
  const deadline = Date.now() + 5_000
  let node
  do {
    node = await axNode(page, inputId)
    if (node.invalid !== 'false' && node.description.trim()) return node
    await page.waitForTimeout(100)
  } while (Date.now() < deadline)
  throw new Error(`#${inputId} niet als ongeldig gemeld: ${JSON.stringify(node)}`)
}

async function expectInvalidAttribute(page, inputId) {
  const field = page.locator(`nldd-text-field[input-id="${inputId}"]`)
  if (await field.getAttribute('invalid') === null) {
    throw new Error(`nldd-text-field[input-id="${inputId}"] mist het attribuut invalid`)
  }
}

function recordPosts(page, pattern) {
  const posts = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && pattern.test(new URL(request.url()).pathname)) posts.push(request.url())
  })
  return posts
}

async function expectNoPost(page, posts, what) {
  // A submit that slipped through sends its request right away.
  await page.waitForTimeout(500)
  if (posts.length > 0) throw new Error(`${what} toch verstuurd: ${posts.join(', ')}`)
}

runSuite('E2E formulieren', async ({ test, newContext }) => {
  let projectId = null

  await test('Nieuw project: lege naam, Enter en alleen spaties worden geweigerd, een geldige naam maakt het project', async () => {
    const ctx = await newContext()
    const page = await login(ctx, SAM)
    await page.goto(`${FRONTEND_URL}/projecten`)
    await page.waitForLoadState('networkidle')
    const posts = recordPosts(page, /\/api\/v1\/projects$/)

    await page.getByRole('button', { name: 'Nieuw project' }).first().click()
    const dialog = page.locator('nldd-modal-dialog')
    const name = page.locator('#projectName')
    await name.waitFor({ state: 'visible', timeout: 10_000 })
    const submit = dialog.getByRole('button', { name: 'Project toevoegen' })

    await submit.click()
    let node = await expectRejected(page, 'projectName')
    await expectInvalidAttribute(page, 'projectName')
    await expectNoPost(page, posts, 'Lege naam (klik)')
    if (node.name !== 'Naam') throw new Error(`Toegankelijke naam is "${node.name}", verwacht "Naam"`)
    if (!node.description.includes('verplicht')) throw new Error(`Lege naam meldt "${node.description}", verwacht "verplicht"`)

    await name.focus()
    await name.press('Enter')
    await expectRejected(page, 'projectName')
    await expectNoPost(page, posts, 'Lege naam (Enter)')

    await name.fill('   ')
    await submit.click()
    node = await expectRejected(page, 'projectName')
    await expectInvalidAttribute(page, 'projectName')
    await expectNoPost(page, posts, 'Naam van alleen spaties')
    if (!node.description.includes('Alleen spaties is niet toegestaan')) throw new Error(`Spaties melden "${node.description}"`)

    const projectName = `E2E formulier ${Date.now()}`
    await name.fill(projectName)
    // Through Enter: the empty-field step above can't tell an Enter that does
    // nothing from one that is rejected, a real submit can.
    await Promise.all([
      page.waitForURL(/\/project\/[^/]+$/, { timeout: 10_000 }),
      name.press('Enter'),
    ])
    if (posts.length !== 1) throw new Error(`Verwacht 1 POST, kreeg ${posts.length}`)
    projectId = new URL(page.url()).pathname.split('/').pop()
    await page.getByText(projectName).first().waitFor({ state: 'visible', timeout: 10_000 })
  })

  await test('Lid toevoegen: leeg en naam@host worden geweigerd, een geldig adres wordt toegevoegd', async () => {
    if (!projectId) throw new Error('Geen project uit de vorige test')
    const ctx = await newContext()
    const page = await login(ctx, SAM)
    await page.goto(`${FRONTEND_URL}/project/${projectId}/leden`)
    await page.waitForLoadState('networkidle')
    const posts = recordPosts(page, /\/api\/v1\/projects\/[^/]+\/members$/)

    const email = page.locator('#inviteEmail')
    await email.waitFor({ state: 'visible', timeout: 10_000 })
    const submit = page.getByRole('button', { name: 'Toevoegen', exact: true })

    await submit.click()
    let node = await expectRejected(page, 'inviteEmail')
    await expectInvalidAttribute(page, 'inviteEmail')
    await expectNoPost(page, posts, 'Leeg e-mailadres')
    if (!node.description.includes('verplicht')) throw new Error(`Leeg e-mailadres meldt "${node.description}", verwacht "verplicht"`)

    await email.fill('naam@host')
    await submit.click()
    node = await expectRejected(page, 'inviteEmail')
    await expectInvalidAttribute(page, 'inviteEmail')
    await expectNoPost(page, posts, 'naam@host')
    if (!node.description.includes('naam@voorbeeld.nl')) throw new Error(`naam@host meldt "${node.description}"`)

    const role = page.locator('#inviteRole')
    await role.selectOption('viewer')
    const address = `e2e-${Date.now()}@example.org`
    await email.fill(address)
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && /\/members$/.test(new URL(r.url()).pathname), { timeout: 10_000 }),
      submit.click(),
    ])
    if (!response.ok()) throw new Error(`POST members gaf HTTP ${response.status()}`)
    await page.getByText(address).first().waitFor({ state: 'visible', timeout: 10_000 })

    // The refused attempts above must not count against the next address. Checked
    // on the host: Chromium's tree calls any half-typed address invalid.
    await email.pressSequentially('n')
    await page.waitForTimeout(500)
    if (await page.locator('nldd-text-field[input-id="inviteEmail"]').getAttribute('invalid') !== null) {
      throw new Error('Volgend adres is bij de eerste toets al rood')
    }
    if (await role.inputValue() !== 'viewer') throw new Error(`Gekozen rol sprong terug naar "${await role.inputValue()}"`)
  })
}).catch(e => { console.error(e); process.exit(1) })
