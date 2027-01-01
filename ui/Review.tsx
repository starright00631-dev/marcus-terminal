import { useEffect, useMemo, useReducer, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  NotebookPen,
  Pencil,
  RefreshCw,
  Search,
} from 'lucide-react'
import { exportBook, json, message } from './api'
import type { Bars, Packet } from './api'
import { Export } from './Common'
import { Lines } from './chart'
import { barsPath, fmt, indices, isIndex, isoDay, label, number, pct, tone } from './model'
import type { Note } from './model'
import { useDesk } from './workspace'
import './review.css'

const PAGE = 6
const markets = {
  cn: {
    name: 'A 股',
    zone: 'Asia/Shanghai',
    indices: ['sh000300', 'sh000001', 'sh000905', 'sz399006', 'sh000688', 'sz899050'],
  },
  hk: { name: '港股', zone: 'Asia/Hong_Kong', indices: ['hkHSI', 'hkHSCEI', 'hkHSTECH'] },
  us: { name: '美股', zone: 'America/New_York', indices: ['us.INX', 'us.IXIC', 'us.DJI'] },
}
type Market = keyof typeof markets
const market = (code: string): Market => (code.startsWith('us') ? 'us' : code.startsWith('hk') ? 'hk' : 'cn')
const clocks = new Map<string, Intl.DateTimeFormat>()
function tradingDate(code: string, stamp: string | number) {
  // Older backups can contain an exchange date without a time.
  if (typeof stamp === 'string' && /^\d{4}-\d\d-\d\d$/.test(stamp)) return stamp
  const when = new Date(stamp)
  if (!number(when.valueOf())) return ''
  const zone = markets[market(code)].zone
  if (!clocks.has(zone))
    clocks.set(
      zone,
      new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }),
    )
  return clocks.get(zone)!.format(when)
}
const previous = (day: string) => new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10)
const earlier = (a: string, b: string) => (b && b < a ? b : a)
const readable = (s: string) => s.slice(0, 16).replace('T', ' ')
const relative = (x: number, base = '基准') =>
  Math.abs(x) < 0.005
    ? '与' + base + '持平（按两位小数）'
    : '涨跌幅' + (x > 0 ? '高于' : '低于') + base + ' ' + fmt(Math.abs(x)) + ' 个百分点'
const delayed = (cut: string, last: string) => Date.parse(cut) - Date.parse(last) > 7 * 86400000
const adjustment = (code: string, h?: History) =>
  !h ? '' : isIndex(code) ? '指数' : h.adjustment === 'qfq' ? '前复权' : '不复权'
const horizonText = (n: number) => (n ? '起点后 ' + n + ' 个交易日' : '截至可用末日')

type Price = { date: string; close: number }
type History = Omit<Bars, 'rows'> & {
  rows: Price[]
  fetched: string
  stale: boolean
  warning?: string
  completeThrough: string
}
type Loaded = { history?: History; error?: string }
type Item = { note: Note; day: string; cut: string; benchmark: string }
type Point = { date: string; stock: number; index: number | null }
type Result = {
  pending: boolean
  reason: string
  points: Point[]
  gain: number | null
  basis: number | null
  spread: number | null
  drawdown: number | null
  warnings: string[]
  lagging?: boolean
}
type ReviewRow = Item & Result & { stock?: History; reference?: History }

function history(code: string, p: Packet<Bars>): History {
  const bars = p.data.rows
  if (!bars.length) throw Error('日线为空')
  const rows: Price[] = []
  for (let i = 0; i < bars.length; i++) {
    const { date, close, volume } = bars[i]
    const when = new Date(date)
    if (!number(+when) || when.toISOString().slice(0, 10) !== date || (i > 0 && date <= bars[i - 1].date))
      throw Error('日线日期异常')
    // Exclude weekend placeholders and zero-volume suspension bars. Missing
    // volume alone is normal for some index feeds.
    if (when.getUTCDay() === 0 || when.getUTCDay() === 6 || (!isIndex(code) && volume === 0)) continue
    rows.push({ date, close })
  }
  if (!rows.length) throw Error('没有可用交易日')
  const fetched = tradingDate(code, p.fetched)
  if (!fetched) throw Error('缺少日线取数时间')
  // Never promote yesterday's cached intraday bar to a completed daily close.
  return {
    ...p.data,
    rows,
    fetched: p.fetched,
    completeThrough: previous(fetched),
    stale: p.stale,
    warning: p.warning,
  }
}

