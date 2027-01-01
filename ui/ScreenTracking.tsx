import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, NotebookPen } from 'lucide-react'
import { Export } from './Common'
import { columns, combine, filter } from './Screen'
import { exportBook, json, message, useData } from './api'
import type { Factors, Market, Sheet } from './api'
import { isCN, isCode, label, number, segment, shortPeriod, uid } from './model'
import type { Filter, SavedScreen, Screen, WatchGroup } from './model'
import { useDesk } from './workspace'
import './screenTracking.css'

// One observation covers *both* matches and known nonmatches. A vanished row
// is never evidence of a failed threshold. No portfolio or notes are posted.
type Observation = [
  code: string,
  period: string,
  name: string,
  sector: string,
  matched: boolean,
  ...values: number[],
]
type Request = {
  screen: SavedScreen
  group: string
  codes: string[]
  day: string
  quoted: string
  financial: string
  visit: string
  rows: Observation[]
}
type Counts = {
  day: string
  created: string
  quoted: string
  financial: string
  known: number
  matched: number
}
type Prior = Counts & { rows: Observation[] }
type Reply = { previous?: Prior | null; priorDay?: Prior | null; history?: Counts[]; warning?: string }
type Reason = { field: string; unit: string; before: string | number; after: string | number; test: string }
type Change = {
  code: string
  name: string
  beforePeriod: string
  period: string
  member: boolean
  reasons: Reason[]
}
type Comparison = {
  base: Counts
  changes: Change[]
  comparable: number
  switched: number
  lost: number
  newlySeen: number
}
type Review = {
  current: Counts
  omitted: number
  previous?: Comparison
  priorDay?: Comparison
  history: Counts[]
}
type Basis = 'previous' | 'priorDay'
type Scope = 'all' | 'entered' | 'exited' | 'rollover'
type Apply = { apply: (s: Screen) => void }
const financialFields = new Set([
  'revenueYoY',
  'profitYoY',
  'roe',
  'gross',
  'revenue',
  'profit',
  'margin',
  'eps',
  'bps',
  'cashPS',
])
const autoLimit = 10
let currentVisit = ''
function needsFactors(s: Screen) {
  return !!s.sector || s.filters.some((f) => financialFields.has(f.field))
}
function fields(s: Screen) {
  const ids = s.filters.length ? [...new Set(s.filters.map((f) => f.field))] : ['price']
  return ids.map((id) => {
    const column = columns.find((c) => c.id === id)
    if (!column) throw Error('筛选指标已变化，请重新保存条件。')
    return column
  })
}
function scopeCodes(s: Screen, group: WatchGroup) {
  return s.watch ? [...new Set(group.codes.filter((c) => isCN(c) && isCode(c)))].sort() : []
}
function terms(b: Filter) {
  return b.min && b.max ? b.min + ' 至 ' + b.max : b.min ? '≥ ' + b.min : b.max ? '≤ ' + b.max : '有可用值'
}
function describe(s: Screen, group: string) {
  const cs = fields(s)
  return [
    s.board || '沪深北',
    s.watch ? group : '',
    s.sector,
    s.noST ? '剔除 ST 及退市标记' : '',
    ...s.filters.map((b) => {
      const c = cs.find((c) => c.id === b.field)!
      return c.name + ' ' + terms(b) + ' ' + c.unit
    }),
    needsFactors(s) ? (s.period === 'latest' ? '各自最新财报' : shortPeriod(s.period)) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
function requireGoodSources(s: Screen, market: Market, financial: Factors | undefined) {
  if (
    !market.day ||
    !market.total ||
    market.received < market.total * 0.83 ||
    market.rows.length < market.total * 0.78
  )
    throw Error('当日行情覆盖不足，已保留原有记录。')
  if (
    needsFactors(s) &&
    (!financial ||
      !financial.total ||
      financial.period !== s.period ||
      financial.rows.length < financial.total * 0.97)
  )
    throw Error('财务数据不完整或报告期不符，已保留原有记录。')
}

// Exported pure helpers are exercised with the same screen machinery as the UI.
export function captureScreen(
  screen: SavedScreen,
  group: WatchGroup,
  market: Market,
  financial: Factors | undefined,
  quoted: string,
  financialAt: string,
  visit: string,
) {
  const s = screen.criteria
  requireGoodSources(s, market, financial)
  const needs = needsFactors(s),
    codes = scopeCodes(s, group),
    watched = new Set(codes)
  const selected = fields(s)
  const population = combine(market.rows, needs ? financial!.rows : undefined).filter(
    (m) => (!s.board || segment(m.code) === s.board) && (!s.watch || watched.has(m.code)),
  )
  const matched = new Set(filter(population, s, codes).map((m) => m.code))
  const rows: Observation[] = []
  const seen = new Set<string>()
  for (const m of population) {
    const q = m.q
    if (!isCN(m.code) || !isCode(m.code) || seen.has(m.code)) throw Error('行情代码异常，请刷新数据。')
    seen.add(m.code)
    if (
      !q ||
      q.day !== market.day ||
      q.currency !== 'CNY' ||
      !number(q.price) ||
      q.price <= 0 ||
      !m.name ||
      !number(q.volume) ||
      q.volume <= 0 ||
      !/^\d\d:\d\d:\d\d$/.test(q.time)
    )
      continue
    if (
      needs &&
      (!m.f ||
        !/^20\d\d-(03-31|06-30|09-30|12-31)$/.test(m.f.period) ||
        (s.period !== 'latest' && m.f.period !== s.period) ||
        m.f.period > financialAt.slice(0, 10))
    )
      continue
    if (s.sector && (!m.f?.sector || m.f.sector === '未分类')) continue
    const values = selected.map((c) => c.v(m))
    if (!values.every(number)) continue
    rows.push([
      m.code,
      needs ? m.f!.period : '',
      m.name,
      s.sector ? m.f!.sector : '',
      matched.has(m.code),
      ...values,
    ])
  }
  const total = s.watch ? codes.filter((c) => !s.board || segment(c) === s.board).length : population.length
  const request: Request = {
    screen,
    group: s.watch ? group.id : '',
    codes,
    day: market.day,
    quoted,
    financial: needs ? financialAt : '',
    visit,
    rows,
  }
  return { request, omitted: total - rows.length }
}

function passes(value: number, b: Filter) {
  return (!b.min || value >= Number(b.min)) && (!b.max || value <= Number(b.max))
}
function meta(prior: Prior): Counts {
  const { day, created, quoted, financial, known, matched } = prior
  return { day, created, quoted, financial, known, matched }
}

export function compareScreen(request: Request, prior?: Prior | null): Comparison | undefined {
  if (
    !prior ||
    prior.day > request.day ||
    prior.quoted > request.quoted ||
    prior.financial > request.financial
  )
    return
  const s = request.screen.criteria,
    cs = fields(s)
  const earlier = new Map(prior.rows.map((r) => [r[0], r]))
  if (earlier.size !== prior.rows.length || prior.known !== earlier.size) return
  const changes: Change[] = []
  let comparable = 0,
    switched = 0,
    newlySeen = 0
  for (const [code, period, name, sector, member, ...values] of request.rows) {
    const then = earlier.get(code)
    if (!then) {
      newlySeen++
      continue
    }
    earlier.delete(code)
    const [, beforePeriod, beforeName, beforeSector, wasIn, ...priorValues] = then
    if (values.length !== priorValues.length || !priorValues.every(number) || typeof wasIn !== 'boolean')
      continue
    if (beforePeriod !== period) switched++
    else comparable++
    if (wasIn === member) continue
    const reasons: Reason[] = []
    for (const filter of s.filters) {
      const i = cs.findIndex((c) => c.id === filter.field)
      const before = priorValues[i],
        after = values[i]
      if (passes(before, filter) !== passes(after, filter)) {
        reasons.push({ field: cs[i].name, unit: cs[i].unit, before, after, test: terms(filter) })
      }
    }
    if (s.sector && (beforeSector === s.sector) !== (sector === s.sector))
      reasons.push({ field: '行业', unit: '', before: beforeSector, after: sector, test: s.sector })
    if (s.noST && beforeName !== name) {
      const flagged = (text: string) => /(^\*?ST|^S\*?ST|退)/i.test(text)
      if (flagged(beforeName) !== flagged(name))
        reasons.push({ field: '简称', unit: '', before: beforeName, after: name, test: '剔除 ST 及退市标记' })
    }
    if (reasons.length) changes.push({ code, name, beforePeriod, period, member, reasons })
  }
  changes.sort((a, b) => Number(b.member) - Number(a.member) || a.code.localeCompare(b.code))
  return { base: meta(prior), changes, comparable, switched, lost: earlier.size, newlySeen }
}

const rollover = (c: Change) => c.period !== c.beforePeriod
const groupOf = (c: Change): Scope => (rollover(c) ? 'rollover' : c.member ? 'entered' : 'exited')
const action = (c: Change) =>
  rollover(c) ? '财报换期 · ' + (c.member ? '现符合' : '现不符') : c.member ? '新入选' : '已退出'
const dateText = (date: string) => date.slice(0, 19).replace('T', ' ')
const display = (v: number | string) =>
  typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 4 }) : v
