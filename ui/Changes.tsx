import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronRight, NotebookPen, RefreshCw, Save } from 'lucide-react'
import { json, message, exportBook } from './api'
import type { Sheet } from './api'
import { Dialog, Export, GroupMenu } from './Common'
import { isCN, isIndex, number, pct, label, isoDay, shortPeriod, tone } from './model'
import { useDesk } from './workspace'
import './changes.css'

export type Item = {
  code: string
  name: string
  day: string
  time: string
  currency: string
  source: string
  price: number | null
  quoteStale: boolean
  period: string
  filed: string
  updated: string
  financeStale: boolean
  revenue: number | null
  profit: number | null
  revenueYoY: number | null
  profitYoY: number | null
  roe: number | null
}
type Checkpoint = { id: string; group: string; created: string; items: Item[] }
const metrics = {
  revenue: '营收',
  profit: '归母净利润',
  revenueYoY: '营收同比',
  profitYoY: '归母同比',
  roe: '加权 ROE',
}
const keys = Object.keys(metrics) as (keyof typeof metrics)[]
const quoteAt = (x: Item) => [x.day, x.time].filter(Boolean).join(' ')
const priced = (x: Item) => number(x.price) && x.price > 0
const complete = (x: Item) => Boolean(priced(x) && x.day && x.time && x.currency && !x.quoteStale)
const textNumber = (value: number | null, places = 6) =>
  number(value)
    ? value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: places })
    : '—'
