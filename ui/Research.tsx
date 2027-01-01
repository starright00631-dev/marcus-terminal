import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileSearch,
  NotebookPen,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { exportBook, message, useData, type Quote, type Resource, type Sheet } from './api'
import './research.css'

type View = 'filings' | 'reports'
type Clip = (text: string) => void
type Story = { id: string; date: string; title: string; url: string }
type Filing = Story & { kind: string; path: string | null }
type Source = { source: string; url: string; total: number }
export type Filings = Source & { rows: Filing[]; page: number; more: boolean }
type TextDocument = { engine: string; pages: string[]; limited: boolean; sha256: string }
type Report = Story & { broker: string; org: string; rating: string; eps: Record<string, number> }
type Estimate = {
  id: string
  eps: number
  prev: number | null
  prevId: string | null
  prevConflict: boolean
  delta: number | null
  revision: number | null
}
type Sample = {
  start: string
  end: string
  count: number
  median: number | null
  low: number | null
  high: number | null
  gap: number | null
  up: number
  down: number
  conflicts: string[]
  rows: Estimate[]
}
type Year = {
  year: number
  released: string | null
  updated: string | null
  actual: number | null
  windows: Record<string, Sample>
}
export type Reports = Source & {
  fromDate: string
  asOf: string
  note: string
  rows: Report[]
  baseYear: number | null
  years: Year[]
}
type Props = { code: string; quote?: Quote; initial?: View; onClip?: Clip }
type Workspace = { code: string; onClip?: Clip }
type News = Source & { rows: (Filing | Report)[] }

const external = { target: '_blank', rel: 'noopener noreferrer' }
const path = (view: View, code: string) => '/api/' + view + '?code=' + encodeURIComponent(code)
const fx = (n?: number | null, d = 3) =>
  n == null ? '—' : n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: d })
const pct = (n?: number | null) => (n == null ? '—' : (n > 0 ? '+' : '') + fx(n, 2) + '%')
const tone = (n?: number | null) => (n == null || !n ? '' : n > 0 ? 'up' : 'down')

function Tabs({ view, choose }: { view: View; choose: (v: View) => void }) {
  return (
    <div className="rd-tabs" role="group" aria-label="资料类型">
      <button type="button" aria-pressed={view === 'filings'} onClick={() => choose('filings')}>
        公司公告
      </button>
      <button type="button" aria-pressed={view === 'reports'} onClick={() => choose('reports')}>
        券商研报
      </button>
    </div>
  )
}

function Status<T>({ resource: r, label = '正在加载资料…' }: { resource: Resource<T>; label?: string }) {
  if (r.loading && !r.data)
    return (
      <p role="status" className="rd-status">
        {label}
      </p>
    )
  if (!r.error && !r.meta?.stale) return null
  return (
    <div className="rd-status rd-warn" role="status">
      <span>
        {r.error || r.meta?.warning || '更新失败'}
        {r.data ? '，显示上次保存的结果。' : ''}
      </span>
      <button className="btn small" onClick={r.refresh} disabled={r.loading}>
        重试
      </button>
    </div>
  )
}