// Only this page's symbols are queued. Changing filters discards unstarted
// requests and leaves the same two worker slots to finish in-flight requests.
function useHistories(codes: string[]) {
  const [, render] = useReducer((x: number) => x + 1, 0)
  const state = useMemo(
    () => ({
      cache: new Map<string, Loaded>(),
      running: new Set<string>(),
      queue: [] as string[],
      active: false,
      force: new Set<string>(),
    }),
    [],
  )
  const key = codes.join(',')
  const pump = useMemo(
    () =>
      function load() {
        while (state.active && state.running.size < 2 && state.queue.length) {
          const code = state.queue.shift()!
          if (state.running.has(code) || state.cache.has(code)) continue
          state.running.add(code)
          const path =
            barsPath(code, isIndex(code) ? 'raw' : 'qfq') + (state.force.delete(code) ? '&refresh=1' : '')
          json<Packet<Bars>>(path)
            .then((p) => state.cache.set(code, { history: history(code, p) }))
            .catch((e) => state.cache.set(code, { error: message(e) }))
            .finally(() => {
              state.running.delete(code)
              if (state.active) {
                render()
                load()
              }
            })
        }
      },
    [state],
  )
  useEffect(() => {
    state.active = true
    state.queue = key ? key.split(',') : []
    if (state.cache.size > 48) {
      const keep = new Set(state.queue)
      for (const k of state.cache.keys()) {
        if (!keep.has(k)) state.cache.delete(k)
        if (state.cache.size <= 36) break
      }
    }
    pump()
    return () => {
      state.active = false
      state.queue = []
    }
  }, [key, state, pump])
  function refresh() {
    state.queue = [...codes]
    for (const c of codes) {
      state.cache.delete(c)
      state.force.add(c)
    }
    render()
    pump()
  }
  return { cache: state.cache, refresh }
}

function measure(item: Item, period: number, stock?: Loaded, ref?: Loaded): Result {
  const { day, cut, note, benchmark } = item
  const warnings: string[] = []
  const empty = (reason: string, pending = false): Result => ({
    pending,
    reason,
    warnings,
    points: [],
    gain: null,
    basis: null,
    spread: null,
    drawdown: null,
  })
  if (!day) return empty('笔记日期无效')
  if (day >= cut) return empty('截止日尚无后续收盘')
  if (!stock || !ref) return empty('正在读取日线…', true)
  const a = stock.history,
    b = ref.history
  if (!a) return empty(stock.error || '证券日线缺失')
  if (a.stale || b?.stale) warnings.push('使用过期缓存')
  if (!isIndex(note.code) && a.adjustment !== 'qfq') warnings.push('未复权，分红拆股会影响涨跌')
  if (day < a.rows[0].date) return empty('笔记早于证券历史起点 ' + a.rows[0].date)
  const ownCut = earlier(cut, a.completeThrough)
  const own = a.rows.filter((r) => r.date > day && r.date <= ownCut)
  if (!own.length) return empty('尚无后续收盘，可能休市、停牌或日线滞后')
  const indexRows = b?.rows.filter((r) => r.date > day && r.date <= earlier(cut, b.completeThrough)) || []
  let aligned: Point[] = []
  if (!b || day < b.rows[0].date || !indexRows.length) {
    warnings.push(
      (ref.error || (!b ? '基准日线缺失' : day < b.rows[0].date ? '基准历史不足' : '基准未更新')) +
        '，只列证券',
    )
    aligned = own.map((r) => ({ date: r.date, stock: r.close, index: null }))
  } else {
    const map = new Map(indexRows.map((r) => [r.date, r.close]))
    aligned = own
      .filter((r) => map.has(r.date))
      .map((r) => ({ date: r.date, stock: r.close, index: map.get(r.date)! }))
    if (!aligned.length) return empty('与' + indices[benchmark] + '没有共同交易日')
    if (aligned[0].date !== own[0].date || aligned[0].date !== indexRows[0].date)
      warnings.push('起点顺延至共同交易日')
    if (
      !period &&
      (aligned.at(-1)!.date !== own.at(-1)!.date || aligned.at(-1)!.date !== indexRows.at(-1)!.date)
    )
      warnings.push('末日按共同交易日对齐')
  }
  const count = aligned.length - 1
  if (period && count < period) return empty('起点后仅 ' + count + ' 日，未满 ' + period + ' 日')
  if (!count) return empty('只有起点 ' + aligned[0].date + '，等待下次收盘')
  const points = period ? aligned.slice(0, period + 1) : aligned
  const first = points[0],
    end = points.at(-1)!
  if (
    points.some(
      (p) => !number(p.stock) || p.stock <= 0 || (p.index !== null && (!number(p.index) || p.index <= 0)),
    )
  )
    return empty('区间含无效或非正价格')
  const lagging = !period && delayed(cut, end.date)
  if (lagging) warnings.push('末日距截止日超过 7 天')
  let peak = first.stock,
    drawdown = 0
  for (const p of points) {
    peak = Math.max(peak, p.stock)
    drawdown = Math.min(drawdown, 100 * (p.stock / peak - 1))
  }
  const gain = 100 * (end.stock / first.stock - 1)
  const basis = end.index !== null && first.index !== null ? 100 * (end.index / first.index - 1) : null
  const spread = basis === null ? null : gain - basis
  if (!number(gain) || (basis !== null && !number(basis)) || (spread !== null && !number(spread)))
    return empty('价格超出计算范围')
  return { pending: false, reason: '', warnings, points, gain, basis, spread, drawdown, lagging }
}

