import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

const port = Number(process.env.MARCUS_TEST_PORT ?? 8876)
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 8765)
  throw new Error('Choose an unused test port separate from the desktop terminal.')
const origin = 'http://127.0.0.1:' + port
const windows = process.platform === 'win32'
const venv = windows ? '.venv\\Scripts\\python.exe' : '.venv/bin/python'
const python = existsSync(venv) ? venv : windows ? 'python' : 'python3'

export default defineConfig({
  testDir: './tests', testMatch: '**/*.spec.ts', workers: 1, timeout: 45_000,
  use: {
    baseURL: origin, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', browserName: 'chromium',
    viewport: {width: 1440, height: 960}, acceptDownloads: true, trace: 'retain-on-failure',
    launchOptions: {executablePath: process.env.MARCUS_BROWSER},
  },
  webServer: {
    command: python + ' -m tests.serve ' + port,
    url: origin+'/api/health', reuseExistingServer:false,
    timeout: 20_000, stdout: 'pipe', stderr: 'pipe'
  },
})