function Actions<T extends Source>({
  resource: r,
  file,
  sheets,
}: {
  resource: Resource<T>
  file: string
  sheets: () => Sheet[]
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  async function save() {
    setBusy(true)
    setErr('')
    try {
      await exportBook(file, sheets())
    } catch (ex) {
      setErr(message(ex))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rd-actions">
      {err && (
        <span role="alert" className="rd-warn">
          {err}
        </span>
      )}
      {r.data && (
        <a href={r.data.url} {...external}>
          {r.data.source}
          <ArrowUpRight size={14} />
        </a>
      )}
      {r.meta && (
        <time className="rd-stamp" title={r.meta.fetched}>
          {r.meta.cached ? '缓存' : '获取'} {r.meta.fetched.slice(5, 16).replace('T', ' ')}
        </time>
      )}
      <button
        type="button"
        className="btn small"
        onClick={r.refresh}
        disabled={r.loading}
        aria-label="刷新资料"
        title="刷新资料"
      >
        <RefreshCw size={14} />
      </button>
      <button type="button" className="btn small" onClick={save} disabled={busy || !r.data}>
        <Download size={14} />
        {busy ? '正在导出' : file.includes('公告') ? '导出本页' : '导出研究'}
      </button>
    </div>
  )
}

export function Headlines({ code, onMore }: { code: string; onMore: (view: View) => void }) {
  const [view, setView] = useState<View>('filings')
  const r = useData<News>(path(view, code))
  return (
    <div className="rd-headlines">
      <div className="panel-head">
        <Tabs view={view} choose={setView} />
        <button type="button" className="rd-link" onClick={() => onMore(view)}>
          查看全部
          <ChevronRight size={15} />
        </button>
      </div>
      <Status resource={r} />
      {r.data?.rows.length === 0 && (
        <p className="rd-status">该来源暂无{view === 'filings' ? '公告' : '近两年研报'}。</p>
      )}
      {r.data?.rows.slice(0, 5).map((row) => (
        <a className="rd-headline" key={row.id} href={row.url} title={row.title} {...external}>
          <time dateTime={row.date}>{row.date}</time>
          <span className="rd-type">{'kind' in row ? row.kind : row.broker}</span>
          <span>{row.title}</span>
          <ArrowUpRight size={14} />
        </a>
      ))}
    </div>
  )
}

export function Research(props: Props) {
  return <ResearchTabs {...props} key={props.code + ':' + (props.initial ?? 'filings')} />
}

function ResearchTabs({ code, initial = 'filings', onClip }: Props) {
  const [view, setView] = useState<View>(initial)
  const [tabState, setTabState] = useState({
    filings: initial === 'filings',
    reports: initial === 'reports',
    query: '',
    revision: 0,
  })
  function activate(tab: View, annualYear?: number) {
    setTabState((prev) => ({
      ...prev,
      [tab]: true,
      ...(annualYear ? { query: annualYear + '年年度报告', revision: prev.revision + 1 } : {}),
    }))
    setView(tab)
  }
  return (
    <section className="panel rd">
      <div className="panel-head">
        <Tabs view={view} choose={activate} />
      </div>
      {tabState.filings && (
        <div hidden={view !== 'filings'}>
          <FilingDesk code={code} onClip={onClip} initialQuery={tabState.query} key={tabState.revision} />
        </div>
      )}
      {tabState.reports && (
        <div hidden={view !== 'reports'}>
          <BrokerDesk code={code} onClip={onClip} annual={(year) => activate('filings', year)} />
        </div>
      )}
    </section>
  )
}

function FilingDesk({ code, onClip, initialQuery }: Workspace & { initialQuery: string }) {
  const [page, setPage] = useState(1)
  const [input, setInput] = useState(initialQuery)
  const [query, setQuery] = useState(initialQuery)
  const [selected, choose] = useState<Filing>()
  const r = useData<Filings>(
    path('filings', code) +
      (page > 1 ? '&page=' + page : '') +
      (query ? '&q=' + encodeURIComponent(query) : ''),
  )
  const data = r.data
  const list = useRef<HTMLDivElement>(null)
  function search(q: string, next = 1) {
    q = q.trim()
    setInput(q)
    setQuery(q)
    setPage(next)
    choose(undefined)
    list.current?.scrollTo(0, 0)
  }
  function exportRows(): Sheet[] {
    return [
      {
        name: '公告',
        rows: [
          [
            '代码',
            '公告日',
            '标题分类',
            '公告标题',
            '公告链接',
            '来源',
            '标题搜索',
            '页码',
            '获取时间',
            '使用过期缓存',
          ],
          ...(data?.rows ?? []).map((x) => [
            code,
            x.date,
            x.kind,
            x.title,
            x.url,
            data!.source,
            query,
            page,
            r.meta?.fetched || '',
            r.meta?.stale ? '是' : '否',
          ]),
        ],
      },
    ]
  }
  return (
    <>
      <div className="rd-tools">
        <form
          className="rd-search"
          onSubmit={(e) => {
            e.preventDefault()
            search(input)
          }}
        >
          <Search size={16} />
          <input
            value={input}
            type="search"
            maxLength={60}
            placeholder="搜索公告标题"
            aria-label="搜索公告标题"
            onChange={(e) => setInput(e.target.value)}
          />
          <button>搜索</button>
        </form>
        <Actions resource={r} file={code + '-公告-' + page} sheets={exportRows} />
      </div>
      <div className="rd-picks" role="group" aria-label="常用公告搜索">
        {['', '年度报告', '季度报告', '分红', '回购', '业绩预告', '投资者关系'].map((k) => (
          <button key={k} onClick={() => search(k)} aria-pressed={query === k}>
            {k || '全部'}
          </button>
        ))}
      </div>
      <Status resource={r} />
      {data?.source === '东方财富' && (
        <p className="rd-status rd-warn">巨潮暂不可用，已切换为东方财富的公告索引。请点标题查看原文。</p>
      )}
      {data && (
        <div className={'rd-files' + (selected ? ' rd-open' : '')}>
          <div className="rd-index">
            <div className="rd-pager">
              <span>
                {query ? '“' + query + '” 相关' : '共'} {data.total.toLocaleString('zh-CN')} 条
              </span>
              <button
                className="btn small"
                onClick={() => search(query, page - 1)}
                disabled={page === 1}
                aria-label="上一页公告"
              >
                <ChevronLeft size={15} />
              </button>
              <span>第 {page} 页</span>
              <button
                className="btn small"
                onClick={() => search(query, page + 1)}
                disabled={!data.more || page >= 500}
                aria-label="下一页公告"
              >
                <ChevronRight size={15} />
              </button>
            </div>
            <div ref={list} className="rd-list">
              {!data.rows.length && (
                <p className="rd-status">没有匹配公告。试试缩短关键词，或查看全部公告。</p>
              )}
              {data.rows.map((row) => (
                <div key={row.id} className={'rd-file' + (row.id === selected?.id ? ' rd-selected' : '')}>
                  <time dateTime={row.date}>{row.date}</time>
                  <span className="rd-type">{row.kind}</span>
                  <a href={row.url} {...external} className="rd-title" title={row.title + ' · 打开原文'}>
                    {row.title}
                    <ExternalLink size={13} />
                  </a>
                  {row.path ? (
                    <button
                      className="rd-link"
                      aria-pressed={row.id === selected?.id}
                      onClick={() => choose(row)}
                    >
                      <FileSearch size={15} />
                      查正文
                    </button>
                  ) : (
                    <a className="rd-link" href={row.url} {...external}>
                      原文
                    </a>
                  )}
                </div>
              ))}
            </div>
          </div>
          {selected && (
            <Reader file={selected} close={() => choose(undefined)} onClip={onClip} key={selected.id} />
          )}
        </div>
      )}
    </>
  )
}

// Map the whitespace-free search back to original physical page offsets.
const maxHits = 5000
type Hit = { page: number; begin: number; end: number }
function matches(pages: string[], term: string) {
  const hits: Hit[] = []
  const needle = term.replace(/\s/g, '').toLowerCase()
  if (!needle) return hits
  pages.forEach((page, index) => {
    if (hits.length >= maxHits) return
    const compact = page.replace(/\s/g, '').toLowerCase()
    let pos = compact.indexOf(needle)
    if (pos < 0) return
    const offsets: number[] = []
    for (let i = 0; i < page.length; i++) {
      if (!/\s/.test(page[i])) for (let n = page[i].toLowerCase().length; n > 0; n--) offsets.push(i)
    }
    while (pos >= 0 && hits.length < maxHits) {
      hits.push({ page: index, begin: offsets[pos], end: offsets[pos + needle.length - 1] + 1 })
      pos = compact.indexOf(needle, pos + needle.length)
    }
  })
  return hits
}

function Reader({ file, close, onClip }: { file: Filing; close: () => void; onClip?: Clip }) {
  const result = useData<TextDocument>('/api/pdf?path=' + encodeURIComponent(file.path!))
  const [term, setTerm] = useState('')
  const [cursor, jump] = useState({ page: 0, hit: 0 })
  const data = result.data
  const pages = data?.pages
  const hits = useMemo(() => matches(pages ?? [], term), [pages, term])
  const page = Math.min(
    cursor.page < 0 ? (hits[0]?.page ?? 0) : cursor.page,
    Math.max(0, (pages?.length ?? 1) - 1),
  )
  const hit = hits[cursor.hit]?.page === page ? hits[cursor.hit] : undefined
  const content = pages?.[page] || ''
  const text = useRef<HTMLPreElement>(null)
  const link = file.url + '#page=' + (page + 1)
  function find(value: string) {
    setTerm(value)
    jump({ page: value.trim() ? -1 : page, hit: 0 })
  }
  function move(by: number) {
    if (!hits.length) return
    let i = (cursor.hit + by + hits.length) % hits.length
    if (cursor.hit < 0) {
      const next = hits.findIndex((h) => h.page > page)
      i = by > 0 ? (next < 0 ? 0 : next) : next < 1 ? hits.length - 1 : next - 1
    }
    jump({ page: hits[i].page, hit: i })
  }
  useEffect(() => {
    const box = text.current
    if (!box) return
    const mark = box.querySelector('mark')
    box.scrollTop = mark ? Math.max(0, mark.offsetTop - box.clientHeight / 3) : 0
    box.scrollLeft = mark ? Math.max(0, mark.offsetLeft - 80) : 0
  }, [page, hit, content])
  function clip() {
    const s = window.getSelection()
    const sel =
      s && text.current?.contains(s.anchorNode) && text.current?.contains(s.focusNode)
        ? s.toString().trim()
        : ''
    const quote =
      sel || (hit ? content.slice(Math.max(0, hit.begin - 90), hit.end + 100) : content.slice(0, 200))
    onClip?.(
      file.date +
        ' 《' +
        file.title +
        '》第 ' +
        (page + 1) +
        ' 页\n' +
        quote.slice(0, 900).trim() +
        (quote.length > 900 ? '…' : '') +
        '\n' +
        link,
    )
  }
  return (
    <div className="rd-reader">
      <div className="rd-doc-title">
        <strong>{file.title}</strong>
        <button className="rd-link" onClick={close} aria-label="关闭正文">
          <X size={18} />
        </button>
      </div>
      <div className="rd-doc-meta">
        <time>{file.date}</time>
        <a className="rd-link" href={link} {...external}>
          PDF 原文
          <ExternalLink size={14} />
        </a>
        {onClip && content && (
          <button
            className="rd-link"
            onClick={clip}
            onMouseDown={(e) => e.preventDefault()}
            title="摘录选中文字、命中段落或页首"
          >
            <NotebookPen size={14} />
            摘到笔记
          </button>
        )}
      </div>
      <Status resource={result} label="正在提取 PDF 文字，大文件可能需要十几秒…" />
      {data && (
        <>
          <form
            className="rd-locate"
            onSubmit={(e) => {
              e.preventDefault()
              move(1)
            }}
          >
            <Search size={15} />
            <input
              type="search"
              placeholder="在正文里查找"
              aria-label="在正文里查找"
              value={term}
              maxLength={80}
              onChange={(e) => find(e.target.value)}
            />
            {term.trim() && (
              <span role="status">
                {hits.length
                  ? (hit ? cursor.hit + 1 + ' / ' : '') + hits.length + (hits.length === maxHits ? '+' : '')
                  : '无匹配'}
              </span>
            )}
            <button type="button" onClick={() => move(-1)} disabled={!hits.length} aria-label="上一处">
              <ChevronLeft size={15} />
            </button>
            <button type="submit" disabled={!hits.length} aria-label="下一处">
              <ChevronRight size={15} />
            </button>
          </form>
          <div className="rd-picks" role="group" aria-label="正文关键词">
            {['营业收入', '归属于', '每股收益', '现金流量', '合同负债', '存货'].map((k) => (
              <button key={k} onClick={() => find(k)} aria-pressed={term === k}>
                {k}
              </button>
            ))}
          </div>
          <pre ref={text} tabIndex={0}>
            {hit ? (
              <>
                {content.slice(0, hit.begin)}
                <mark>{content.slice(hit.begin, hit.end)}</mark>
                {content.slice(hit.end)}
              </>
            ) : (
              content || '本页无可提取文字，请查看 PDF 原文。'
            )}
          </pre>
          <div className="rd-pager">
            <span title={'SHA-256 ' + data.sha256}>
              {data.limited ? '部分文字已截断' : '物理页码'} · {data.engine}
            </span>
            <select
              value={page}
              aria-label="PDF 页码"
              onChange={(e) => {
                const target = Number(e.target.value)
                jump({ page: target, hit: hits.findIndex((h) => h.page === target) })
              }}
            >
              {data.pages.map((_, i) => (
                <option key={i} value={i}>
                  {i + 1} / {data.pages.length} 页
                </option>
              ))}
            </select>
          </div>
        </>
      )}
    </div>
  )
}
function BrokerDesk({ code, onClip, annual }: Workspace & { annual: (year: number) => void }) {
  const [fromSignals] = useState(() => location.hash.endsWith('/research-reports'))
  const [lookback, setLookback] = useState(fromSignals ? '90' : '180')
  const [period, setPeriod] = useState<number>()
  const [asof, setAsof] = useState('')
  const [raw, showRaw] = useState(false)
  const [direction, setDirection] = useState('all')
  const [sort, setSort] = useState('date')
  const [search, setSearch] = useState('')
  const base = path('reports', code)
  const latest = useData<Reports>(base)
  const past = useData<Reports>(asof ? base + '&asof=' + encodeURIComponent(asof) : null)
  const r = asof ? past : latest
  const data = r.data
  const index = new Map((data?.rows ?? []).map((row) => [row.id, row]))
  const years = data?.years ?? []
  const year =
    years.find((y) => y.year === period) ??
    years.find((y) => fromSignals && !asof && y.year === Number(data?.asOf.slice(0, 4)) && y.windows[lookback]?.count) ??
    years.find((y) => !y.released && y.windows[lookback]?.count) ??
    years.find((y) => y.windows[lookback]?.count) ??
    years.find((y) => y.year === data?.baseYear) ??
    years[0]
  const current = year?.windows[lookback]
  const reading = raw || !year || !current
  const rows = (current?.rows ?? []).filter(
    (e) => direction === 'all' || (direction === 'up' ? (e.delta ?? 0) > 0 : (e.delta ?? 0) < 0),
  )
  if (sort === 'move')
    rows.sort(
      (a, b) =>
        (b.revision === null ? -1 : Math.abs(b.revision)) - (a.revision === null ? -1 : Math.abs(a.revision)),
    )
  if (sort === 'high') rows.sort((a, b) => b.eps - a.eps)
  if (sort === 'low') rows.sort((a, b) => a.eps - b.eps)
  const filtered = (data?.rows ?? []).filter((row) =>
    (row.broker + row.title).toLowerCase().includes(search.trim().toLowerCase()),
  )
  function clip(row: Report, e?: Estimate) {
    const prev = e?.prevId ? index.get(e.prevId) : undefined
    const lines = [row.date + ' ' + row.broker + ' 《' + row.title + '》', row.url]
    if (e && year) {
      lines.push(year.year + ' 年预测 EPS ' + fx(e.eps) + ' 元')
      if (prev)
        lines.push(
          '前次 ' + prev.date + '，EPS ' + fx(e.prev) + ' 元，修订额 ' + fx(e.delta) + ' 元',
          prev.url,
        )
    }
    onClip?.(lines.join('\n'))
  }
  function exportRows(): Sheet[] {
    const summary: Sheet = {
      name: '预测样本',
      rows: [
        [
          '代码',
          '研究日',
          '财年',
          '窗口（天）',
          '起始日',
          '截止日',
          '机构数',
          '最低 EPS',
          'EPS 中位数',
          '最高 EPS',
          '上调',
          '下调',
          '年报日',
          '更新日',
          '基本 EPS',
          '偏差（%）',
          '同日冲突排除',
          '研报来源',
          '年报指标来源',
          '数据获取时间',
          '使用过期缓存',
          '样本说明',
        ],
        ...years.map((y) => {
          const s = y.windows[lookback]
          return [
            code,
            data!.asOf,
            String(y.year),
            +lookback,
            s?.start || null,
            s?.end || null,
            s?.count ?? null,
            s?.low ?? null,
            s?.median ?? null,
            s?.high ?? null,
            s?.up ?? null,
            s?.down ?? null,
            y.released,
            y.updated,
            y.actual,
            s?.gap ?? null,
            s?.conflicts.join('、') || null,
            data!.url,
            'https://emweb.eastmoney.com/PC_HSF10/NewFinanceAnalysis/Index?code=' +
              (code.startsWith('6') ? 'SH' : code.startsWith('92') ? 'BJ' : 'SZ') +
              code +
              '&type=web',
            r.meta?.fetched || '',
            r.meta?.stale ? '是' : '否',
            [
              data!.note,
              s && s.start < data!.fromDate ? '数据仅覆盖 ' + data!.fromDate + ' 起' : '',
              s ? '' : '未核实披露日',
            ]
              .filter(Boolean)
              .join('。'),
          ]
        }),
      ],
    }
    const revisions: Sheet = {
      name: '机构修订',
      rows: [
        [
          '代码',
          '财年',
          '机构',
          '本次日期',
          '本次 EPS',
          '前次日期',
          '前次 EPS',
          '修订额',
          '修订幅度（%）',
          '标题',
          '本次链接',
          '前次链接',
          '备注',
        ],
        ...years.flatMap((y) =>
          (y.windows[lookback]?.rows ?? []).map((e) => {
            const row = index.get(e.id)!,
              prev = e.prevId ? index.get(e.prevId) : undefined
            return [
              code,
              String(y.year),
              row.broker,
              row.date,
              e.eps,
              prev?.date || null,
              e.prev,
              e.delta,
              e.revision,
              row.title,
              row.url,
              prev?.url || null,
              e.prevConflict ? '前次同日冲突' : null,
            ]
          }),
        ),
      ],
    }
    const all: Sheet = {
      name: '研报索引',
      rows: [
        [
          '代码',
          '发布日期',
          '机构',
          '评级',
          '标题',
          ...years.map((y) => y.year + ' EPS（元）'),
          '链接',
          '来源',
          '获取时间',
          '使用过期缓存',
        ],
        ...(data?.rows ?? []).map((row) => [
          code,
          row.date,
          row.broker,
          row.rating,
          row.title,
          ...years.map((y) => row.eps[y.year] ?? null),
          row.url,
          data!.source,
          r.meta?.fetched || '',
          r.meta?.stale ? '是' : '否',
        ]),
      ],
    }
    return years.length ? [summary, revisions, all] : [all]
  }
  return (
    <>
      <div className="rd-tools">
        <div className="rd-control">
          <label>
            研究日
            <input
              aria-label="研报研究日"
              type="date"
              value={asof || latest.data?.asOf || ''}
              min={latest.data?.fromDate}
              max={latest.data?.asOf}
              onChange={(e) => {
                const date = e.target.value
                if (date && !e.target.validity.valid) return
                setAsof(date === latest.data?.asOf ? '' : date)
                setDirection('all')
              }}
            />
          </label>
          {asof && (
            <button className="rd-link" onClick={() => setAsof('')}>
              回到最新
            </button>
          )}
          <label>
            样本
            <select
              value={lookback}
              aria-label="预测样本窗口"
              onChange={(e) => {
                setLookback(e.target.value)
                setDirection('all')
              }}
            >
              {['90', '180', '365'].map((k) => (
                <option key={k} value={k}>
                  {k} 天
                </option>
              ))}
            </select>
          </label>
        </div>
        <Actions resource={r} file={code + '-研报-' + (data?.asOf || '')} sheets={exportRows} />
      </div>
      <Status resource={r} label="正在核对机构、财年和报告日…" />
      {data && (
        <>
          {data.note && <p className="rd-status rd-warn">{data.note}</p>}
          {!data.rows.length ? (
            <p className="rd-status">
              在 {data.fromDate} 至 {data.asOf} 的样本中没有这只股票的研报。
            </p>
          ) : (
            <>
              {years.length > 0 && (
                <div className="table-scroll">
                  <table className="rd-table rd-summary">
                    <thead>
                      <tr>
                        <th>预测财年</th>
                        <th>机构数</th>
                        <th>EPS 中位数</th>
                        <th>预测区间（元）</th>
                        <th>上调 / 下调</th>
                        <th>年报日</th>
                        <th>基本 EPS</th>
                        <th>实际偏差</th>
                      </tr>
                    </thead>
                    <tbody>
                      {years.map((y) => {
                        const s = y.windows[lookback]
                        return (
                          <tr key={y.year} className={y.year === year?.year && !raw ? 'rd-selected' : ''}>
                            <td>
                              <button
                                className="rd-link"
                                disabled={!s}
                                onClick={() => {
                                  setPeriod(y.year)
                                  showRaw(false)
                                  setDirection('all')
                                }}
                              >
                                {y.year} 年<ChevronRight size={13} />
                              </button>
                            </td>
                            <td>{s?.count ?? '—'}</td>
                            <td>
                              <strong>{fx(s?.median)}</strong>
                            </td>
                            <td>{s?.count ? fx(s.low) + ' – ' + fx(s.high) : '—'}</td>
                            <td>
                              {s?.count ? (
                                <>
                                  <span className="up">{s.up}</span> / <span className="down">{s.down}</span>
                                </>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>
                              {y.released ? (
                                <button
                                  type="button"
                                  className="rd-link"
                                  onClick={() => annual(y.year)}
                                  title={'查阅 ' + y.year + ' 年年报'}
                                >
                                  {y.released}
                                  <FileSearch size={13} />
                                </button>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td title={y.updated ? '来源更新于 ' + y.updated : '未披露或当日无可用版本'}>
                              {fx(y.actual)}
                            </td>
                            <td className={tone(s?.gap)}>{pct(s?.gap)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="rd-section">
                <div className="rd-tabs">
                  {current && (
                    <button aria-pressed={!reading} onClick={() => showRaw(false)}>
                      {year.year} 年预测修订
                    </button>
                  )}
                  <button aria-pressed={reading} onClick={() => showRaw(true)}>
                    研报目录 ({data.rows.length})
                  </button>
                </div>
                {reading ? (
                  <label className="rd-filter">
                    <Search size={15} />
                    <input
                      aria-label="查找研报"
                      type="search"
                      maxLength={100}
                      placeholder="机构或标题"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </label>
                ) : (
                  <div className="rd-control">
                    <select
                      aria-label="筛选修订方向"
                      value={direction}
                      onChange={(e) => setDirection(e.target.value)}
                    >
                      <option value="all">全部机构</option>
                      <option value="up">上调 EPS</option>
                      <option value="down">下调 EPS</option>
                    </select>
                    <select aria-label="机构预测排序" value={sort} onChange={(e) => setSort(e.target.value)}>
                      <option value="date">最新发布</option>
                      <option value="move">修订幅度最大</option>
                      <option value="high">EPS 从高到低</option>
                      <option value="low">EPS 从低到高</option>
                    </select>
                  </div>
                )}
              </div>
              {reading ? (
                <div className="table-scroll rd-reports">
                  <table className="rd-table">
                    <thead>
                      <tr>
                        <th>发布日期</th>
                        <th>机构</th>
                        <th>评级</th>
                        {years.map((y) => (
                          <th key={y.year}>{y.year} EPS</th>
                        ))}
                        <th className="rd-left">报告标题</th>
                        {onClip && <th>笔记</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((row) => (
                        <tr key={row.id}>
                          <td>{row.date}</td>
                          <td>{row.broker || '—'}</td>
                          <td>{row.rating || '—'}</td>
                          {years.map((y) => (
                            <td key={y.year}>{fx(row.eps[y.year])}</td>
                          ))}
                          <td className="rd-left">
                            <a href={row.url} {...external}>
                              {row.title}
                              <ArrowUpRight size={13} />
                            </a>
                          </td>
                          {onClip && (
                            <td>
                              <button
                                className="rd-link"
                                title="摘到笔记"
                                aria-label={'摘录' + row.title}
                                onClick={() => clip(row)}
                              >
                                <NotebookPen size={15} />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!filtered.length && <p className="rd-status">没有符合条件的机构或标题。</p>}
                </div>
              ) : (
                <>
                  <p className="rd-note">
                    {current.start < data.fromDate
                      ? '可用资料仅覆盖 ' + data.fromDate + ' 至 ' + current.end
                      : '样本期 ' + current.start + ' 至 ' + current.end}
                    。每家取最新一次有效预测。点年报日查原文，点前值查上次预测。EPS 单位为元/股。
                  </p>
                  {current.conflicts.length > 0 && (
                    <p className="rd-status rd-warn">{current.conflicts.join('、')}同日数值冲突，已排除。</p>
                  )}
                  <div className="table-scroll rd-reports">
                    <table className="rd-table">
                      <thead>
                        <tr>
                          <th>机构</th>
                          <th>本次日期</th>
                          <th>预测 EPS</th>
                          <th>前次 EPS</th>
                          <th>修订幅度</th>
                          <th>评级</th>
                          <th className="rd-left">最新预测出处</th>
                          {onClip && <th>笔记</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((e) => {
                          const row = index.get(e.id)!,
                            prev = e.prevId ? index.get(e.prevId) : undefined
                          return (
                            <tr key={e.id}>
                              <td>{row.broker}</td>
                              <td>{row.date}</td>
                              <td>
                                <strong>{fx(e.eps)}</strong>
                              </td>
                              <td>
                                {prev ? (
                                  <a
                                    className="rd-link"
                                    href={prev.url}
                                    {...external}
                                    title={prev.date + ' ' + prev.title}
                                  >
                                    {fx(e.prev)}
                                    <ArrowUpRight size={13} />
                                  </a>
                                ) : e.prevConflict ? (
                                  '同日冲突'
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td className={tone(e.revision)}>{pct(e.revision)}</td>
                              <td>{row.rating || '—'}</td>
                              <td className="rd-left">
                                <a href={row.url} {...external}>
                                  {row.title}
                                  <ArrowUpRight size={13} />
                                </a>
                              </td>
                              {onClip && (
                                <td>
                                  <button
                                    className="rd-link"
                                    title="摘到笔记"
                                    aria-label={'摘录' + row.title}
                                    onClick={() => clip(row, e)}
                                  >
                                    <NotebookPen size={15} />
                                  </button>
                                </td>
                              )}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    {!rows.length && (
                      <p className="rd-status">这个窗口内没有符合条件的预测。可调整窗口或查看研报目录。</p>
                    )}
                  </div>
                </>
              )}
              <details className="rd-explain">
                <summary>样本与计算口径</summary>
                <p>
                  来源为东方财富，研报起始日 {data.fromDate}。
                  {data.baseYear && '接口基准年为 ' + data.baseYear + ' 年。'}
                  按当前可查资料回看，补录或更正可能影响结果。样本不能代表全部市场预期。
                </p>
                <p>
                  已披露年报的年份，窗口截至披露日前一天。其余年份截至研究日。每家按财年取窗口内最后一次有效预测，前次有数值的报告可以早于窗口起点。同日有冲突时不计该次。前值为正才计算修订幅度。
                </p>
                <p>
                  实际偏差为年报基本每股收益除以正的预测中位数再减一。年报数据来自东方财富财务指标。若记录更新日晚于研究日，则不显示实际值。机构的股本假设可能不同，需核对原文。
                </p>
              </details>
            </>
          )}
        </>
      )}
    </>
  )
}