function status(note: Note, today: string) {
  if (note.done) return '已复核'
  if (!note.due) return '未安排'
  if (note.due === today) return '今天到期'
  if (note.due < today)
    return '逾期 ' + Math.round((Date.parse(today) - Date.parse(note.due)) / 86400000) + ' 天'
  return '待复核'
}
function followup(row: ReviewRow) {
  const { points, note, day, benchmark, gain, basis, spread, stock, reference } = row
  const first = points[0],
    last = points.at(-1)
  return [
    '【复盘】' + label(note.code) + '　原笔记 ' + day,
    note.text.slice(0, 300).replace(/[\ud800-\udbff]$/, '') + (note.text.length > 300 ? '…' : ''),
    first && last
      ? [
          first.date + ' 至 ' + last.date + '　' + adjustment(note.code, stock) + '涨跌 ' + pct(gain),
          number(basis) && number(spread)
            ? indices[benchmark] + ' ' + pct(basis) + '　' + relative(spread)
            : '未比较基准',
          '区间最大回撤 ' + pct(row.drawdown, false) + '　' + (points.length - 1) + ' 个交易日',
          [stock?.source, number(basis) && reference?.source].filter(Boolean).join(' / ') + ' 日线',
        ].join('\n')
      : row.reason,
    ...row.warnings,
    '\n原判断的验证结果\n\n改变判断的证据\n\n下次复核事项\n',
  ].join('\n')
}

function Observations({ rows, select }: { rows: ReviewRow[]; select: (id: string) => void }) {
  const { name } = useDesk()
  // Do not silently promote stale prices or an unadjusted split into a finding.
  const clean = rows.filter(
    (r) =>
      number(r.spread) &&
      number(r.drawdown) &&
      !r.stock?.stale &&
      !r.reference?.stale &&
      (isIndex(r.note.code) || r.stock?.adjustment === 'qfq') &&
      !r.lagging,
  )
  if (rows.some((r) => r.pending) || !clean.length) return null
  const farthest = clean.reduce((a, b) => (Math.abs(a.spread!) >= Math.abs(b.spread!) ? a : b))
  const deepest = clean.reduce((a, b) => (a.drawdown! <= b.drawdown! ? a : b))
  function pin(r: ReviewRow) {
    return (
      <button type="button" className="rv-pin" onClick={() => select(r.note.id)}>
        {indices[r.note.code] || name(r.note.code)}{' '}
        <span>
          {r.points[0].date} 至 {r.points.at(-1)!.date}
        </span>
      </button>
    )
  }
  return (
    <div className="rv-findings">
      <div>
        <b>本页观察</b>
        <small>共 {clean.length} 条可用</small>
      </div>
      <div>
        <p>
          {pin(farthest)}　
          <strong className={tone(farthest.spread)}>
            {relative(farthest.spread!, indices[farthest.benchmark])}
          </strong>
          {clean.length > 1 ? '，本页偏离最大' : ''}。
        </p>
        <p>
          {deepest !== farthest && <>{pin(deepest)}　</>}
          {clean.length > 1 ? '本页最深回撤' : '区间最大回撤'} <strong>{pct(deepest.drawdown, false)}</strong>
          。{clean.length > 1 && '各条起止日可能不同，点击证券可查看区间走势。'}
        </p>
      </div>
    </div>
  )
}

