import { useState } from 'react'
import { BookmarkPlus, Download, ExternalLink, RefreshCw, Search } from 'lucide-react'
import type { Quote, Sheet } from './api'
import { exportBook, message, useData } from './api'
import './global.css'

type Row = {
  period: string
  start: string
  end: string
  currency: string
  standard: string | null
  values: Record<string, number | undefined>
  labels: Record<string, string | undefined>
  derived: [string, string] | null
}
type Filing = { day: string; type: string; title: string; url: string; important: boolean }
export type Overview = {
  code: string
  profile: { name?: string; english?: string; industry?: string; isin?: string; url: string }
  source: string
  filingSource: string
  filingLink: string
  warnings: string[]
  rows: Row[]
  filings: Filing[]
  reports: Record<string, string>
}
type Props = { code: string; quote?: Quote; onClip?: (text: string) => void }
const groups = { main: '关键指标', income: '利润表', balance: '资产负债表', cashflow: '现金流量表' }
type Group = keyof typeof groups
const names: Record<string, string> = {
  revenue: '收入',
  revenueYoY: '收入同比',
  gross: '毛利',
  grossMargin: '毛利率',
  interest: '净利息收入',
  research: '研发费用',
  operating: '经营利润',
  pretax: '税前利润',
  profit: '归母净利润',
  profitYoY: '归母同比',
  netMargin: '归母净利率',
  eps: '摊薄每股收益',
  assets: '总资产',
  liabilities: '总负债',
  equity: '归母权益',
  leverage: '资产负债率',
  inventory: '存货',
  cash: '现金及等价物',
  receivables: '应收账款',
  cfo: '经营现金净额',
  cfoYoY: '经营现金流同比',
  cfi: '投资现金净额',
  cff: '筹资现金净额',
  fixed: '购建固定资产',
  cashAfterFixed: '经营现金扣购建',
  buyback: '回购股份',
  dividend: '股息支付',
}
const fields: Record<Group, string[]> = {
  main: [
    'revenue',
    'revenueYoY',
    'profit',
    'profitYoY',
    'eps',
    'grossMargin',
    'netMargin',
    'cfo',
    'cfoYoY',
    'leverage',
  ],
  income: [
    'revenue',
    'revenueYoY',
    'interest',
    'gross',
    'grossMargin',
    'research',
    'operating',
    'pretax',
    'profit',
    'profitYoY',
    'netMargin',
    'eps',
  ],
  balance: ['assets', 'cash', 'receivables', 'inventory', 'liabilities', 'equity', 'leverage'],
  cashflow: ['cfo', 'cfoYoY', 'fixed', 'cashAfterFixed', 'cfi', 'cff', 'buyback', 'dividend'],
}
const modes = { ytd: '累计', quarter: '单季', year: '年度' }
type Mode = keyof typeof modes
const pct = (k: string) => k.endsWith('YoY') || k.endsWith('Margin') || k === 'leverage'
const isBalance = (key: string) => fields.balance.includes(key)
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const display = (n: number, places = 2) =>
  n.toLocaleString('en-US', { maximumFractionDigits: places, minimumFractionDigits: places })
const periodTitle = (r: Row) =>
  r.period.replace('/Q6', ' 半年').replace('/Q9', ' 前三季').replace('/FY', ' 年报').replace('/', ' ')