function evidence(r: Reason) {
  const left = display(r.before),
    right = display(r.after)
  // A close crossing must not look like an unchanged value after rounding.
  const exact = left === right && r.before !== r.after
  return (
    r.field +
    ' ' +
    (exact ? r.before : left) +
    ' → ' +
    (exact ? r.after : right) +
    ' ' +
    r.unit +
    '（' +
    r.test +
    '）'
  )
}

function workbook(
  screen: SavedScreen,
  group: string,
  review: Review,
  comparison: Comparison,
  basis: Basis,
): Sheet[] {
  const prev = comparison.base,
    now = review.current
  const sheets: Sheet[] = [
    {
      name: '条件变化',
      rows: [
        [
          '证券代码',
          '简称',
          '变化',
          '原报告期',
          '当前报告期',
          '指标',
          '单位',
          '原值',
          '当前值',
          '条件',
          '原行情日',
          '当前行情日',
        ],
        ...comparison.changes.flatMap((c) =>
          c.reasons.map((r) => [
            label(c.code),
            c.name,
            action(c),
            c.beforePeriod,
            c.period,
            r.field,
            r.unit,
            r.before,
            r.after,
            r.test,
            prev.day,
            now.day,
          ]),
        ),
      ],
    },
    {
      name: '每日记录',
      rows: [
        ['行情日', '当日首次记录', '完整样本', '符合条件', '行情获取', '财报获取'],
        ...review.history.map((h) => [h.day, h.created, h.known, h.matched, h.quoted, h.financial]),
      ],
    },
    {
      name: '范围与口径',
      rows: [
        ['项目', '内容'],
        ['条件名称', screen.name],
        ['范围', describe(screen.criteria, group)],
        ['对比基准', basis === 'previous' ? '上次访问' : '上个已记录交易日的首次样本'],
        ['上次记录', prev.created],
        ['原行情获取', prev.quoted],
        ['当前行情获取', now.quoted],
        ['原财报获取', prev.financial],
        ['当前财报获取', now.financial],
        ['可比样本', comparison.comparable],
        ['报告期变化', comparison.switched],
        ['仅原样本有数据', comparison.lost],
        ['仅当前样本有数据', comparison.newlySeen],
        [
          '说明',
          '同一证券有多项触发条件时分行列示。仅统计两次样本均齐全且报告期一致的入选、退出。财报换期单列。',
        ],
      ],
    },
  ]
  return sheets
}