function workbook(rows: ReviewRow[], today: string, period: number) {
  return exportBook('笔记复盘-' + today, [
    {
      name: '本页复盘',
      rows: [
        [
          '序号',
          '证券',
          '创建时间',
          '交易所记录日',
          '截止日上限',
          '窗口',
          '复核进度',
          '复核日期',
          '起点',
          '末日',
          '间隔交易日',
          '涨跌 (%)',
          '基准',
          '基准涨跌 (%)',
          '差值 (百分点)',
          '最大回撤 (%)',
          '证券口径',
          '证券来源',
          '证券取数时间',
          '基准来源',
          '基准取数时间',
          '状态与限制',
          '原笔记',
        ],
        ...rows.map((r, i) => [
          i + 1,
          label(r.note.code),
          r.note.at,
          r.day,
          r.cut,
          horizonText(period),
          status(r.note, today),
          r.note.due,
          r.points[0]?.date || '',
          r.points.at(-1)?.date || '',
          r.points.length ? r.points.length - 1 : null,
          r.gain,
          indices[r.benchmark],
          r.basis,
          r.spread,
          r.drawdown,
          adjustment(r.note.code, r.stock),
          r.stock?.source || '',
          r.stock?.fetched || '',
          r.reference?.source || '',
          r.reference?.fetched || '',
          [r.reason, ...r.warnings].filter(Boolean).join('；'),
          r.note.text,
        ]),
      ],
    },
    {
      name: '区间收盘价',
      rows: [
        ['序号', '证券', '交易日', '证券收盘', '基准', '基准收盘'],
        ...rows.flatMap((r, i) =>
          r.points.map((p) => [i + 1, label(r.note.code), p.date, p.stock, indices[r.benchmark], p.index]),
        ),
      ],
    },
    {
      name: '口径',
      rows: [
        ['项目', '定义'],
        ['起点', '笔记在交易所当地日期之后的首个共同收盘。缺基准时仅列证券自身区间。'],
        ['末日', '最多到当地昨天和行情取数日前一天。固定窗口需走满相应交易日。'],
        ['价格', '按本币日线计算，不另加股息、汇率、费用。前复权价格取当前数据源，历史值可能修订。'],
        ['差值', '证券涨跌减同区间基准涨跌，以百分点计。'],
        ['最大回撤', '区间内证券收盘价较此前最高收盘价的最大跌幅。'],
        ['解释', '笔记正文可以修改，保留初次创建日。区间涨跌不代表交易收益或预测正确率。'],
      ],
    },
  ])
}

