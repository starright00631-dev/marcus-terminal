import { expect, test, type Page } from '@playwright/test'
import { initial } from '../ui/model'

const names: Record<string, string> = { '600519': '贵州茅台', '000858': '五粮液', '000568': '泸州老窖' }
function filings(code: string) {
  const multiplier = code === '600519' ? 1 : code === '000858' ? 2 : 3
  const fields = {
    revenue: {
      key: 'revenue',
      label: '营业总收入',
      column: 'TOTAL_OPERATE_INCOME',
      kind: 'flow',
      scale: 1e8,
      unit: '亿元',
    },
    netMargin: {
      key: 'netMargin',
      label: '归母净利率',
      column: 'profit/revenue',
      kind: 'calc',
      scale: 1,
      unit: '%',
    },
    roe: { key: 'roe', label: '加权 ROE', column: 'ROEJQ', kind: 'report', scale: 1, unit: '%' },
  }
  const rows = []
  for (let y = 2025; y >= 2018; y--) {
    for (const [i, ending] of ['03-31', '06-30', '09-30', '12-31'].entries()) {
      if (code === '000858' && y === 2025) continue
      if (code === '000568' && y === 2022 && i === 3) continue
      const base = 100_000_000 * multiplier * (y - 2015)
      rows.push({
        period: y + '-' + ending,
        filed: y + 1 + '-03-29',
        flags: [],
        substitutions: {},
        ytd: { revenue: base * (i + 1), netMargin: y - 2018 + multiplier, roe: 10 },
        quarter: { revenue: base, netMargin: y - 2018 + multiplier },
        ttm: { revenue: 4 * base, netMargin: y - 2018 + multiplier },
      })
    }
  }
  return {
    fetched: '2026-04-30T12:00:00+08:00',
    cached: true,
    stale: false,
    data: { name: names[code], code, org: '通用', fields, rows, issues: [], source: '测试财报', url: '#' },
  }
}

async function workspace(page: Page, peer: string[]) {
  await page.route('**/api/workspace', (route) =>
    route.fulfill({ json: { version: 0, data: { ...initial, peer } } }),
  )
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const table = page.getByRole('table', { name: '财务指标原值与区间比较' })
  const row = (name: string) =>
    table
      .locator('tbody tr')
      .filter({ has: page.getByText(name, { exact: true }) })
      .locator('td')
  return { button, table, row }
}

test('财务趋势按需读取财报，保留缺失期，按共同终点重算并导出', async ({ page }) => {
  const { button, row, table } = await workspace(page, ['600519', 'sh000300', '000858', '000568'])
  const calls: string[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let running = 0,
    peak = 0
  await page.route('**/api/financials?**', async (route) => {
    const code = new URL(route.request().url()).searchParams.get('code')!
    calls.push(code)
    running++
    peak = Math.max(running, peak)
    await new Promise((resolve) => setTimeout(resolve, 65))
    running--
    await route.fulfill({ json: filings(code) })
  })
  await page.goto('/#compare')
  await expect(page.getByRole('img', { name: '对比走势图' })).toBeVisible()
  expect(calls).toEqual([])
  await button('财务趋势').click()
  await expect(table).toBeVisible()
  expect([...calls].sort()).toEqual(['000568', '000858', '600519'])
  expect(peak).toBeLessThanOrEqual(2)
  await expect(page.getByLabel('截至共同财期')).toHaveValue('2024-12-31')
  await expect(page.getByText(/本次未纳入沪深300/)).toBeVisible()
  await expect(row('2024-12-31')).toHaveText(['2024-12-31', '36.00', '72.00', '108.00'])
  await expect(row('2022-12-31')).toHaveText(['2022-12-31', '28.00', '56.00', '—'])
  await expect(row('复合年增长率（%）')).toHaveText(['复合年增长率（%）', '+17.61', '+17.61', '+17.61'])
  await button('起点 = 100').click()
  await expect(page.getByRole('img', { name: '营业总收入起点 = 100对比走势' })).toBeVisible()
  await page.getByLabel('截至共同财期').selectOption('2023-12-31')
  await page.getByLabel('对比年限').selectOption('3')
  await expect(row('末期同比（%）')).toHaveText(['末期同比（%）', '+14.29', '+14.29', '—'])
  const [download, post] = await Promise.all([
    page.waitForEvent('download'),
    page.waitForRequest((r) => r.url().endsWith('/api/export')),
    button('导出财务对比').click(),
  ])
  expect(download.suggestedFilename()).toContain('营业总收入-年度-2023-12-31.xlsx')
  expect(await download.failure()).toBeNull()
  const sheets = post.postDataJSON().sheets
  expect(sheets).toHaveLength(6)
  expect(sheets[1].rows).toContainEqual(['2022-12-31', 28, 56, null])
  expect(sheets[3].rows).toContainEqual(['2020-12-31', 100, 100, 100])
  expect(sheets[5].rows).toContainEqual(['未纳入', '000300.SH 非 A 股'])
  await page.getByLabel('对比财务指标').selectOption('netMargin')
  await expect(row('区间变动（百分点）')).toHaveText(['区间变动（百分点）', '+3.00', '+3.00', '+3.00'])
  await expect(button('起点 = 100')).toHaveCount(0)
  await button('同比').click()
  await expect(page.getByRole('img', { name: '归母净利率同比对比走势' })).toBeVisible()
  await page.getByLabel('对比财报口径').selectOption('quarter')
  await expect(page.getByRole('option', { name: '加权 ROE' })).toHaveCount(0)
  await page.setViewportSize({ width: 375, height: 800 })
  await expect(table).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  expect(calls).toHaveLength(3)
  await button('价格走势').click()
  await expect(table).toHaveCount(0)
  expect(errors).toEqual([])
})

test('单家公司财报不可用时标明未纳入，重试后恢复完整比较', async ({ page }) => {
  const { button, table, row } = await workspace(page, ['600519', '000858'])
  await page.route('**/api/financials?**', async (route) => {
    const params = new URL(route.request().url()).searchParams
    const code = params.get('code')!
    if (code === '000858' && !params.has('refresh')) {
      await route.fulfill({ status: 503, json: { error: '测试数据暂缺' } })
    } else {
      await route.fulfill({ json: filings(code) })
    }
  })
  await page.goto('/#compare')
  await button('财务趋势').click()
  await expect(table).toBeVisible()
  await expect(page.getByText(/五粮液未纳入.*测试数据暂缺/)).toBeVisible()
  await expect(row('2025-12-31')).toHaveText(['2025-12-31', '40.00'])
  await page.locator('.pt-panel').getByRole('button', { name: '刷新' }).click()
  await expect(row('2024-12-31')).toHaveText(['2024-12-31', '36.00', '72.00'])
  await expect(row('2025-12-31')).toHaveCount(0)
  await expect(page.getByText(/测试数据暂缺/)).toHaveCount(0)
})