const price = (x?: Item) => (x && priced(x) ? textNumber(x.price) + ' ' + x.currency : '—')
const cst = (timestamp: string) =>
  new Date(Date.parse(timestamp) + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
const stamp = (row?: Checkpoint) => (row ? cst(row.created) : '当前数据')
const priceNote = '价格变化 =（本次价 ÷ 参照价 − 1）× 100%。未复权，分红、拆股、送转会影响结果。'
const financeNote =
  'A 股取各次记录时的最新累计报表。不同报告期不做差，同期变动请核对原公告。港美股和指数只比较行情。'

// Keep the member list independent of both data feeds. A missing quote
// must never look like a user removed a security from the group.
export function capture(desk: ReturnType<typeof useDesk>): Item[] {
  const { group, quotes, quoteResource, factors, factorMap, name } = desk
  const direct = new Set(quoteResource.data?.map((q) => q.code))
  return group.codes.map((code) => {
    const q = quotes.get(code),
      f = isCN(code) ? factorMap.get(code) : undefined
    return {
      code,
      name: name(code),
      price: number(q?.price) && q.price > 0 && q.day && q.currency ? q.price : null,
      day: q?.day || '',
      time: q?.time || '',
      currency: q?.currency || '',
      source: q?.source || '',
      quoteStale: !!q && Boolean(quoteResource.meta?.stale || quoteResource.error || !direct.has(code)),
      period: f?.period || '',
      filed: f?.filed || '',
      updated: f?.updated || '',
      financeStale: !!f && Boolean(factors.meta?.stale || factors.error),
      revenue: f?.revenue ?? null,
      profit: f?.profit ?? null,
      revenueYoY: f?.revenueYoY ?? null,
      profitYoY: f?.profitYoY ?? null,
      roe: f?.roe ?? null,
    }
  })
}

function issues(item: Item | undefined, side: string) {
  if (!item) return []
  const warnings: string[] = []
  if (!priced(item)) warnings.push('缺报价')
  else if (!item.currency || !item.day || !item.time) warnings.push('报价信息不全')
  if (item.quoteStale) warnings.push('行情为旧缓存或备选快照')
  if (isCN(item.code)) {
    if (!item.period) warnings.push('缺财报')
    else {
      if (!item.filed || !item.updated) warnings.push('披露或更新日缺失')
      const missing = keys.filter((k) => !number(item[k]))
      if (missing.length) warnings.push('缺' + missing.map((k) => metrics[k]).join('、'))
    }
    if (item.financeStale) warnings.push('财报为旧缓存')
  }
  return warnings.map((w) => side + w)
}

function review(code: string, a: Item | undefined, b: Item | undefined, hasBase: boolean, limit: number) {
  const name = (b || a)!.name
  const member = !hasBase ? '' : !a ? '新加入' : !b ? '已移出' : ''
  const warnings = [...issues(a, '参照'), ...issues(b, '本次')]
  let move: number | null = null
  let quoteStatus = ''
  let report = ''
  const revisions: string[] = []
  if (a && b) {
    if (a.currency && b.currency && a.currency !== b.currency) {
      warnings.push('报价币种不同')
    } else if (complete(a) && complete(b)) {
      if (quoteAt(b) < quoteAt(a)) warnings.push('报价时间倒退')
      else if (quoteAt(a) === quoteAt(b)) {
        if (a.price === b.price) quoteStatus = '同一笔报价'
        else warnings.push('同一时刻价格不同')
      } else {
        const change = (b.price! / a.price! - 1) * 100
        if (Number.isFinite(change)) move = change
        else warnings.push('价格变化超出范围')
      }
    }
    if (isCN(code) && a.period && b.period && !a.financeStale && !b.financeStale) {
      if (b.period > a.period) report = '新报告期'
      else if (b.period < a.period) warnings.push('报告期倒退')
      else if (a.updated && b.updated && b.updated < a.updated) warnings.push('资料更新日倒退')
      else {
        for (const k of keys) if (number(a[k]) && number(b[k]) && a[k] !== b[k]) revisions.push(metrics[k])
        if (revisions.length) report = '同期数值变化'
        if (a.filed && b.filed && a.filed !== b.filed) revisions.push('披露日')
        if (a.updated && b.updated && a.updated !== b.updated) revisions.push('更新日')
        if (!report && revisions.length) report = '同期日期变化'
      }
    }
  }
  const notable = number(move) && Math.abs(move) + 1e-10 >= limit
  const events = [member, report, notable ? '价格异动' : '', quoteStatus].filter(Boolean)
  const priority = report === '新报告期' ? 5 : report ? 4 : notable ? 3 : member ? 2 : warnings.length ? 1 : 0
  return { code, name, a, b, member, move, report, notable, events, revisions, warnings, priority }
}
type Review = ReturnType<typeof review>
export function compareChanges(before: Item[] | undefined, after: Item[], limit: number) {
  const old = new Map(before?.map((item) => [item.code, item]))
  const current = new Map(after.map((item) => [item.code, item]))
  const codes = new Set([...current.keys(), ...old.keys()])
  return [...codes].map((code) => review(code, old.get(code), current.get(code), !!before, limit))
}

const filters = {
  all: '全部',
  period: '新报告期',
  revised: '同期变化',
  moves: '价格异动',
  members: '名单变化',
  check: '待核对',
}
type Filter = keyof typeof filters
function matches(r: Review, key: Filter) {
  switch (key) {
    case 'all':
      return true
    case 'period':
      return r.report === '新报告期'
    case 'revised':
      return !!r.revisions.length
    case 'moves':
      return r.notable
    case 'members':
      return !!r.member
    case 'check':
      return !!r.warnings.length
  }
}
const sorts = {
  key: '重点优先',
  absolute: '按涨跌幅绝对值',
  up: '涨幅优先',
  down: '跌幅优先',
  code: '按证券代码',
  original: '自选顺序',
}
type Sort = keyof typeof sorts
function order(a: Review, b: Review, sort: Sort) {
  if (sort === 'original') return 0
  if (sort === 'code') return a.code.localeCompare(b.code)
  if (sort === 'key' && a.priority !== b.priority) return b.priority - a.priority
  if (!number(a.move) || !number(b.move)) return Number(number(b.move)) - Number(number(a.move))
  return sort === 'up'
    ? b.move - a.move
    : sort === 'down'
      ? a.move - b.move
      : Math.abs(b.move) - Math.abs(a.move)
}

function sourceSheet(name: string, items: Item[]): Sheet {
  return {
    name,
    rows: [
      [
        '代码',
        '证券',
        '报价日期（交易所当地）',
        '报价时间',
        '币种',
        '未复权价',
        '行情来源',
        '行情缓存或备选',
        '报告期',
        '披露日',
        '资料更新日',
        '财报缓存',
        '营收（元）',
        '归母净利润（元）',
        '营收同比（%）',
        '归母同比（%）',
        '加权 ROE（%）',
      ],
      ...items.map((x) => [
        label(x.code),
        x.name,
        x.day,
        x.time,
        x.currency,
        x.price,
        x.source,
        x.quoteStale ? '是' : '',
        x.period,
        x.filed,
        x.updated,
        x.financeStale ? '是' : '',
        ...keys.map((k) => x[k]),
      ]),
    ],
  }
}

function workbook(
  rows: Review[],
  group: string,
  base: Checkpoint | undefined,
  target: Checkpoint | undefined,
  after: Item[],
  limit: number,
): Sheet[] {
  const sheets: Sheet[] = [
    {
      name: '对比',
      rows: [
        [
          '代码',
          '证券',
          '名单变化',
          '参照价',
          '参照币种',
          '参照报价时间',
          '本次价',
          '本次币种',
          '本次报价时间',
          '价格变化（%）',
          '异动',
          '参照报告期',
          '本次报告期',
          '财务变化',
          '同期变动项目',
          '待核对',
          '说明',
        ],
        ...rows.map((r) => [
          label(r.code),
          r.name,
          r.member,
          r.a?.price ?? null,
          r.a?.currency ?? '',
          r.a ? quoteAt(r.a) : '',
          r.b?.price ?? null,
          r.b?.currency ?? '',
          r.b ? quoteAt(r.b) : '',
          r.move,
          r.notable ? '是' : '',
          r.a?.period || '',
          r.b?.period || '',
          r.report,
          r.revisions.join('、'),
          r.warnings.join('，'),
          r.events.join('，'),
        ]),
      ],
    },
  ]
  if (base) sheets.push(sourceSheet('参照记录', base.items))
  sheets.push(sourceSheet('本次记录', after))
  sheets.push({
    name: '说明',
    rows: [
      ['项目', '口径'],
      ['自选分组', group],
      ['参照记录', base ? stamp(base) : '未记录'],
      ['本次记录', stamp(target)],
      ['导出时间', cst(new Date().toISOString())],
      ['时间', '记录与导出时间为北京时间，报价时间为交易所当地时间。'],
      ['导出范围', '包含所选两次记录内全部证券，忽略页面搜索与筛选。'],
      ['价格异动', '区间价格变化绝对值达到 ' + limit + '%。百分数中 3 表示 3%。'],
      ['计算', priceNote],
      ['排除', '缺报价、旧缓存、备选快照、不同币种、报价时间未推进时，价格变化留空。'],
      ['财务', financeNote],
      ['数据版本', '披露日为报表披露日。资料更新日表示数据源的更新记录，无法据此断定公司更正了报表。'],
    ],
  })
  return sheets
}

function describe(r: Review) {
  const lines: string[] = []
  if (r.move !== null) lines.push('价格变化 ' + pct(r.move))
  lines.push(...r.events)
  if (r.revisions.length) lines.push('变动项目 ' + r.revisions.join('、'))
  if (r.warnings.length) lines.push('待核对 ' + r.warnings.join('，'))
  return lines.join(' · ')
}
function itemText(x?: Item) {
  if (!x) return '不在组内'
  const parts = [price(x), quoteAt(x), x.source]
  if (x.period) {
    parts.push('报告期 ' + x.period, '披露 ' + (x.filed || '—'), '更新 ' + (x.updated || '—'))
    for (const k of keys)
      if (number(x[k]))
        parts.push(metrics[k] + ' ' + textNumber(x[k]) + (k === 'revenue' || k === 'profit' ? ' 元' : '%'))
  }
  return parts.filter(Boolean).join(' · ')
}

function Detail({
  row,
  base,
  target,
  close,
}: {
  row: Review
  base?: Checkpoint
  target?: Checkpoint
  close: () => void
}) {
  const { open, editNote } = useDesk()
  const { code, a, b } = row
  const lines: [string, (x: Item) => string][] = [
    ['价格', price],
    ['报价时间', (x) => quoteAt(x) || '—'],
    ['行情来源', (x) => x.source || '—'],
  ]
  if (isCN(code)) {
    lines.push(
      ['报告期', (x) => x.period || '—'],
      ['披露日', (x) => x.filed || '—'],
      ['更新日', (x) => x.updated || '—'],
    )
    for (const key of keys) {
      const unit = key === 'revenue' || key === 'profit' ? '元' : '%'
      lines.push([
        metrics[key],
        (x) =>
          number(x[key]) ? x[key].toLocaleString('en-US', { maximumFractionDigits: 6 }) + ' ' + unit : '—',
      ])
    }
  }
  const subtitle = base ? '参照 ' + stamp(base) + ' → ' + stamp(target) : stamp(target)
  const summary = describe(row)
  const excerpt = [
    label(code) + ' ' + row.name + ' · 自选复盘',
    subtitle,
    summary,
    base ? '参照 ' + itemText(a) : '',
    '本次 ' + itemText(b),
    priceNote,
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <Dialog title={row.name + '　' + label(code)} close={close} wide>
      <div className="cv-detail">
        <p>{subtitle}</p>
        {summary && <p className={row.warnings.length ? 'warning' : ''}>{summary}</p>}
        <table>
          <thead>
            <tr>
              <th>项目</th>
              {base && <th>参照</th>}
              <th>本次</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(([key, show]) => (
              <tr key={key} className={row.revisions.includes(key) ? 'cv-edited' : ''}>
                <th scope="row">{key}</th>
                {base && <td>{a ? show(a) : '—'}</td>}
                <td>{b ? show(b) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <small>
          报价按交易所当地时间。{isCN(code) ? '财务更新日由数据源提供，是否更正请查公司公告。' : ''}
        </small>
      </div>
      <div className="actions">
        <button
          className="btn"
          onClick={() => {
            close()
            editNote(code, excerpt)
          }}
        >
          <NotebookPen size={15} />
          写入笔记
        </button>
        {isCN(code) && (
          <button className="btn" onClick={() => open(code, 'reports')}>
            核对公告
          </button>
        )}
        {!isIndex(code) && (
          <button className="btn" onClick={() => open(code, 'finance')}>
            财务明细
          </button>
        )}
        <button className="btn primary" onClick={() => open(code)}>
          查看行情
          <ArrowUpRight size={14} />
        </button>
      </div>
    </Dialog>
  )
}

function Row({ r, onClick }: { r: Review; onClick: () => void }) {
  const { open } = useDesk()
  const { code, a, b } = r
  const latest = b
  const period =
    a?.period && b?.period && a.period !== b.period
      ? shortPeriod(a.period) + ' → ' + shortPeriod(b.period)
      : shortPeriod(latest?.period)
  return (
    <tr>
      <td className="pin">
        <button className="security" title={r.name} onClick={() => open(code)}>
          <span>{r.name}</span>
          <small>{label(code)}</small>
        </button>
      </td>
      <td className="cv-events">
        <button aria-label={r.name + ' 对比明细'} onClick={onClick}>
          <span className={r.events.length ? '' : 'muted'}>
            {r.events.join(' · ') ||
              (r.warnings.length ? '待核对' : number(r.move) ? '无重点变化' : '查看明细')}
          </span>
          {r.warnings.length ? (
            <small className="warning" title={r.warnings.join('，')}>
              {r.warnings[0]}
              {r.warnings.length > 1 ? ' 等 ' + r.warnings.length + ' 项' : ''}
            </small>
          ) : r.revisions.length ? (
            <small>{r.revisions.join('、')}</small>
          ) : null}
          <ChevronRight size={13} />
        </button>
      </td>
      <td className={'cv-move ' + tone(r.move)}>{pct(r.move)}</td>
      {[a, b].map((item, i) => (
        <td key={i} className={item?.quoteStale ? 'warning' : ''}>
          {price(item)}
          <small>{item ? quoteAt(item) || '—' : '—'}</small>
        </td>
      ))}
      <td>
        {isCN(code) ? period : '—'}
        <small>{latest?.filed ? '披露 ' + latest.filed : isCN(code) ? '—' : '仅行情'}</small>
      </td>
      <td>{pct(latest?.revenueYoY)}</td>
      <td>{pct(latest?.profitYoY)}</td>
    </tr>
  )
}

export function Changes() {
  const { group } = useDesk()
  return <GroupReview key={group.id} />
}

function GroupReview() {
  const desk = useDesk()
  const { group, quoteResource, factors, notify, page } = desk
  const [history, setHistory] = useState<Checkpoint[]>([])
  const [earlier, selectBase] = useState('')
  const [later, selectTarget] = useState('')
  const [busy, working] = useState<'read' | 'save' | ''>('read')
  const [error, fail] = useState('')
  const [filter, choose] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>('key')
  const [keyword, search] = useState('')
  const [limit, setLimit] = useState(3)
  const [detail, inspect] = useState<Review>()
  const sequence = useRef(0)
  const current = capture(desk)
  const hasFinance = group.codes.some(isCN)
  const loading = !!group.codes.length && (quoteResource.loading || (hasFinance && factors.loading))
  const read = useCallback(
    async (pending?: Item[], keep = '') => {
      const id = ++sequence.current
      working(pending ? 'save' : 'read')
      fail('')
      let saved = false
      try {
        if (pending) {
          await json<{ id: string }>('/api/checkpoints', { group: group.id, items: pending })
          saved = true
          notify('已记录「' + group.name + '」，下次打开将以此为参照')
        }
        if (id !== sequence.current) return
        const result = await json<{ rows: Checkpoint[] }>(
          '/api/checkpoints?group=' + encodeURIComponent(group.id),
        )
        if (id !== sequence.current) return
        const entries = result.rows
          .filter((x) => x.group === group.id)
          .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
        setHistory(entries)
        if (saved) {
          selectBase(keep)
          selectTarget('')
        }
      } catch (e) {
        if (id === sequence.current) fail((saved ? '记录已保存，重读失败。' : '') + message(e))
      } finally {
        if (id === sequence.current) working('')
      }
    },
    [group.id, group.name, notify],
  )
  useEffect(() => {
    void read()
    return () => {
      sequence.current++
    }
  }, [read])

  // The terminal may have stayed open overnight. Refresh older feeds on
  // entering the review, without polling the financial list on every render.
  useEffect(() => {
    const age = (when?: string) => (when ? Date.now() - Date.parse(when) : 0)
    if (group.codes.length && age(quoteResource.meta?.fetched) > 90000) quoteResource.refresh()
    if (hasFinance && age(factors.meta?.fetched) > 6 * 3600000) factors.refresh()
  }, [group.id])

  const archived = history.slice(0, -1)
  const target = archived.find((h) => h.id === later)
  const options = target ? history.slice(history.indexOf(target) + 1) : history
  const base = options.find((x) => x.id === earlier) || options[0]
  const after = target?.items || current
  const rows = compareChanges(base?.items, after, limit).sort((a, b) => order(a, b, sort))
  const q = keyword.trim().toLowerCase()
  const visible = rows.filter(
    (r) =>
      matches(r, filter) &&
      (!q || [r.code, label(r.code), r.name, r.a?.name].join(' ').toLowerCase().includes(q)),
  )
  const tabs = (Object.keys(filters) as Filter[]).filter((key) => base || key === 'all' || key === 'check')
  const quotes = after.filter(complete).length
  const finance = after.filter((x) => isCN(x.code))
  const statements = finance.filter((x) => x.period && !x.financeStale).length
  const empty = !current.length && !history[0]?.items.length
  const usable = !!(quotes || statements || (!current.length && !empty))
  const refresh = () => {
    selectTarget('')
    selectBase('')
    choose('all')
    quoteResource.refresh()
    if (hasFinance) factors.refresh()
    void read()
  }
  const option = (x: Checkpoint) => (
    <option value={x.id} key={x.id}>
      {stamp(x)} · {x.items.length} 只
    </option>
  )
  return (
    <section className="cv-panel panel">
      <header className="panel-head flex-wrap">
        <div className="line cv-heading">
          <h2>自选复盘</h2>
          <GroupMenu />
        </div>
        <div className="line flex-wrap">
          <button
            className="btn"
            onClick={refresh}
            title="重新读取记录并刷新当前报价和财报"
            disabled={!!busy || loading}
          >
            <RefreshCw className={loading || busy === 'read' ? 'spin' : ''} size={14} />
            刷新
          </button>
          <Export
            disabled={!rows.length || !!busy}
            run={() =>
              exportBook('自选复盘-' + isoDay(), workbook(rows, group.name, base, target, after, limit))
            }
          />
          <button
            className="btn primary"
            disabled={!!busy || !!error || loading || !!target || !usable}
            onClick={() => void read(current, base?.id)}
          >
            <Save size={14} />
            {busy === 'save' ? '正在记录' : history.length ? '记录当前' : '首次记录'}
          </button>
        </div>
      </header>
      {error && (
        <div role="alert" className="caution">
          {error}
          <button className="btn small" onClick={() => void read()} disabled={!!busy}>
            重读记录
          </button>
        </div>
      )}
      {busy === 'read' && !history.length ? (
        <div className="loading">正在读取本机记录…</div>
      ) : (
        <>
          <div className="cv-source">
            {history.length ? (
              <div className="cv-history">
                <label>
                  参照
                  <select
                    className="field"
                    aria-label="参照记录"
                    value={base?.id || ''}
                    onChange={(e) => {
                      selectBase(e.target.value)
                      choose('all')
                    }}
                  >
                    {options.map(option)}
                  </select>
                </label>
                <label>
                  对比
                  <select
                    className="field"
                    aria-label="对比记录"
                    value={target?.id || ''}
                    onChange={(e) => {
                      selectTarget(e.target.value)
                      selectBase('')
                      choose('all')
                    }}
                  >
                    <option value="">当前数据 · {current.length} 只</option>
                    {archived.map(option)}
                  </select>
                </label>
              </div>
            ) : current.length && !error ? (
              <p>首次记录会保存这一组的报价和 A 股财报。下次打开即可看到价格、财报和名单变化。</p>
            ) : null}
            <div className="cv-coverage">
              <span>
                有效报价{' '}
                <b>
                  {quotes}/{after.length}
                </b>
              </span>
              {!!finance.length && (
                <span>
                  A 股报表{' '}
                  <b>
                    {statements}/{finance.length}
                  </b>
                </span>
              )}
              <span>
                已存 <b>{history.length}/25</b>
              </span>
            </div>
          </div>
          {target ? (
            <div className="cv-message">
              正在核对两次历史记录。
              <button
                className="link"
                onClick={() => {
                  selectTarget('')
                  choose('all')
                }}
              >
                回到当前数据
              </button>
            </div>
          ) : loading ? (
            <div className="cv-message" role="status">
              正在更新当前数据…
            </div>
          ) : (
            !!current.length &&
            (!usable || current.some((x) => issues(x, '').length)) && (
              <div className="caution" role="status">
                {!usable
                  ? '当前没有有效数据，请刷新后再记录。'
                  : '本次有不完整或过期的数据，记录会保留缺项。'}
                <button className="link" onClick={() => choose('check')}>
                  查看待核对项
                </button>
              </div>
            )
          )}
          {!!rows.length && (
            <>
              <div className="cv-controls">
                <div className="cv-tabs" role="group" aria-label="筛选变化">
                  {tabs.map((key) => (
                    <button key={key} aria-pressed={filter === key} onClick={() => choose(key)}>
                      {filters[key]}
                      <b>{rows.filter((r) => matches(r, key)).length}</b>
                    </button>
                  ))}
                </div>
                <div className="cv-search">
                  {base && (
                    <select
                      aria-label="价格异动阈值"
                      className="field"
                      value={limit}
                      onChange={(e) => setLimit(+e.target.value)}
                    >
                      {[1, 3, 5, 10].map((n) => (
                        <option value={n} key={n}>
                          异动 ≥ {n}%
                        </option>
                      ))}
                    </select>
                  )}
                  <select
                    aria-label="复盘排序"
                    className="field"
                    value={sort}
                    onChange={(e) => setSort(e.target.value as Sort)}
                  >
                    {(Object.keys(sorts) as Sort[]).map((key) => (
                      <option key={key} value={key}>
                        {sorts[key]}
                      </option>
                    ))}
                  </select>
                  <input
                    className="field"
                    type="search"
                    aria-label="检索复盘证券"
                    placeholder="代码或名称"
                    value={keyword}
                    onChange={(e) => search(e.target.value)}
                  />
                </div>
              </div>
              {visible.length ? (
                <div className="table-scroll cv-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        {[
                          '证券',
                          '变动明细',
                          '价格变化',
                          '参照价',
                          '本次价',
                          '最新报告期',
                          '营收同比',
                          '归母同比',
                        ].map((s, i) => (
                          <th className={i === 0 ? 'pin' : ''} key={s}>
                            {s}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((r) => (
                        <Row r={r} key={r.code} onClick={() => inspect(r)} />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty">
                  没有符合条件的证券。
                  <button
                    className="link"
                    onClick={() => {
                      choose('all')
                      search('')
                    }}
                  >
                    查看全部
                  </button>
                </div>
              )}
            </>
          )}
          {!rows.length && !error && (
            <div className="empty">
              本组暂无证券。
              <button className="link" onClick={() => page('stock')}>
                前往添加自选
              </button>
            </div>
          )}
          <footer className="cv-footer">
            <p>记录按北京时间，每组保留最近 25 次。报价按交易所当地时间，可能延迟。{priceNote}</p>
            <p>{financeNote} 导出包括所选记录中的全部证券。</p>
          </footer>
        </>
      )}
      {detail && <Detail row={detail} base={base} target={target} close={() => inspect(undefined)} />}
    </section>
  )
}