function Evidence({ r }: { r: ReviewRow }) {
  const { name } = useDesk()
  const { note, points, benchmark, stock, reference } = r
  const first = points[0],
    last = points.at(-1)
  const lines = first
    ? [{ name: name(note.code), data: points.map((p) => 100 * (p.stock / first.stock - 1)) }]
    : []
  const base = first?.index
  if (number(base))
    lines.push({ name: indices[benchmark], data: points.map((p) => 100 * (p.index! / base - 1)) })
  return (
    <div className="rv-evidence">
      <div className="rv-note">
        <div className="between flex-wrap">
          <b>原笔记</b>
          <small>创建日 {r.day}（市场当地）</small>
        </div>
        <p>{note.text}</p>
        {number(note.price) && (
          <small>
            笔记附带报价　{note.day || '日期未记录'}　{fmt(note.price)}，仅供核对
          </small>
        )}
      </div>
      <div className="rv-proof">
        {first && last ? (
          <>
            <div className="between flex-wrap">
              <b>累计价格涨跌</b>
              <small>
                最大回撤 {pct(r.drawdown, false)}　{points.length - 1} 个交易日
              </small>
            </div>
            <Lines height={176} dates={points.map((p) => p.date)} lines={lines} />
            <div className="rv-key">
              <span>{name(note.code)}</span>
              <span>
                {fmt(first.stock, 3)} → {fmt(last.stock, 3)}
              </span>
            </div>
            {number(base) && (
              <div className="rv-key rv-index">
                <span>{indices[benchmark]}</span>
                <span>
                  {fmt(base, 3)} → {fmt(last.index, 3)}
                </span>
              </div>
            )}
          </>
        ) : (
          <p>{r.reason}</p>
        )}
        <small>价格日期上限　{r.cut}</small>
        {(
          [
            [note.code, stock],
            [benchmark, reference],
          ] as const
        ).map(([code, h]) =>
          h ? (
            <small key={code}>
              {indices[code] || name(code)}　{h.source} {adjustment(code, h)}　{readable(h.fetched)}{' '}
              取数（北京时间）{h.stale ? ' · 过期缓存' : ''}
              {h.warning && <span className="warning">　{h.warning}</span>}
            </small>
          ) : null,
        )}
      </div>
    </div>
  )
}

function RecordRow({
  r,
  today,
  expanded,
  expand,
}: {
  r: ReviewRow
  today: string
  expanded: boolean
  expand: () => void
}) {
  const { name, patch, editNote, open, notify } = useDesk()
  const { note, points, day, benchmark, stock, spread } = r
  const first = points[0],
    end = points.at(-1)
  const due = !note.done && note.due && note.due <= today
  const benchmarkName = indices[benchmark]
  function toggle() {
    patch((old) => ({ notes: old.notes.map((n) => (n.id === note.id ? { ...n, done: !n.done } : n)) }))
    notify(note.done ? '已恢复待复核状态' : '已标记为复核完成')
  }
  return (
    <article id={'review-' + note.id} className={'rv-item' + (expanded ? ' rv-active' : '')}>
      <div className="rv-grid">
        <div className="rv-main">
          <div className="line flex-wrap">
            <button className="link" onClick={() => open(note.code)}>
              {name(note.code)}
            </button>
            <small>
              {label(note.code)}　{day}
            </small>
          </div>
          <button className="rv-preview" onClick={expand} aria-expanded={expanded}>
            {note.text.slice(0, 160)}
          </button>
        </div>
        <div className="rv-due">
          <span className={due ? 'warning' : note.done ? 'down' : 'muted'}>{status(note, today)}</span>
          <small>{note.due || '无复核日'}</small>
        </div>
        {first && end ? (
          <div className="rv-interval">
            <span>{first.date}</span>
            <small>至 {end.date}</small>
          </div>
        ) : (
          <div className="rv-interval rv-unavailable" role="status">
            {r.reason}
          </div>
        )}
        {first && (
          <>
            <div className="rv-num">
              <strong className={tone(r.gain)}>{pct(r.gain)}</strong>
              <small>{adjustment(note.code, stock)}</small>
            </div>
            <div className="rv-num">
              <strong className={tone(r.basis)}>{pct(r.basis)}</strong>
              <small>{benchmarkName}</small>
            </div>
            <div className="rv-num">
              <strong className={tone(spread)}>{fmt(spread, 2, true)}</strong>
              <small>百分点</small>
            </div>
          </>
        )}
        <div className="rv-actions">
          <button className="btn small" disabled={r.pending} onClick={() => editNote(note.code, followup(r))}>
            <NotebookPen size={13} />
            写复盘
          </button>
          <button
            className="icon"
            title={note.done ? '重新打开复核' : '完成复核'}
            aria-label={note.done ? '重新打开复核' : '完成复核'}
            onClick={toggle}
          >
            <Check size={16} />
          </button>
          <button
            className="icon"
            title="修改原笔记或复核日"
            aria-label="修改原笔记或复核日"
            onClick={() => editNote(note.code, note.text, note)}
          >
            <Pencil size={14} />
          </button>
          <button className="link" onClick={expand} aria-expanded={expanded}>
            {expanded ? '收起' : '详情'}
            <ChevronDown size={13} />
          </button>
        </div>
      </div>
      {!!r.warnings.length && <p className="warning rv-warnings">{r.warnings.join('　')}</p>}
      {expanded && <Evidence r={r} />}
    </article>
  )
}

