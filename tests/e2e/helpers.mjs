// Shared setup for the e2e specs: target URL, login and a minimal test runner
// that saves a screenshot and a Playwright trace of every open page when a
// test fails. See tests/e2e/README.md for the environment variables.

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

export const FRONTEND_URL = (process.env.E2E_FRONTEND_URL || 'http://localhost:5174').replace(/\/$/, '')
export const PASSWORD = process.env.E2E_PASSWORD || 'welkom123'
export const SAM = 'sam@example.com'
export const NOOR = 'noor@example.com'
const ARTIFACTS_DIR = process.env.E2E_ARTIFACTS_DIR || new URL('results', import.meta.url).pathname

export async function login(context, email, password = PASSWORD) {
  const page = await context.newPage()
  await page.goto(FRONTEND_URL)
  await page.waitForLoadState('networkidle')

  // Frontend gebruikt onLoad='check-sso': je moet zelf op de knop "Inloggen" klikken
  await page.getByRole('button', { name: /inloggen/i }).first().click()

  // Nu zit je op Keycloak login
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

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-|-$/g, '')
}

// Runs `body({ test, newContext })` against one browser and exits non-zero
// when a test fails.
export async function runSuite(title, body) {
  console.log(`${title}: ${FRONTEND_URL}\n`)

  // Ignore cert errors voor self-signed / dev certs
  const browser = await chromium.launch({
    headless: true,
    args: ['--ignore-certificate-errors'],
  })

  const passed = []
  const failed = []
  let open = []

  async function newContext() {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true })
    await ctx.tracing.start({ screenshots: true, snapshots: true })
    open.push(ctx)
    ctx.on('close', () => { open = open.filter(c => c !== ctx) })
    return ctx
  }

  async function saveArtifacts(name) {
    const dir = join(ARTIFACTS_DIR, slug(title), slug(name))
    await mkdir(dir, { recursive: true })
    for (const [i, ctx] of open.entries()) {
      for (const [j, page] of ctx.pages().entries()) {
        await page.screenshot({ path: join(dir, `context-${i}-page-${j}.png`), fullPage: true }).catch(() => {})
      }
      await ctx.tracing.stop({ path: join(dir, `context-${i}-trace.zip`) }).catch(() => {})
    }
    console.log(`    artefacten: ${dir}`)
  }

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
      await saveArtifacts(name)
    } finally {
      for (const ctx of [...open]) await ctx.close()
    }
  }

  try {
    await body({ test, newContext })
  } finally {
    await browser.close()
  }

  console.log(`\n${passed.length} geslaagd, ${failed.length} gefaald`)
  if (failed.length > 0) {
    console.log('\nGefaalde tests:')
    for (const f of failed) console.log(`  - ${f.name}: ${f.error.split('\n')[0]}`)
    process.exitCode = 1
  }
}
