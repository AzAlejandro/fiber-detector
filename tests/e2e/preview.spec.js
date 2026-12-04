import { readFileSync } from 'node:fs'
import { test, expect } from '@playwright/test'

const version = readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim()

test('La vista previa conecta con el motor del mismo build', async ({ page, baseURL }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /^Configuraci[oó]n$/ }).click()
  await page.getByRole('button', { name: 'Conexión', exact: true }).click()
  const response = page.waitForResponse(baseURL + '/api/agent/connection')
  await page.getByRole('button', { name: 'Comprobar conexión', exact: true }).click()

  expect((await response).status()).toBe(200)
  await expect(page.getByRole('status').filter({ hasText: 'motor disponible' }))
    .toContainText(`LOCO ${version} · motor disponible · loco-inicio`)
})