export function Review({ code }: { code?: string }) {
  const { desk, name, nav, editNote } = useDesk()
  const [clock, tick] = useState(Date.now)
  const [input, type] = useState(''),
    [query, search] = useState(''),
    [filter, choose] = useState('all')
  const [period, change] = useState(0),
    [asOf, cutAt] = useState('')
  const [expanded, expand] = useState(''),
    [page, go] = useState(0)
  const [refs, setRefs] = useState({ cn: 'sh000300', hk: 'hkHSI', us: 'us.INX' })
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [])
  const today = isoDay()
  const notes = desk.notes.filter((n) => !code || n.code === code)
  const due = (n: Note) => !!(!n.done && n.due && n.due <= today)
  const requested = query.toLowerCase().trim()
  const filtered = notes
    .filter(
      (n) =>
        (filter === 'all' ||
          (filter === 'due' && due(n)) ||
          (filter === 'todo' && !n.done) ||
          (filter === 'done' && n.done)) &&
        (!requested ||
          [n.text, n.code, label(n.code), name(n.code)].some((v) => v.toLowerCase().includes(requested))),
    )
    .sort(
      (a, b) =>
        Number(due(b)) - Number(due(a)) ||
        (due(a) && due(b) ? a.due.localeCompare(b.due) : 0) ||
        Date.parse(b.at) - Date.parse(a.at),
    )
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE)),
    current = Math.min(pages - 1, page)
  const items: Item[] = filtered.slice(current * PAGE, (current + 1) * PAGE).map((note) => {
    const kind = market(note.code),
      choice = refs[kind]
    const benchmark = choice === note.code ? markets[kind].indices.find((k) => k !== choice)! : choice
    return {
      note,
      benchmark,
      day: tradingDate(note.code, note.at),
      cut: earlier(previous(tradingDate(note.code, clock)), asOf),
    }
  })
  const codes = Array.from(
    new Set(items.filter((i) => i.day && i.cut > i.day).flatMap((i) => [i.note.code, i.benchmark])),
  )
  const { cache, refresh } = useHistories(codes)
  const rows: ReviewRow[] = items.map((item) => {
    const a = cache.get(item.note.code),
      b = cache.get(item.benchmark)
    return { ...item, ...measure(item, period, a, b), stock: a?.history, reference: b?.history }
  })
  const pending = rows.some((r) => r.pending)
  const available = rows.filter((r) => number(r.spread)).length
  const kinds = Array.from(new Set(notes.map((n) => market(n.code))))
  function reset() {
    go(0)
    expand('')
  }
  return (
    <section className="panel rv">
      <div className="panel-head flex-wrap">
        <div className="line flex-wrap">
          <h2>笔记复盘</h2>
          <small>共 {notes.length} 条</small>
          {!!notes.filter(due).length && (
            <button
              className="rv-due-count"
              onClick={() => {
                choose('due')
                type('')
                search('')
                reset()
              }}
            >
              到期未复核 {notes.filter(due).length}
            </button>
          )}
        </div>
        <div className="line flex-wrap">
          <button
            className="icon"
            title="刷新本页日线"
            aria-label="刷新本页日线"
            onClick={refresh}
            disabled={!codes.length || pending}
          >
            <RefreshCw size={15} className={pending ? 'spin' : ''} />
          </button>
          <Export
            text="导出本页"
            run={() => workbook(rows, today, period)}
            disabled={!rows.length || pending}
          />
          <button className="btn primary" onClick={() => editNote(code || nav.code)}>
            <NotebookPen size={15} />
            写笔记
          </button>
        </div>
      </div>
      {notes.length ? (
        <>
          <div className="rv-options">
            <form
              className="line gap4"
              onSubmit={(e) => {
                e.preventDefault()
                search(input.trim())
                reset()
              }}
            >
              <input
                className="field grow"
                type="search"
                aria-label="搜索复盘笔记"
                placeholder="证券、代码或笔记内容"
                value={input}
                onChange={(e) => type(e.target.value)}
              />
              <button className="btn" aria-label="搜索笔记" type="submit">
                <Search size={15} />
              </button>
            </form>
            <select
              className="field"
              aria-label="复核进度"
              value={filter}
              onChange={(e) => {
                choose(e.target.value)
                reset()
              }}
            >
              <option value="all">全部笔记</option>
              <option value="due">已到期</option>
              <option value="todo">待复核</option>
              <option value="done">已复核</option>
            </select>
            <select
              className="field"
              aria-label="观察窗口"
              value={period}
              onChange={(e) => change(+e.target.value)}
            >
              {[0, 5, 20, 60].map((n) => (
                <option value={n} key={n}>
                  {horizonText(n)}
                </option>
              ))}
            </select>
            <label className="line gap4">
              截至
              <input
                aria-label="复盘截止日"
                className="field"
                type="date"
                value={asOf}
                max={today}
                onChange={(e) => cutAt(e.target.value)}
              />
            </label>
            {(query || asOf || filter !== 'all' || period !== 0) && (
              <button
                className="link"
                onClick={() => {
                  type('')
                  search('')
                  choose('all')
                  cutAt('')
                  change(0)
                  reset()
                }}
              >
                清除筛选
              </button>
            )}
          </div>
          <details className="rv-method">
            <summary>
              从笔记次日起，按首个共同收盘价计算。最多取交易所当地昨天。<span>基准与口径</span>
            </summary>
            <div className="line flex-wrap">
              {kinds.map((k) => (
                <label className="line gap4" key={k}>
                  {markets[k].name}基准
                  <select
                    className="field"
                    value={refs[k]}
                    onChange={(e) => setRefs({ ...refs, [k]: e.target.value })}
                  >
                    {markets[k].indices.map((c) => (
                      <option key={c} value={c}>
                        {indices[c]}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <p>
              证券与基准取共同收盘日，跳过休市、停牌和缺失日期。若笔记标的正是基准指数，改用同市场另一指数。行情取数当天的价格也不纳入，避免盘中数据混入。固定窗口从起点收盘后计数。
            </p>
            <p>
              按本币价格比较，差值为证券涨跌减基准涨跌，不另计汇率、股息和费用。前复权历史可能随公司行为修订。复核到期以北京时间为准。笔记可修改，保留初次创建日期。
            </p>
          </details>
          <Observations
            rows={rows}
            select={(id) => {
              expand(id)
              requestAnimationFrame(() =>
                document.getElementById('review-' + id)?.scrollIntoView({ block: 'start' }),
              )
            }}
          />
          {rows.length ? (
            <>
              <div className="rv-grid rv-head" aria-hidden="true">
                <span>证券与原笔记</span>
                <span>复核进度</span>
                <span>实际区间</span>
                <span>证券涨跌</span>
                <span>基准涨跌</span>
                <span>差值</span>
                <span>操作</span>
              </div>
              {rows.map((r) => (
                <RecordRow
                  key={r.note.id}
                  r={r}
                  today={today}
                  expanded={expanded === r.note.id}
                  expand={() => expand(expanded === r.note.id ? '' : r.note.id)}
                />
              ))}
              <div className="info-line flex-wrap">
                <span aria-live="polite">
                  {query && '搜索 “' + query + '”　'}本页可比较 {available} / {rows.length} 条　
                  {pending ? '正在读取日线…' : '涨跌只描述价格变化，笔记未区分看多或看空。'}
                </span>
                <div className="line gap4">
                  <button
                    className="icon"
                    aria-label="上一页复盘"
                    disabled={!current}
                    onClick={() => {
                      go(current - 1)
                      expand('')
                    }}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  {current + 1} / {pages}
                  <button
                    className="icon"
                    aria-label="下一页复盘"
                    disabled={current >= pages - 1}
                    onClick={() => {
                      go(current + 1)
                      expand('')
                    }}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="empty">未找到符合筛选的笔记。</div>
          )}
        </>
      ) : (
        <div className="empty">
          还没有笔记。先写下一个可核对的判断和复核日，后续交易日收盘后可以在这里比较走势。
        </div>
      )}
    </section>
  )
}
