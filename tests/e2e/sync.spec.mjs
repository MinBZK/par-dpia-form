// End-to-end test voor de sync-feature, tegen een draaiende stack.
// Gebruik: node tests/e2e/sync.spec.mjs (zie tests/e2e/README.md)
//
// Test het collaboration sync-mechanisme: toast bij wijzigingen van collega,
// stille merge, conflict-flow. Twee parallele browser-contexts simuleren Sam en Noor.

import { FRONTEND_URL, NOOR, SAM, login, runSuite } from './helpers.mjs'

const POLL_WAIT_MS = 12_000
// Het eerste open tekstveld van een stap: nldd-rich-text-editor, met een
// contenteditable in zijn shadow root.
const OPEN_TEXT = 'nldd-rich-text-editor [contenteditable="true"]'

async function openDpiaAssessment(page) {
  // Navigeer via /projecten (mocht landing andere state hebben)
  await page.goto(`${FRONTEND_URL}/projecten`)
  await page.waitForLoadState('networkidle')
  // Klik de kaart, niet de tekst erin: nldd-card[href] legt een anchor over zijn
  // inhoud, dus een klik op de heading wordt door die overlay onderschept.
  await page.locator('nldd-card:has-text("Cameratoezicht Stationsgebied")').first().click()
  await page.waitForLoadState('networkidle')
  // Wacht tot het project detail laadt, klik dan op de DPIA-assessment kaart.
  // De kaart is zelf de link: nldd-card[href] legt een anchor over zijn inhoud,
  // dus een klik op de heading landt op die overlay en bubbelt composed omhoog.
  const dpiaItem = page.locator('nldd-card[href^="/assessment/"]:has-text("DPIA")').first()
  await dpiaItem.waitFor({ state: 'visible', timeout: 10_000 })
  await dpiaItem.click()
  // Wacht tot URL naar /assessment/ navigeert
  await page.waitForURL(/\/assessment\//, { timeout: 10_000 })
  await page.waitForLoadState('networkidle')
}

runSuite('E2E sync test', async ({ test, newContext }) => {
  await test('Frontend laadt', async () => {
    const ctx = await newContext()
    const page = await ctx.newPage()
    const response = await page.goto(FRONTEND_URL)
    if (response.status() !== 200) throw new Error(`HTTP ${response.status()}`)
    await ctx.close()
  })

  await test('Login als Sam werkt', async () => {
    const ctx = await newContext()
    const page = await login(ctx, SAM)
    // Na login zit je in de app
    const url = page.url()
    if (!url.startsWith(FRONTEND_URL)) throw new Error(`Onverwachte URL: ${url}`)
    // The URL alone also passes when the backend refuses the account (403):
    // only an accepted user gets the "Nieuw project" button.
    await page.goto(`${FRONTEND_URL}/projecten`)
    await page.getByRole('button', { name: 'Nieuw project' }).first().waitFor({ timeout: 15_000 })
    await ctx.close()
  })

  await test('Assessment kan geopend worden', async () => {
    const ctx = await newContext()
    const page = await login(ctx, NOOR)
    await openDpiaAssessment(page)
    const url = page.url()
    if (!url.includes('/assessment/')) throw new Error(`Geen assessment-URL: ${url}`)
    await ctx.close()
  })

  await test('Samenwerken: Noor wijzigt veld, Sam ziet toast', async () => {
    const samCtx = await newContext()
    const noorCtx = await newContext()

    const samPage = await login(samCtx, SAM)
    const noorPage = await login(noorCtx, NOOR)

    await openDpiaAssessment(samPage)
    await openDpiaAssessment(noorPage)

    // Bevestig dat beiden écht in de assessment editor zitten
    if (!samPage.url().includes('/assessment/')) {
      throw new Error(`Sam niet in assessment editor: ${samPage.url()}`)
    }
    if (!noorPage.url().includes('/assessment/')) {
      throw new Error(`Noor niet in assessment editor: ${noorPage.url()}`)
    }

    // De inleiding heeft geen invoervelden; de eerste stap wel.
    for (const page of [samPage, noorPage]) {
      await page.locator('nav[aria-label="Stappen navigatie"]').getByText('1. Voorstel', { exact: true }).click()
    }

    // Noor wijzigt het eerste tekstveld
    const noorTextbox = noorPage.locator(OPEN_TEXT).first()
    await noorTextbox.waitFor({ state: 'visible', timeout: 10_000 })
    const testValue = `E2E test ${Date.now()}`
    await noorTextbox.fill(testValue)
    await noorTextbox.blur()

    // Wacht op debounce (500ms) + save
    await noorPage.waitForTimeout(2_000)

    // Wacht op Sam's polling cycle (10s) + toast animatie
    await samPage.waitForTimeout(POLL_WAIT_MS)

    // Oude banner mag NIET tonen
    const oudeBanner = samPage.getByText(/Een collega is bezig geweest en er is een nieuwere versie/)
    if (await oudeBanner.isVisible().catch(() => false)) {
      throw new Error('Oude versie-mismatch banner is nog zichtbaar')
    }

    // De nieuwe toast zou WEL moeten tonen (auto-dismiss of persistent)
    // Óf de wijziging is al zichtbaar in Sam's veld (stille merge)
    const toast = samPage.locator('nldd-notification')
    const samTextboxValue = (await samPage.locator(OPEN_TEXT).first().innerText().catch(() => '')).trim()

    const toastVisible = await toast.isVisible().catch(() => false)
    const valueSynced = samTextboxValue === testValue

    if (!toastVisible && !valueSynced) {
      throw new Error(`Geen toast en geen synced value — sync werkt niet. Sam value: "${samTextboxValue}", verwacht: "${testValue}"`)
    }

    await samCtx.close()
    await noorCtx.close()
  })

  // Een melding verplaatst zichzelf naar een gedeeld meldingengebied. Dat
  // gebied verdween zodra het leeg was, en een volgende melding die Vue
  // renderde kwam dan in het losgekoppelde gebied terecht en verscheen nooit.
  await test('Samenwerken: na een gesloten melding verschijnt de volgende', async () => {
    const samCtx = await newContext()
    const noorCtx = await newContext()
    const samPage = await login(samCtx, SAM)
    const noorPage = await login(noorCtx, NOOR)
    await openDpiaAssessment(samPage)
    await openDpiaAssessment(noorPage)
    // De inleiding heeft geen invoervelden; de eerste stap wel.
    for (const page of [samPage, noorPage]) {
      await page.locator('nav[aria-label="Stappen navigatie"]').getByText('1. Voorstel', { exact: true }).click()
    }

    const noorTextbox = noorPage.locator(OPEN_TEXT).first()
    await noorTextbox.waitFor({ state: 'visible', timeout: 10_000 })
    const toast = samPage.locator('nldd-notification')

    for (const round of [1, 2]) {
      await noorTextbox.fill(`E2E melding ${round} ${Date.now()}`)
      await noorTextbox.blur()
      await noorPage.waitForTimeout(2_000)
      await toast.first().waitFor({ state: 'visible', timeout: POLL_WAIT_MS + 5_000 })
        .catch(() => { throw new Error(`Melding ${round} verscheen niet bij Sam`) })
      // Sluit de melding zelf, zodat het meldingengebied leeg raakt.
      await toast.first().locator('nldd-icon-button').last().click()
      await toast.first().waitFor({ state: 'detached', timeout: 5_000 })
    }

    await samCtx.close()
    await noorCtx.close()
  })
}).catch(e => { console.error(e); process.exit(1) })