function cell(row: Row, key: string, scale: number) {
  const n = row.values[key]
  if (!valid(n)) return '—'
  if (pct(key)) return (n > 0 && key.endsWith('YoY') ? '+' : '') + display(n) + '%'
  return key === 'eps' ? display(n, 3) : display(n / scale)
}
function detail(row: Row, key: string) {
  const n = row.values[key]
  if (!valid(n)) return ''
  const unit = pct(key) ? '%' : row.currency + (key === 'eps' ? '/股' : '')
  const from = row.derived && !isBalance(key) ? ' · 本季取累计差额 ' + row.derived.join(' − ') : ''
  return (
    periodTitle(row) +
    '（' +
    (isBalance(key) ? '截至 ' : row.start + ' 至 ') +
    row.end +
    '）' +
    names[key] +
    ' ' +
    n.toLocaleString('en-US', { maximumFractionDigits: 6 }) +
    ' ' +
    unit +
    ' · ' +
    row.labels[key] +
    from
  )
}
function book(d: Overview, stamp: string): Sheet[] {
  const keys = Object.keys(names).filter((k) => d.rows.some((r) => valid(r.values[k])))
  const sheets: Sheet[] = []
  if (d.rows.length) {
    sheets.push({
      name: '报告原币',
      rows: [
        [
          '财期',
          '开始日',
          '截止日',
          '报告币种',
          '会计准则',
          '单季差分',
          ...keys.map((k) => names[k] + (pct(k) ? ' (%)' : k === 'eps' ? ' (原币/股)' : ' (原币)')),
        ],
        ...d.rows.map((r) => [
          r.period,
          r.start,
          r.end,
          r.currency,
          r.standard,
          r.derived?.join(' − ') ?? null,
          ...keys.map((k) => r.values[k] ?? null),
        ]),
      ],
    })
    sheets.push({
      name: '科目与公式',
      rows: [
        ['财期', '开始日', '截止日', '币种', '终端指标', '资料科目或计算方式', '数据表'],
        ...d.rows.flatMap((r) =>
          keys
            .filter((k) => valid(r.values[k]))
            .map((k) => [
              r.period,
              isBalance(k) ? null : r.start,
              r.end,
              r.currency,
              names[k],
              r.labels[k] ?? null,
              d.reports[isBalance(k) ? 'balance' : fields.cashflow.includes(k) ? 'cashflow' : 'income'],
            ]),
        ),
      ],
    })
  }
  if (d.filings.length)
    sheets.push({
      name: '披露文件',
      rows: [
        ['披露日期', '类别', '标题', '原文', '资料来源'],
        ...d.filings.map((f) => [f.day, f.type, f.title, f.url, d.filingSource]),
      ],
    })
  sheets.push({
    name: '说明',
    rows: [
      ['项目', '值'],
      ['证券', d.code],
      ['名称', d.profile.name || d.profile.english || null],
      ['ISIN', d.profile.isin || null],
      ['数据取得时间', stamp],
      ['财务来源', d.source],
      ['核对链接', d.profile.url],
      ['披露检索', d.filingLink],
      ['财期', 'Q1 至 Q4 表示单季，Q6 表示半年累计，Q9 表示前三季累计，FY 表示全年。资产负债表取期末余额。'],
      ['同比', '正基数且两期同币、同科目、同准则才比较。百分数以 5 代表 5%。'],
      ['现金流', '购建、回购及股息按原表符号。经营现金扣购建仅扣除有明确披露的固定资产支出。'],
      ['每股', '报表每股收益和交易凭证的币种或每股单位可能不同。未折换汇率或存托凭证比例。'],
      ['版本', '表内为供应商当前口径，可能含追溯修订。空格代表缺数。'],
      ...d.warnings.map((m) => ['数据提示', m]),
    ],
  })
  return sheets
}

