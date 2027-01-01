import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { initial } from '../ui/model'
import type { Note } from '../ui/model'

const now = '2026-06-18T12:00:00Z'
const created = '2026-06-05T02:00:00Z' // Friday in Shanghai, Thursday in New York.
const note = (code: string, id: string, due = '', at = created): Note => ({
  id,
  code,
  at,
  due,
  done: false,
  text: '复盘样本 ' + id,
  day: '2026-06-05',
  price: 99999,
})

async function fixture(page: Page, notes: Note[]) {
  await page.clock.setFixedTime(new Date(now))
  let state = { version: 1, data: { ...initial, notes } }
  // The deterministic test never replaces another test's workspace.
  await page.route('**/api/workspace', async (route) => {
    if (route.request().method() === 'POST') {
      const update = route.request().postDataJSON()
      state = { version: state.version + 1, data: update.data }
    }
    await route.fulfill({ json: state })
  })
  const calls: string[] = []
  let running = 0,
    peak = 0
  await page.route('**/api/bars?**', async (route) => {
    const params = new URL(route.request().url()).searchParams
    const code = params.get('code')!
    calls.push(code)
    running++
    peak = Math.max(peak, running)
    const index = params.get('adjustment') === 'raw'
    // Weekend, a zero-volume suspension and the uncompleted day carry
    // intentionally impossible prices to expose accidental inclusion.
    const raw = [
      [4, 120, 400],
      [5, 500, 400],
      [6, 9000, 10],
      [8, 100, 200],
      [9, 80, 205],
      [10, 110, 205],
      [11, 9000, 210],
      [12, 110, 210],
      [15, 115, 210],
      [16, 120, 210],
      [17, 125, 210],
      [18, 9000, 9000],
    ]
    const rows = raw.map(([day, stock, ref]) => ({
      date: '2026-06-' + String(day).padStart(2, '0'),
      close: index ? ref : stock,
      volume: index ? null : day === 11 ? 0 : 100,
    }))
    const json = {
      fetched: code === 'hk00700' ? '2026-06-17T08:00:00Z' : now,
      stale: code === 'hk00700',
      cached: true,
      data: { source: '离线测试', adjustment: code === 'hk00700' ? 'raw' : params.get('adjustment'), rows },
    }
    // Keep the routes in flight for one event-loop tick so unbounded parallel
    // requests can be detected without delaying the application itself.
    await new Promise((resolve) => setTimeout(resolve, 25))
    running--
    if (code === 'hkHSI') await route.fulfill({ status: 503, json: { error: '测试基准离线' } })
    else await route.fulfill({ json })
  })
  await page.goto('/#journal/600519')
  await page.getByRole('button', { name: '笔记复盘', exact: true }).click()
  return { calls, peak: () => peak, saved: () => state.data.notes }
}

test('复盘从记录次日后的共同收盘开始，固定窗口、截止日和跟进互不覆盖', async ({ page }) => {
  const { calls, saved } = await fixture(page, [
    note('600519', 'cn', '2026-06-15'),
    note('600519', 'duplicate'),
  ])
  const row = page.getByRole('article').filter({ hasText: '复盘样本 cn' })
  await expect(row).toContainText('+25.00%')
  await expect(row).toContainText('+5.00%')
  await expect(row).toContainText('+20.00')
  await expect(row).toContainText('2026-06-08')
  await expect(row).toContainText('2026-06-17')
  await expect(row).toContainText('逾期 3 天')
  await expect(page.getByText('涨跌幅高于沪深300 20.00 个百分点')).toBeVisible()
  await row.getByRole('button', { name: '详情' }).click()
  await expect(row).toContainText('最大回撤 -20.00%')
  await expect(row).toContainText('100.000 → 125.000')
  await page.getByLabel('观察窗口').selectOption('5')
  await expect(row).toContainText('2026-06-16')
  await expect(row).toContainText('+20.00%')
  await page.getByLabel('复盘截止日').fill('2026-06-14')
  await expect(row).toContainText('未满 5 日')
  await page.getByLabel('观察窗口').selectOption('0')
  await expect(row).toContainText('2026-06-12')
  await expect(row).toContainText('+10.00%')
  expect(calls.sort()).toEqual(['600519', 'sh000300'])
  await row.getByRole('button', { name: '写复盘' }).click()
  const draft = page.getByLabel('笔记内容')
  await expect(draft).toHaveValue(/原笔记 2026-06-05[\s\S]*2026-06-08 至 2026-06-12[\s\S]*沪深300/)
  await expect(draft).toHaveValue(/原判断的验证结果[\s\S]*改变判断的证据[\s\S]*下次复核事项/)
  await expect(draft).not.toHaveValue(/？/)
  await page.getByRole('button', { name: '保存笔记' }).click()
  await expect.poll(() => saved().length).toBe(3)
  expect(saved().find((n) => n.id === 'cn')?.text).toBe('复盘样本 cn')
  const original = page.getByRole('article').filter({ hasText: '逾期 3 天' })
  await original.getByRole('button', { name: '完成复核' }).click()
  await expect.poll(() => saved().find((n) => n.id === 'cn')?.done).toBeTruthy()
  await page.getByLabel('复核进度').selectOption('done')
  await page.getByRole('button', { name: '重新打开复核' }).click()
  await expect.poll(() => saved().find((n) => n.id === 'cn')?.done).toBeFalsy()
  await expect(page.getByText('未找到符合筛选的笔记。')).toBeVisible()
})

test('复盘按交易所时区对齐并显式披露缺失、旧缓存和历史不足，分页限制请求', async ({ page }) => {
  const { calls, peak } = await fixture(page, [
    note('300750', 'today', '', now),
    note('usAAPL', 'ny'),
    note('hk00700', 'hk'),
    note('usAAPL', 'again'),
    note('sh000300', 'self'),
    note('000333', 'too-old', '', '2026-06-03'),
    note('000858', 'next', '', '2026-06-02'),
  ])
  const sample = (id: string) => page.getByRole('article').filter({ hasText: '复盘样本 ' + id })
  await expect(sample('today')).toContainText('截止日尚无后续收盘')
  await expect(sample('ny')).toContainText('2026-06-04')
  await expect(sample('ny')).toContainText('2026-06-05')
  await expect(sample('ny')).toContainText('标普500')
  await expect(sample('hk')).toContainText('使用过期缓存')
  await expect(sample('hk')).toContainText('未复权')
  await expect(sample('hk')).toContainText('测试基准离线，只列证券')
  await expect(sample('hk')).toContainText('2026-06-16')
  await expect(sample('self')).toContainText('上证指数')
  await expect(sample('too-old')).toContainText('早于证券历史起点')
  expect(peak()).toBeLessThanOrEqual(2)
  expect(calls.filter((c) => c === 'usAAPL')).toHaveLength(1)
  expect(calls).not.toContain('300750')
  expect(calls).not.toContain('000858')
  await page.getByRole('button', { name: '下一页复盘' }).click()
  await expect(sample('next')).toContainText('早于证券历史起点')
  expect(calls.filter((c) => c === '000858')).toHaveLength(1)
  expect(calls.filter((c) => c === 'sh000300')).toHaveLength(1)
})
