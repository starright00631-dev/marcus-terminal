import { expect, test, type Page } from '@playwright/test'

// Only replace upstream financial data. Workspace validation, persistence and
// XLSX generation are the app's real local endpoints on the disposable server.
async function valuation(page: Page, code: string) {
  let period = '2026-03-31'
  await page.route('**/api/financials**', (route) =>
    route.fulfill({
      json: {
        fetched: '2026-04-30T12:00:00+08:00',
        cached: true,
        stale: false,
        data: {
          code,
          name: '模拟公司',
          org: code === '000001' ? '银行' : '通用',
          source: '模拟财报',
          url: '#',
          issues: [],
          fields: { revenue: { label: '营业总收入' } },
          rows: [
            {
              period,
              filed: '2026-04-28',
              flags: [],
              ytd: { shares: 1e9, bps: 10 },
              ttm: { revenue: period === '2026-03-31' ? 1e10 : 1.5e10, profit: 1e9, netMargin: 10 },
            },
          ],
        },
      },
    }),
  )
  await page.goto('/#stock/' + code + '/valuation')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const field = (name: string) => page.getByRole('spinbutton', { name, exact: true })
  const result = (name: string) =>
    page
      .locator('.fin-case-table tbody tr')
      .filter({ has: page.getByText(name, { exact: true }) })
      .locator('td')
  const save = async (name: string) => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/workspace') && r.request().method() === 'POST'),
      button(name).click(),
    ])
    expect(response.ok()).toBeTruthy()
  }
  return {
    button,
    field,
    result,
    save,
    nextQuarter: () => {
      period = '2026-06-30'
    },
  }
}

test('保存三种市盈率情景，重开后按新的财报基数重算并导出', async ({ page }) => {
  const { button, field, result, save, nextQuarter } = await valuation(page, '000333')
  await field('市盈率').fill('10')
  await save('存为基准')
  await field('收入增速').fill('-20')
  await field('市盈率').fill('8')
  await save('存为保守')
  await field('收入增速').fill('20')
  await field('市盈率').fill('12')
  await field('归母净利率').fill('15')
  await field('假设股数').fill('9')
  await save('存为乐观')
  await page.reload()
  await expect(result('每股情景价（元）')).toHaveText(['6.40', '10.00', '24.00'])
  await expect(result('每股指标影响（元）')).toHaveText(['-2.00', '0.00', '+10.00'])
  await expect(result('估值倍数影响（元）')).toHaveText(['-1.60', '0.00', '+4.00'])
  await button('载入保守情景').click()
  await expect(field('收入增速')).toHaveValue('-20')
  await expect(field('市盈率')).toHaveValue('8')
  await field('情景对照价').fill('10')
  await expect(result('较对照价')).toHaveText(['-36.00%', '0.00%', '+140.00%'])
  await field('情景对照价').fill('0')
  await expect(result('较对照价')).toHaveText(['—', '—', '—'])
  await expect(result('对照价所需倍数')).toHaveText(['—', '—', '—'])
  await button('恢复行情').click()
  await expect(field('情景对照价')).toHaveValue('')
  nextQuarter()
  await page.reload()
  await expect(page.getByText(/有情景来自其他财期/)).toBeVisible()
  await expect(result('每股情景价（元）')).toHaveText(['9.60', '15.00', '36.00'])
  await field('情景对照价').fill('12')
  const [download, request] = await Promise.all([
    page.waitForEvent('download'),
    page.waitForRequest((r) => r.url().endsWith('/api/export')),
    button('导出对比').click(),
  ])
  expect(download.suggestedFilename()).toContain('已存情景.xlsx')
  expect(await download.failure()).toBeNull()
  const { sheets } = request.postDataJSON()
  expect(sheets).toHaveLength(1)
  expect(sheets[0].rows).toContainEqual(['对照价（元）', 12])
  expect(sheets[0].rows).toContainEqual(['本次财报期末', '2026-06-30'])
  expect(sheets[0].rows).toContainEqual(['保存时财期', '2026-03-31', '2026-03-31', '2026-03-31'])
  page.once('dialog', (dialog) => dialog.dismiss())
  await button('更新基准').click()
  await expect(result('保存时财期')).toHaveText(['2026-03-31', '2026-03-31', '2026-03-31'])
  await button('载入基准情景').click()
  await field('市盈率').fill('11')
  page.once('dialog', (dialog) => dialog.accept())
  await save('更新基准')
  await expect(result('保存时财期')).toHaveText(['2026-03-31', '2026-06-30', '2026-03-31'])
  const [book, post] = await Promise.all([
    page.waitForEvent('download'),
    page.waitForRequest((r) => r.url().endsWith('/api/export')),
    button('导出 Excel').click(),
  ])
  expect(await book.failure()).toBeNull()
  const full = post.postDataJSON().sheets
  expect(full.map((sheet: { name: string }) => sheet.name)).toEqual(['估值情景', '敏感度', '已存情景对比'])
  expect(full[0].rows).toContainEqual(['情景价格', 16.5, '元'])
  expect(full[2].rows).toContainEqual(['对照价（元）', 12])
  page.once('dialog', (dialog) => dialog.accept())
  await save('移除乐观情景')
  await page.reload()
  await expect(result('每股情景价（元）')).toHaveText(['9.60', '16.50', '—'])
  await expect(field('情景对照价')).toHaveValue('')
})

test('银行受限于市净率法，亏损与全额分配的情景可区分', async ({ page }) => {
  const { button, field, result, save } = await valuation(page, '000001')
  await field('期初净资产回报率').fill('-10')
  await field('市净率').fill('0.9')
  await field('利润分配率').fill('1')
  await expect(button('存为保守')).toBeDisabled()
  await expect(button('市盈率法')).toHaveCount(0)
  await field('利润分配率').fill('0')
  await save('存为保守')
  await field('期初净资产回报率').fill('10')
  await field('市净率').fill('1')
  await field('利润分配率').fill('100')
  await save('存为基准')
  await page.reload()
  await expect(result('每股情景价（元）')).toHaveText(['8.10', '10.00', '—'])
  await field('情景对照价').fill('10')
  await expect(result('所需期初权益回报率')).toHaveText(['11.11%', '—', '—'])
  await button('载入保守情景').click()
  await expect(field('期初净资产回报率')).toHaveValue('-10')
  await expect(field('利润分配率')).toHaveValue('0')
  await page.setViewportSize({ width: 375, height: 800 })
  await expect(page.locator('.fin-case-table')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
})