function Statements({ d, quote, onClip }: { d: Overview; quote?: Quote; onClip?: Props['onClip'] }) {
  const [group, setGroup] = useState<Group>('main')
  const [mode, setMode] = useState<Mode>('ytd')
  const [scale, setScale] = useState(1e8)
  const [pick, setPick] = useState<{ id: string; key: string }>()
  const rows = d.rows.filter((r) =>
    (mode === 'year' ? /\/FY$/ : mode === 'quarter' ? /\/Q[1-4]$/ : /\/(FY|Q[169])$/).test(r.period),
  )
  const metrics = fields[group].filter((k) => rows.some((r) => valid(r.values[k])))
  const identity = (r: Row) => [r.period, r.start, r.end, r.currency].join(':')
  const selected = rows.find((r) => identity(r) === pick?.id)
  const excerpt = selected && pick && metrics.includes(pick.key) ? detail(selected, pick.key) : ''
  const reportCurrency = rows[0]?.currency
  const mismatch = reportCurrency && quote?.currency && reportCurrency !== quote.currency
  return (
    <>
      <div className="gl-controls">
        <div className="gl-group" role="group" aria-label="报表">
          {(Object.keys(groups) as Group[]).map((key) => (
            <button
              key={key}
              aria-pressed={key === group}
              onClick={() => {
                setPick(undefined)
                setGroup(key)
              }}
            >
              {groups[key]}
            </button>
          ))}
        </div>
        <div className="gl-options">
          <div className="gl-group" role="group" aria-label="财期">
            {(Object.keys(modes) as Mode[]).map((key) => (
              <button
                key={key}
                aria-pressed={mode === key}
                onClick={() => {
                  setPick(undefined)
                  setMode(key)
                }}
              >
                {modes[key]}
              </button>
            ))}
          </div>
          <select aria-label="报表金额单位" value={scale} onChange={(e) => setScale(Number(e.target.value))}>
            <option value={1e8}>亿原币</option>
            <option value={1e6}>百万原币</option>
            <option value={1}>原币</option>
          </select>
        </div>
      </div>
      {mismatch && (
        <div className="gl-currency">
          股价用 {quote.currency}，本期财报用 {reportCurrency}，未换汇。
        </div>
      )}
      {metrics.length && rows.length ? (
        <div className="table-scroll gl-scroll" key={mode}>
          <table>
            <thead>
              <tr>
                <th scope="col">
                  指标<small>截止日与币种</small>
                </th>
                {rows.map((r) => (
                  <th scope="col" key={identity(r)}>
                    {periodTitle(r)}
                    {r.derived ? ' *' : ''}
                    <small>
                      {r.end} · {r.currency}
                    </small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {metrics.map((k) => (
                <tr key={k}>
                  <th scope="row">{names[k]}</th>
                  {rows.map((r) => {
                    const n = r.values[k]
                    const color = k.endsWith('YoY') && valid(n) ? (n > 0 ? 'up' : n < 0 ? 'down' : '') : ''
                    return (
                      <td key={identity(r)}>
                        {valid(n) ? (
                          <button
                            className={color}
                            title={detail(r, k)}
                            aria-label={detail(r, k)}
                            aria-pressed={selected === r && pick?.key === k}
                            onClick={() => setPick({ id: identity(r), key: k })}
                          >
                            {cell(r, k, scale)}
                          </button>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="gl-info">这个期间没有可比数据，请切换财期或查看原始披露。</p>
      )}
      {excerpt && (
        <div className="gl-detail" role="status">
          <span>
            {excerpt}
            {selected?.standard ? ' · ' + selected.standard : ''}
          </span>
          {onClip && (
            <button
              className="btn small"
              onClick={() => onClip(d.code + ' ' + excerpt + '\n' + d.source + ' ' + d.profile.url)}
            >
              <BookmarkPlus size={14} />
              存入笔记
            </button>
          )}
        </div>
      )}
      <div className="gl-info">
        选中数字可查看原始科目。每股收益按报表原币列示，存托凭证的份额比例可能不同。
        {rows.some((r) => r.derived) && ' * 单季用相邻累计数做差，资产负债取期末。'}
        {group === 'cashflow' && ' 经营现金扣购建仅扣固定资产购建支出，付款按负数列示。'}
        {d.code.includes('.') && ' 不同类别股票的每股单位可能不同，已省略每股收益。'}
      </div>
    </>
  )
}

// HKEX uses Traditional Chinese. Fold frequent search terms for matching
// without changing the original headline, note text, or export.
const aliases: Record<string, string> = {
  業: '业',
  績: '绩',
  報: '报',
  會: '会',
  購: '购',
  開: '开',
  變: '变',
  動: '动',
  證: '证',
  發: '发',
  佈: '布',
  則: '则',
  聯: '联',
  關: '关',
  於: '于',
  權: '权',
  臨: '临',
  時: '时',
  東: '东',
  紅: '红',
  務: '务',
  訊: '讯',
  騰: '腾',
  馬: '马',
  雲: '云',
  決: '决',
  議: '议',
  轉: '转',
  計: '计',
  劃: '划',
  書: '书',
  債: '债',
  贖: '赎',
  優: '优',
  獎: '奖',
  勵: '励',
  預: '预',
  實: '实',
  職: '职',
  資: '资',
  華: '华',
  簡: '简',
  結: '结',
  對: '对',
}
const fold = (value: string) =>
  Array.from(value.normalize('NFKC').toLowerCase(), (c) => (Object.hasOwn(aliases, c) ? aliases[c] : c)).join(
    '',
  )
function Filings({ d, onClip }: { d: Overview; onClip?: Props['onClip'] }) {
  const [focus, setFocus] = useState(d.filings.some((f) => f.important))
  const [keyword, setKeyword] = useState('')
  const [count, setCount] = useState(6)
  const term = fold(keyword.trim())
  const filtered = d.filings.filter((f) =>
    term ? fold(f.title + ' ' + f.type + ' ' + f.day).includes(term) : !focus || f.important,
  )
  return (
    <section className="gl-archive panel">
      <div className="panel-head">
        <h2>公司披露</h2>
        <a href={d.filingLink} target="_blank" rel="noreferrer">
          {d.code.startsWith('hk') ? '港交所检索' : 'SEC 检索'} <ExternalLink size={14} />
        </a>
      </div>
      {d.filings.length > 0 && (
        <div className="gl-controls">
          <div className="gl-group" role="group" aria-label="公告范围">
            <button
              aria-pressed={focus && !term}
              onClick={() => {
                setFocus(true)
                setKeyword('')
                setCount(6)
              }}
            >
              重点披露
            </button>
            <button
              aria-pressed={!focus || !!term}
              onClick={() => {
                setFocus(false)
                setKeyword('')
                setCount(6)
              }}
            >
              全部 {d.filings.length}
            </button>
          </div>
          <label className="gl-search">
            <Search size={14} />
            <input
              aria-label="查找已加载披露"
              type="search"
              placeholder="查找标题、类别或日期"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value)
                setCount(6)
              }}
            />
          </label>
        </div>
      )}
      {filtered.slice(0, count).map((f, i) => (
        <div className="gl-file" key={f.url + i}>
          <time>{f.day}</time>
          <span className="gl-type" title={f.type}>
            {f.type}
          </span>
          <a href={f.url} target="_blank" rel="noreferrer" title={f.title}>
            {f.title}
          </a>
          {onClip && (
            <button
              className="gl-icon"
              aria-label={'摘录 ' + f.title}
              title="存入笔记"
              onClick={() =>
                onClip([d.code, f.day, f.type, f.title, d.filingSource].join(' · ') + '\n' + f.url)
              }
            >
              <BookmarkPlus size={16} />
            </button>
          )}
        </div>
      ))}
      {!filtered.length && (
        <p className="gl-info">
          {d.filings.length
            ? '没有匹配项，可搜索其他关键词。'
            : '暂无已加载披露，请打开交易所或监管网站核对。'}
        </p>
      )}
      <div className="gl-info gl-footer">
        <span>{d.filingSource}，最多载入最近 100 条。重点披露按标题或表单类型筛选。</span>
        {count < filtered.length && (
          <button className="btn small" onClick={() => setCount(count + 15)}>
            查看更多（余 {filtered.length - count}）
          </button>
        )}
      </div>
    </section>
  )
}

function Company({ code, quote, onClip }: Props) {
  const {
    data: d,
    error,
    loading,
    meta,
    refresh,
  } = useData<Overview>('/api/global?code=' + encodeURIComponent(code))
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  async function save() {
    if (!d || saving) return
    setSaving(true)
    setProblem('')
    try {
      await exportBook(code + '-财务与披露', book(d, meta?.fetched || ''))
    } catch (e) {
      setProblem(message(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="gl-root">
      <section className="panel">
        <div className="panel-head">
          <h2>公司财务</h2>
          <div className="gl-options">
            {d && (
              <button className="btn small" disabled={saving} onClick={save}>
                <Download size={14} />
                {saving ? '导出中' : '导出 Excel'}
              </button>
            )}
            <button className="btn small" onClick={refresh} disabled={loading} aria-label="刷新财务与披露">
              <RefreshCw size={14} />
              刷新
            </button>
          </div>
        </div>
        {loading && !d && (
          <p className="gl-info" role="status">
            正在读取报表与公司披露…
          </p>
        )}
        {error || problem || meta?.stale || d?.warnings.length ? (
          <div role="alert" className="gl-warn">
            {[
              error,
              problem,
              meta?.stale ? '当前为上次缓存 ' + (meta?.warning || '') : '',
              ...(d?.warnings || []),
            ]
              .filter(Boolean)
              .join('。')}
          </div>
        ) : null}
        {d && (
          <>
            <div className="gl-company">
              <span>
                {[
                  d.profile.name || d.profile.english || quote?.name || code,
                  d.profile.industry,
                  d.profile.isin,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <a href={d.profile.url} target="_blank" rel="noreferrer">
                {d.source} <ExternalLink size={13} />
              </a>
            </div>
            {d.rows.length ? (
              <Statements d={d} quote={quote} onClip={onClip} />
            ) : (
              <p className="gl-info">此证券暂无企业报表。ETF、基金及部分交易柜台可能只提供行情或披露。</p>
            )}
            <div className="gl-info gl-time">
              取得于 {meta?.fetched.replace('T', ' ').slice(0, 19)} 北京时间 · 供应商当前修订口径
            </div>
          </>
        )}
      </section>
      {d && <Filings d={d} onClip={onClip} />}
    </div>
  )
}

export function GlobalFinance(props: Props) {
  if (/^hk[A-Z]|^us\./.test(props.code)) return null
  return <Company {...props} key={props.code} />
}