type DetailsProps = {
  screen: SavedScreen
  data: Review
  choice: Basis
  basis: (value: Basis) => void
} & Apply
function Details({ screen, data, apply, choice, basis }: DetailsProps) {
  const { open, group, editNote } = useDesk()
  const [scope, show] = useState<Scope>('all')
  const [query, search] = useState('')
  const [limit, more] = useState(8)
  const selected = data[choice] ? choice : data.previous ? 'previous' : 'priorDay'
  const comparison = data[selected]
  const changes = comparison?.changes || []
  const entered = changes.filter((c) => groupOf(c) === 'entered').length
  const exited = changes.filter((c) => groupOf(c) === 'exited').length
  const switched = changes.length - entered - exited
  const term = query.trim().toLowerCase()
  const visible = changes.filter(
    (c) =>
      (scope === 'all' ? !rollover(c) : groupOf(c) === scope) &&
      (!term || (c.name + ' ' + label(c.code)).toLowerCase().includes(term)),
  )
  const current = data.current
  const prev = comparison?.base
  const condition = describe(screen.criteria, group.name)
  const dateRange = prev ? prev.day + ' → ' + current.day : current.day
  const options: Record<Scope, string> = {
    all: '入选及退出 ' + (entered + exited),
    entered: '入选 ' + entered,
    exited: '退出 ' + exited,
    rollover: '换期变化 ' + switched,
  }
  return (
    <div className="st-detail">
      <div className="st-section st-top">
        <div className="st-scope">
          <span>{condition}</span>
          <small>
            {dateRange}　当前符合 {current.matched.toLocaleString()} / {current.known.toLocaleString()} 家
            {data.omitted > 0 && ' · 缺项 ' + data.omitted.toLocaleString() + ' 家'}
          </small>
        </div>
        <div className="line">
          <button className="btn small" onClick={() => apply(screen.criteria)}>
            打开条件 <ArrowRight size={14} />
          </button>
          <Export
            compact
            text="导出选股变化"
            disabled={!comparison}
            run={() =>
              exportBook(
                '选股跟踪-' + screen.name + '-' + current.day,
                workbook(screen, group.name, data, comparison!, selected),
              )
            }
          />
        </div>
      </div>
      {comparison && prev ? (
        <>
          <div className="st-section st-tools">
            <div className="switch">
              {(['previous', 'priorDay'] as const).map((k) => (
                <button
                  key={k}
                  disabled={!data[k]}
                  className={selected === k ? 'on' : ''}
                  onClick={() => {
                    basis(k)
                    show('all')
                    search('')
                    more(8)
                  }}
                >
                  {k === 'previous' ? '上次访问' : '上个记录日'}
                </button>
              ))}
            </div>
            <div className="line">
              <select
                className="field"
                aria-label="选股变动类型"
                value={scope}
                onChange={(e) => {
                  show(e.target.value as Scope)
                  more(8)
                }}
              >
                {(Object.keys(options) as Scope[]).map((k) => (
                  <option key={k} value={k}>
                    {options[k]}
                  </option>
                ))}
              </select>
              <input
                className="field"
                type="search"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  more(8)
                }}
                aria-label="检索选股变动"
                placeholder="代码或名称"
              />
            </div>
          </div>
          {visible.length > 0 ? (
            <div className="st-rows">
              {visible.slice(0, limit).map((c) => (
                <div className="st-row" key={c.code}>
                  <button className="security" onClick={() => open(c.code)}>
                    {c.name}
                    <small>{label(c.code)}</small>
                  </button>
                  <div className="st-reasons">
                    <div className="st-action">
                      <b className={rollover(c) ? 'warning' : c.member ? 'st-enter' : 'muted'}>{action(c)}</b>
                      {c.period && (
                        <small>
                          {rollover(c) && shortPeriod(c.beforePeriod) + ' → '}
                          {shortPeriod(c.period)}
                        </small>
                      )}
                    </div>
                    {c.reasons.map((r, i) => (
                      <span key={i}>{evidence(r)}</span>
                    ))}
                  </div>
                  <button
                    className="icon"
                    title={'记录' + c.name + '的变化'}
                    onClick={() =>
                      editNote(
                        c.code,
                        [
                          '「' + screen.name + '」' + action(c) + ' · ' + c.name + ' ' + label(c.code),
                          condition,
                          '行情日 ' +
                            dateRange +
                            '，行情获取 ' +
                            dateText(prev.quoted) +
                            ' → ' +
                            dateText(current.quoted),
                          c.period ? '报告期 ' + c.beforePeriod + ' → ' + c.period : '',
                          ...c.reasons.map(evidence),
                        ]
                          .filter(Boolean)
                          .join('\n'),
                      )
                    }
                  >
                    <NotebookPen size={15} />
                  </button>
                </div>
              ))}
              {limit < visible.length && (
                <button className="link st-more" onClick={() => more(limit + 32)}>
                  查看更多（已显示 {limit} / {visible.length}）
                </button>
              )}
            </div>
          ) : (
            <div className="st-section st-none">
              {query || scope !== 'all'
                ? '当前筛选没有结果。'
                : comparison.comparable
                  ? '可比范围内没有入选或退出。'
                  : '两次没有可直接比较的样本。'}
              {switched > 0 && scope !== 'rollover' && (
                <button
                  className="link"
                  onClick={() => {
                    show('rollover')
                    search('')
                    more(8)
                  }}
                >
                  查看 {switched} 家财报换期变化
                </button>
              )}
            </div>
          )}
          <div className="st-section st-info">
            对比 {dateText(prev.created)} 的{selected === 'previous' ? '访问记录' : '当日首次记录'} · 可比{' '}
            {comparison.comparable.toLocaleString()} 家
            {(comparison.switched > 0 || comparison.lost > 0 || comparison.newlySeen > 0) && (
              <span>
                不计入入选或退出 · 财报换期 {comparison.switched}，仅上次有数据 {comparison.lost}
                ，仅本次有数据 {comparison.newlySeen}
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="st-section st-none">
          已建立这组条件的首次记录。下次打开终端时可查看入选、退出和触发条件。
        </div>
      )}
      <details className="st-history">
        <summary>历史与口径 · 已记录 {data.history.length} 个交易日</summary>
        <div>
          <p>
            当前行情获取于 {dateText(current.quoted)}
            {current.financial && '，财务获取于 ' + dateText(current.financial)}（北京时间）。
          </p>
          <p>
            仅比较两次均有成交、所需指标完整且报告期相同的公司。换期后改变入选状态的公司单列。行情使用当时快照，除权、停牌和盘中成交进度都会影响比较。
          </p>
          <p>
            以同一组条件的上次打开记录或前一个已记录交易日的首次样本为基准。条件或限定的自选范围改变后独立记录。以下是每个交易日首次记录时的样本。
          </p>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>行情日</th>
                  <th>首次记录</th>
                  <th>完整样本</th>
                  <th>入选</th>
                </tr>
              </thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.day}>
                    <td>{h.day}</td>
                    <td>{dateText(h.created)}</td>
                    <td>{h.known.toLocaleString()}</td>
                    <td>{h.matched.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </div>
  )
}

