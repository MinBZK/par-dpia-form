#!/usr/bin/env node
// Opens the built standalone form from file:// in headless Chromium, with its
// own CSP active, and starts a DPIA. Any error in the console fails the check.
//
// Run after the build of apps/standalone-form. Takes another build directory
// as an optional argument. Needs `pnpm exec playwright install --only-shell chromium`.

import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const dist = resolve(process.argv[2] ?? join(repoRoot, 'apps/standalone-form/dist'))

const browser = await chromium.launch()
const errors = []
try {
  const page = await browser.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })

  await page.goto(pathToFileURL(join(dist, 'index.html')).href)
  await page.getByRole('button', { name: 'Start DPIA', exact: true }).click({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Beginnen met de DPIA' }).click({ timeout: 15_000 })
  await page.getByRole('textbox').first().waitFor({ timeout: 15_000 })
} catch (error) {
  errors.push(error.message)
} finally {
  await browser.close()
}

if (errors.length > 0) {
  console.error('The built standalone form does not work in Chromium:\n')
  for (const error of errors) console.error(`  ${error}`)
  process.exit(1)
}

console.log('Standalone form: opens from file://, starts a DPIA, no errors in the console.')
