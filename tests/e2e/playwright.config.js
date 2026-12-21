import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'

const port = '18181'
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: '.',
  testMatch: ['preview.spec.js', 'agent-flow.spec.ts'],
  forbidOnly: true,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: '../../build/playwright-results',
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  use: { baseURL, screenshot: 'off', video: 'off', trace: 'off' },
  webServer: {
    cwd: fileURLToPath(new URL('../../build/pr-preview/app/', import.meta.url)),
    command: '.\\runtime\\python.exe launch.py --no-browser',
    env: {
      LOCO_DATA_DIR: join(tmpdir(), `loco-preview-${randomUUID()}`),
      LOCO_DESKTOP_PORT: port,
    },
    url: baseURL + '/api/desktop/instance',
    reuseExistingServer: false,
    timeout: 120_000,
    stderr: 'pipe',
  },
})