type TrackedProps = Apply & { screen: SavedScreen; active: boolean; choose: () => void; index: number }
function Tracked({ screen, active, choose, index, apply }: TrackedProps) {
  const { market, factors, group } = useDesk()
  const [choice, basis] = useState<Basis>('previous')
  const s = screen.criteria
  const need = needsFactors(s)
  const custom = need && s.period !== 'latest'
  const enabled = active || !custom
  const historical = useData<Factors>(enabled && custom ? '/api/factors?period=' + s.period : null)
  const financial = custom ? historical : factors
  const stale = !!(market.meta?.stale || market.error || (need && (financial.meta?.stale || financial.error)))
  const waiting = market.loading || (need && financial.loading)
  const quotes = market.data,
    report = need ? financial.data : undefined
  const quoted = market.meta?.fetched || '',
    financialAt = need ? financial.meta?.fetched || '' : ''
  const [result, update] = useState<{ state: string; data?: Review; error?: string }>()
  const state = JSON.stringify([
    screen,
    s.watch ? [group.id, scopeCodes(s, group)] : null,
    quoted,
    financialAt,
  ])
  const ready = result?.state === state
  const error = !enabled ? '' : stale ? '数据过期或加载失败，已暂停记录。' : ready ? result?.error : ''
  const data = enabled && !stale && ready ? result?.data : undefined
  useEffect(() => {
    if (!enabled || stale || waiting || !quotes || !quoted || (need && (!report || !financialAt))) return
    let cancelled = false
    const run = async () => {
      try {
        if (!currentVisit) currentVisit = uid()
        const { request, omitted } = captureScreen(
          screen,
          group,
          quotes,
          report,
          quoted,
          financialAt,
          currentVisit,
        )
        if (!request.rows.length) throw Error('当前范围没有可完整核对的样本，已保留原有记录。')
        const response = await json<Reply>('/api/screen-history', request)
        if (cancelled) return
        if (response.warning) throw Error(response.warning)
        const current: Counts = {
          day: request.day,
          quoted,
          financial: financialAt,
          created: '',
          known: request.rows.length,
          matched: request.rows.filter((r) => r[4]).length,
        }
        update({
          state,
          data: {
            current,
            omitted,
            previous: compareScreen(request, response.previous),
            priorDay: compareScreen(request, response.priorDay),
            history: response.history || [],
          },
        })
      } catch (e) {
        if (!cancelled) update({ state, error: message(e) })
      }
    }
    const timer = setTimeout(run, index * 100)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [state, enabled, stale, waiting, quotes, quoted, need, report, financialAt, screen, group, index])
  const base = data?.[choice] || data?.previous || data?.priorDay
  const changes = base?.changes.filter((c) => !rollover(c))
  const entries = changes?.filter((c) => c.member).length || 0
  const line = error
    ? '暂未比较'
    : !enabled
      ? '展开读取指定财期'
      : !data
        ? '正在核对…'
        : !base
          ? '首次记录'
          : base.comparable
            ? '入选 ' + entries + '　退出 ' + (changes!.length - entries)
            : '暂无可比样本'
  return (
    <div className={'st-block' + (active ? ' active' : '')}>
      <button className="st-title" aria-expanded={active} onClick={choose}>
        <b>{screen.name}</b>
        <span className={error ? 'warning' : entries ? 'st-enter' : 'muted'}>{line}</span>
      </button>
      {active && error && (
        <div className="st-section st-error">
          <span>{error}</span>
          <button
            className="link"
            disabled={waiting}
            onClick={() => {
              market.refresh()
              if (need) financial.refresh()
            }}
          >
            刷新数据
          </button>
        </div>
      )}
      {active && data && (
        <Details key={state} screen={screen} data={data} apply={apply} choice={choice} basis={basis} />
      )}
    </div>
  )
}

export function ScreenTracking({ apply }: Apply) {
  const { desk } = useDesk()
  const [name, select] = useState('')
  const list = desk.screens
  const selected = list.find((s) => s.name === name) || list[0]
  const displayed = useMemo(() => {
    const result = list.slice(0, autoLimit)
    if (selected && !result.includes(selected)) result.push(selected)
    return result
  }, [list, selected])
  if (!selected) return null
  return (
    <section className="panel st-panel">
      <div className="panel-head flex-wrap">
        <div className="line">
          <h2>选股跟踪</h2>
          <small>已存 {list.length} 组</small>
        </div>
        {list.length > 1 && (
          <select
            className="field"
            aria-label="选择已存条件"
            value={selected.name}
            onChange={(e) => select(e.target.value)}
          >
            {list.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {displayed.map((screen, i) => (
        <Tracked
          key={screen.name}
          screen={screen}
          active={screen === selected}
          choose={() => select(screen.name)}
          index={i}
          apply={apply}
        />
      ))}
      {(list.length > autoLimit ||
        list.some((s) => s.criteria.period !== 'latest' && needsFactors(s.criteria))) && (
        <p className="st-section st-info">
          最近 {autoLimit} 组随市场快照跟踪。更早保存的条件及指定财期的财务筛选在选中时更新。
        </p>
      )}
    </section>
  )
}
