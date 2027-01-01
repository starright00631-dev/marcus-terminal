import { useState } from 'react'
import { ArrowRight, ClipboardPenLine, Download, ExternalLink, RefreshCw, Save, Search } from 'lucide-react'
import { exportBook, message, useData } from './api'
import type { Quote, Resource, Sheet } from './api'
import './finance.css'

type Mode = 'ytd' | 'quarter' | 'ttm'
type Frequency = Mode | 'year'
type Values = Record<string, number | null>
type Bridge = { delta: number; scale?: number; margin?: number; recurring?: number; other?: number }
type Row = {
  period: string
  filed: string | null
  updated: string | null
  dates?: Record<string, { filed: string | null; updated: string | null }>
  substitutions: Record<string, string>
  flags: string[]
  bridge: Record<Mode, Bridge | null>
} & Record<Mode, Values>
type Field = {
  key: string
  label: string
  column: string
  table: string
  kind: 'point' | 'flow' | 'report' | 'calc'
  unit: string
  scale: number
}
export type Financials = {
  name: string
  code: string
  org: string
  source: string
  url: string
  issues: string[]
  rows: Row[]
  fields: Record<string, Field>
  reports: Record<string, string>
}
type Props = {
  code: string
  quote?: Quote
  onFilings: () => void
  onFinance: () => void
  onClip?: (text: string) => void
}
type Num = number | undefined | null
const tabs = {
  main: '关键指标',
  income: '利润表',
  balance: '资产负债表',
  cash: '现金流量表',
  change: '利润拆解',
}
const modes = { ytd: '累计', quarter: '单季', year: '年度', ttm: '滚动 12 月' }
type Tab = keyof typeof tabs
const yearAgo = (date: string) => String(Number(date.slice(0, 4)) - 1) + date.slice(4)
const valid = (value: Num): value is number => typeof value === 'number' && Number.isFinite(value)
const pos = (value: Num): value is number => valid(value) && value > 0
const sign = (value: Num) => (valid(value) ? (value > 0 ? 'up' : value < 0 ? 'down' : '') : '')
const fmt = (value: Num, digits = 2, signed = false) =>
  valid(value)
    ? (signed && value > 0 ? '+' : '') +
      value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '—'
const units = (field: Field, value: Num) => (valid(value) ? value / field.scale : null)
const amount = (value: Num, signed = false) => (valid(value) ? fmt(value / 1e8, 2, signed) + ' 亿' : '—')
const pct = (value: Num, signed = false) => (valid(value) ? fmt(value, 2, signed) + '%' : '—')
const growth = (now: Num, before: Num) => (valid(now) && pos(before) ? (100 * (now - before)) / before : null)
const signedField = (field: Field) => field.key.endsWith('YoY') || field.key.endsWith('Delta')
const groupTitle = (key: string) => tabs[key as Tab] ?? '计算'
const special = (org: string) => ['银行', '证券', '保险'].includes(org)
const financialPath = (code: string) => '/api/financials?code=' + encodeURIComponent(code)
const sep = (d: string, mode: Mode) => {
  const y = d.slice(0, 4),
    q = Number(d.slice(5, 7)) / 3
  if (mode === 'ttm') return d.slice(0, 7)
  return y + (mode === 'quarter' ? ' Q' + q : [' 一季报', ' 半年报', ' 前三季', ' 年报'][q - 1])
}
const toValue = (field: Field, value: Num) =>
  valid(value) ? fmt(value / field.scale, 2, signedField(field)) + field.unit : '—'
function mainFields(data: Financials) {
  const { org, fields } = data
  return [
    'revenue',
    'revenueYoY',
    'profit',
    'profitYoY',
    'adjusted',
    'adjustedYoY',
    'nonRecurring',
    'operatingRevenue',
    'operatingRevenueYoY',
    'gross',
    'grossMargin',
    'grossMarginDelta',
    'netMargin',
    'netMarginDelta',
    'roe',
    'nim',
    'npl',
    'coverage',
    'cet1',
    'car',
    'costIncome',
    'nbv',
    'capitalRatio',
    'eps',
    'dilutedEPS',
    'bps',
    'shares',
    'cfo',
    'cfoYoY',
    'capex',
    'fcf',
    'cashConversion',
    'debtRatio',
    'currentRatio',
    'rdRatio',
    'receivablesYoY',
    'inventoryYoY',
  ]
    .filter((key) => fields[key] && !(special(org) && key === 'capex'))
    .map((key) => fields[key])
}

function State({ res, open }: { res: Resource<Financials>; open: () => void }) {
  return (
    <div className="panel fin-empty" role="status">
      {res.loading ? (
        '正在读取财务指标与三张报表…'
      ) : (
        <>
          <span>{res.error || '未查到适用报表'}</span>
          <button className="btn small" onClick={res.refresh}>
            重试
          </button>
          <button className="btn small" onClick={open}>
            查公告
          </button>
        </>
      )}
    </div>
  )
}
function Alerts({ res, row }: { res: Resource<Financials>; row?: Row }) {
  const warnings = [
    res.error || res.meta?.warning,
    ...(res.data?.issues || []),
    ...(row?.flags || []),
  ].filter(Boolean)
  if (!warnings.length && !res.meta?.stale) return null
  return (
    <div className="fin-alert" role="status">
      {res.meta?.stale && '源站不可用，当前为历史缓存。'}
      {warnings.join('。')}{' '}
      <button className="fin-link" onClick={res.refresh}>
        重试
      </button>
    </div>
  )
}

function Export({ label, make, text = '导出 Excel' }: { label: string; make: () => Sheet[]; text?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    setBusy(true)
    setError('')
    try {
      await exportBook(label, make())
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="fin-export">
      <button
        type="button"
        className="btn small"
        onClick={save}
        disabled={busy}
        title="以当前口径导出 Excel 工作簿"
      >
        <Download size={14} />
        {busy ? '导出中…' : text}
      </button>
      {error && (
        <span className="fin-alert" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}

// Bars have a shared true zero. A missing observation is not drawn as a zero.
function Series({
  rows,
  field,
  mode,
  selected,
  onPick,
  small = false,
}: {
  rows: Row[]
  field: Field
  mode: Mode
  selected: string
  onPick?: (period: string) => void
  small?: boolean
}) {
  const series = [...rows].reverse()
  const nums = series.map((r) => r[mode][field.key]).filter(valid)
  const high = Math.max(0, ...nums),
    low = Math.min(0, ...nums),
    span = high - low || 1
  const pctZero = (100 * (0 - low)) / span
  if (!nums.length) return <div className="fin-empty">此期间没有可用数值</div>
  return (
    <div className={'fin-series' + (small ? ' fin-small' : '')}>
      <div className="fin-track">
        <i className="fin-axis" style={{ bottom: pctZero + '%' }} />
        {series.map((row, i) => {
          const v = row[mode][field.key],
            isSelected = row.period === selected
          const tooltip = sep(row.period, mode) + ' ' + field.label + ' ' + toValue(field, v)
          const content = (
            <>
              {valid(v) ? (
                <i
                  className={'fin-bar' + (v < 0 ? ' negative' : '')}
                  style={{
                    height: (Math.abs(v) / span) * 100 + '%',
                    bottom: (v < 0 ? pctZero + (100 * v) / span : pctZero) + '%',
                  }}
                />
              ) : (
                <span>—</span>
              )}
              <small>
                {mode === 'ytd' &&
                row.period.endsWith('12-31') &&
                series.every((r) => r.period.endsWith('12-31'))
                  ? row.period.slice(0, 4)
                  : row.period.slice(2, 4) + 'Q' + Number(row.period.slice(5, 7)) / 3}
              </small>
            </>
          )
          const cls =
            'fin-bar-col' +
            (isSelected ? ' active' : '') +
            (!i || i === series.length - 1 || i % 2 === 0 ? ' major' : '')
          return onPick ? (
            <button
              key={row.period}
              type="button"
              title={tooltip}
              aria-label={tooltip}
              aria-pressed={isSelected}
              className={cls}
              onClick={() => onPick(row.period)}
            >
              {content}
            </button>
          ) : (
            <div key={row.period} title={tooltip} aria-label={tooltip} className={cls}>
              {content}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function FinanceBrief({ code, onFinance, onFilings }: Props) {
  const res = useData<Financials>(financialPath(code))
  const [mode, setMode] = useState<'ytd' | 'quarter'>('ytd')
  const data = res.data
  if (!data) return <State res={res} open={onFilings} />
  const row = data.rows[0],
    values = row[mode]
  const keys = ['revenue', 'profit', 'adjusted', data.org === '银行' ? 'interestNet' : 'cfo']
  const before = data.rows.find((r) => r.period === yearAgo(row.period))?.[mode]
  return (
    <section className="panel fin-brief">
      <div className="panel-head">
        <h2>财务摘要</h2>
        <button type="button" className="fin-link" onClick={onFinance}>
          查报表
          <ArrowRight size={14} />
        </button>
      </div>
      <div className="fin-brief-body">
        <Alerts res={res} row={row} />
        <div className="fin-flex">
          <b>{sep(row.period, mode)}</b>
          <div className="fin-switch">
            {(['ytd', 'quarter'] as const).map((m) => (
              <button type="button" key={m} aria-pressed={m === mode} onClick={() => setMode(m)}>
                {modes[m]}
              </button>
            ))}
          </div>
        </div>
        <div className="fin-brief-grid">
          <small>项目</small>
          <small>亿元</small>
          <small>同比</small>
          {keys.map((key) => {
            const change = growth(values[key], before?.[key])
            return (
              <div className="fin-brief-row" key={key}>
                <span>{data.fields[key].label}</span>
                <b>{fmt(units(data.fields[key], values[key]))}</b>
                <span className={sign(change)}>{pct(change, true)}</span>
              </div>
            )
          })}
        </div>
        <div className="fin-mini-label">
          归母净利润{mode === 'quarter' ? ' · 单季' : ' · 历年同期'}（亿元）
        </div>
        <Series
          field={data.fields.profit}
          rows={data.rows
            .filter((r) => mode === 'quarter' || r.period.slice(5) === row.period.slice(5))
            .slice(0, 6)}
          mode={mode}
          selected={row.period}
          small
        />
        <div className="fin-mini-label">
          {data.source}　{row.filed ? '公告 ' + row.filed : '公告日期缺失'}
        </div>
      </div>
    </section>
  )
}
export function financialWorkbook(
  data: Financials,
  rows: Row[],
  mode: Mode,
  frequency: Frequency,
  stamp?: string,
): Sheet[] {
  const sheets: Sheet[] = []
  for (const key of ['main', 'income', 'balance', 'cash']) {
    const fs = (
      key === 'main' ? mainFields(data) : Object.values(data.fields).filter((f) => f.table === key)
    ).filter((f) => mode === 'ytd' || f.kind !== 'report')
    sheets.push({
      name: groupTitle(key),
      rows: [
        [data.name + ' ' + data.code, modes[frequency], ...rows.map((r) => sep(r.period, mode))],
        ['报告期末', null, ...rows.map((r) => r.period)],
        ['公告日期', null, ...rows.map((r) => r.filed)],
        ['供应商更新', null, ...rows.map((r) => r.updated)],
        ...fs.map((f) => [f.label, f.unit, ...rows.map((r) => units(f, r[mode][f.key]))]),
      ],
    })
  }
  sheets.push({
    name: '利润拆解',
    rows: [
      ['财期', '归母同比变动（亿元）', '收入规模贡献', '归母净利率贡献', '扣非贡献', '非经常损益贡献'],
      ...rows.map((r) => {
        const b = r.bridge[mode]
        return [
          r.period,
          ...[b?.delta, b?.scale, b?.margin, b?.recurring, b?.other].map((x) => (valid(x) ? x / 1e8 : null)),
        ]
      }),
      ['说明', '规模 + 利润率 = 归母变动，扣非 + 非经常损益 = 归母变动。两组独立核算。'],
    ],
  })
  sheets.push({
    name: '来源与口径',
    rows: [
      ['指标', '单位', '来源或公式', '字段', '财期处理'],
      ['证券', data.code, data.name, data.org],
      ['数据源', data.source, data.url, '取数时间', stamp ?? null],
      ['显示口径', modes[frequency], '当前修订数据，不能还原当初披露版本。'],
      ['单季', '一季度原值，其余季度按本年累计减上季累计。'],
      ['滚动 12 月', '本期累计 + 上年全年 − 上年同期。期末项按时点。'],
      ['缺数', '空白表示缺失、不能计算或不适用。'],
      ...data.issues.map((x) => ['注意', x]),
      ...Object.values(data.fields).map((f) => [
        f.label,
        f.unit,
        data.reports[f.table] || '本地计算',
        f.column,
        { flow: '期间累计，可差分', point: '期末', report: '按报告期列示', calc: '按口径重算' }[f.kind],
      ]),
      ...rows.flatMap((r) => [
        ...Object.entries(r.dates ?? {}).map(([table, dates]) => [
          r.period,
          groupTitle(table),
          '公告 / 更新',
          dates.filed,
          dates.updated,
        ]),
        ...r.flags.map((w) => [r.period, w]),
        ...Object.entries(r.substitutions).map(([key, column]) => [
          r.period,
          data.fields[key].label,
          '改用主要指标',
          column,
        ]),
      ]),
    ],
  })
  return sheets
}

function inputsFor(data: Financials, row: Row, mode: Mode, field: Field) {
  const p = row.period,
    y = Number(p.slice(0, 4)),
    q = Number(p.slice(5, 7)) / 3
  const list: [string, string][] = [['', p]]
  if (field.kind === 'flow') {
    if (mode === 'quarter' && q !== 1) list.push(['−', [y + '-03-31', y + '-06-30', y + '-09-30'][q - 2]])
    if (mode === 'ttm' && q !== 4) list.push(['+', y - 1 + '-12-31'], ['−', yearAgo(p)])
  }
  return list.map(([op, period]) => {
    const r = data.rows.find((v) => v.period === period)
    const val = r?.ytd[field.key],
      sub = r?.substitutions[field.key]
    const date = r?.dates?.[sub ? 'main' : field.table] ?? r
    return {
      op,
      period,
      raw: valid(val) ? fmt(val, field.unit === '亿股' ? 0 : field.unit === '元' ? 4 : 2) : '缺数',
      filed: date?.filed,
      updated: date?.updated,
      fallback: sub,
    }
  })
}

function Inspector({
  data,
  field,
  row,
  mode,
  rows,
  onPick,
  onClip,
}: {
  data: Financials
  field: Field
  row: Row
  mode: Mode
  rows: Row[]
  onPick: (p: string) => void
  onClip?: Props['onClip']
}) {
  const value = row[mode][field.key]
  const prior = data.rows.find((r) => r.period === yearAgo(row.period))?.[mode][field.key]
  const profitOrRate = field.unit === '%' || field.unit === '百分点'
  const change = profitOrRate && valid(value) && valid(prior) ? value - prior : growth(value, prior)
  const diff = valid(change) ? fmt(change, 2, true) + (profitOrRate ? ' 个百分点' : '%') : '—'
  const inputUnit = field.unit === '亿元' ? '元' : field.unit === '亿股' ? '股' : field.unit
  const clip =
    data.name +
    ' ' +
    sep(row.period, mode) +
    '（' +
    modes[mode] +
    '）' +
    field.label +
    ' ' +
    toValue(field, value) +
    '，上年同期 ' +
    toValue(field, prior) +
    '，同比变化 ' +
    diff +
    '。' +
    data.source +
    '，公告 ' +
    (row.filed ?? '待核') +
    '。' +
    data.url
  return (
    <div className="fin-inspector">
      <div className="fin-inspect-top">
        <div className="fin-highlight">
          <div className="fin-flex">
            <strong>{field.label}</strong>
            {onClip && valid(value) && (
              <button type="button" className="fin-link" onClick={() => onClip(clip)}>
                <ClipboardPenLine size={14} />
                记笔记
              </button>
            )}
          </div>
          <b className="fin-main-value">{toValue(field, value)}</b>
          <span>
            {sep(row.period, mode)}　同比变化 <b className={sign(change)}>{diff}</b>
          </span>
          <span>上年同期　{toValue(field, prior)}</span>
        </div>
        <Series rows={rows} field={field} mode={mode} selected={row.period} onPick={onPick} />
      </div>
      <details className="fin-calc">
        <summary>
          {field.kind === 'calc' ? '查看计算口径' : '查看原始数值'}　
          <span>{field.kind === 'calc' ? field.column : groupTitle(field.table) + ' / ' + field.column}</span>
        </summary>
        {field.kind === 'calc' ? (
          <p>{field.column}。按当前期间重算，缺少输入或分母不为正时留空。</p>
        ) : (
          <div className="fin-calc-raw">
            <div>
              {data.source}　{data.reports[field.table]}　{field.column}　{inputUnit}
            </div>
            {inputsFor(data, row, mode, field).map((x) => (
              <div key={x.period}>
                <b>
                  {x.op} {x.period}
                </b>
                <strong>{x.raw}</strong>
                <span>公告 {x.filed ?? '—'}</span>
                <span>更新 {x.updated ?? '—'}</span>
                {x.fallback && <span>此数取主要指标 {x.fallback}</span>}
              </div>
            ))}
            {field.kind === 'point' && <span>该项目是期末存量，所有期间均取期末值。</span>}
          </div>
        )}
      </details>
    </div>
  )
}

function Changes({
  data,
  row,
  mode,
  onClip,
}: {
  data: Financials
  row: Row
  mode: Mode
  onClip?: Props['onClip']
}) {
  const bridge = row.bridge[mode]
  const last = data.rows.find((r) => r.period === yearAgo(row.period))
  if (!bridge || !last) return <div className="fin-empty">缺本期或上年同期归母净利润，请选择其他财期。</div>
  const sides: [string, string, Num, string, string, Num, string][] = [
    [
      '规模和利润率',
      '收入规模',
      bridge.scale,
      '收入变动 × 上年同期归母净利率',
      '归母净利率',
      bridge.margin,
      '本期收入 × 归母净利率变动',
    ],
    [
      '经常性和非经常性损益',
      '扣非归母净利润',
      bridge.recurring,
      '本期扣非归母 − 上年同期扣非归母',
      '非经常损益',
      bridge.other,
      '归母与扣非之差的同比变动',
    ],
  ]
  const clip =
    data.name +
    ' ' +
    sep(row.period, mode) +
    '（' +
    modes[mode] +
    '）归母净利润同比变动 ' +
    amount(bridge.delta, true) +
    '元。' +
    sides
      .filter((s) => valid(s[2]) && valid(s[5]))
      .map((s) => s[1] + '贡献 ' + amount(s[2], true) + '元，' + s[4] + '贡献 ' + amount(s[5], true) + '元。')
      .join('') +
    '按' +
    data.fields.revenue.label +
    '计算。' +
    data.source +
    ' ' +
    data.url
  return (
    <div className="fin-bridge">
      <div className="fin-flex">
        <div>
          <b>{sep(row.period, mode)}归母净利润同比变动</b>
          <strong className={'fin-main-value ' + sign(bridge.delta)}>{amount(bridge.delta, true)}元</strong>
        </div>
        {onClip && (
          <button type="button" className="btn small" onClick={() => onClip(clip)}>
            <ClipboardPenLine size={14} />
            保存到笔记
          </button>
        )}
      </div>
      <div className="fin-bridges">
        {sides.map(([title, label1, v1, tip1, label2, v2, tip2]) => {
          const max = Math.max(1, Math.abs(v1 ?? 0), Math.abs(v2 ?? 0))
          return (
            <div className="fin-bridge-side" key={title}>
              <h3>{title}</h3>
              {valid(v1) && valid(v2) ? (
                <>
                  {(
                    [
                      [label1, v1, tip1],
                      [label2, v2, tip2],
                    ] as [string, number, string][]
                  ).map(([label, value, tip]) => (
                    <div className="fin-contribution" key={label}>
                      <div className="fin-flex">
                        <span>{label}</span>
                        <b className={sign(value)}>{amount(value, true)}</b>
                      </div>
                      <div className="fin-horizontal">
                        <i
                          className={sign(value)}
                          style={{
                            width: Math.abs(value / max) * 50 + '%',
                            left: value < 0 ? 50 - Math.abs(value / max) * 50 + '%' : '50%',
                          }}
                        />
                      </div>
                      <small>{tip}</small>
                    </div>
                  ))}
                  <div className="fin-flex">
                    <b>两项合计</b>
                    <b>{amount(v1 + v2, true)}</b>
                  </div>
                </>
              ) : (
                <p>缺可比输入，无法拆分。</p>
              )}
            </div>
          )
        })}
      </div>
      <p className="fin-caption">
        两组分别核对同一变动，不能相加。收入使用{data.fields.revenue.label}
        。要判断原因，还需核对产品量价、费用、投资收益和税项。
      </p>
      <div className="table-scroll">
        <table className="fin-table">
          <thead>
            <tr>
              <th>核对项目</th>
              <th>{sep(row.period, mode)}</th>
              <th>{sep(last.period, mode)}</th>
              <th>变动额</th>
            </tr>
          </thead>
          <tbody>
            {[
              'revenue',
              'netMargin',
              'profit',
              'adjusted',
              'nonRecurring',
              'investment',
              'fairValue',
              'tax',
              'cfo',
            ].map((k) => {
              const f = data.fields[k],
                a = row[mode][k],
                b = last[mode][k]
              const delta = valid(a) && valid(b) ? (a - b) / f.scale : null
              return (
                <tr key={k}>
                  <th>
                    {f.label}（{f.unit}）
                  </th>
                  <td>{fmt(units(f, a))}</td>
                  <td>{fmt(units(f, b))}</td>
                  <td className={sign(delta)}>
                    {fmt(delta, 2, true)}
                    {valid(delta) && f.unit === '%' ? ' pp' : ''}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Foot({
  data,
  onFilings,
  mode,
  stamp,
}: {
  data: Financials
  onFilings: () => void
  mode?: Mode
  stamp?: string
}) {
  return (
    <footer className="fin-foot">
      <a href={data.url} target="_blank" rel="noreferrer">
        {data.source}财务分析 <ExternalLink size={12} />
      </a>
      <button type="button" className="fin-link" onClick={onFilings}>
        核对公告原件
        <ArrowRight size={12} />
      </button>
      {stamp && <span>取数 {stamp.slice(0, 16).replace('T', ' ')}（北京时间）</span>}
      {mode && (
        <p>
          {mode === 'quarter'
            ? '一季度取原值，其余单季取本年累计差额。'
            : mode === 'ttm'
              ? '滚动 12 月 = 本期累计 + 上年全年 − 上年同期。'
              : '利润与现金流按年初至期末累计。'}
          资产负债按期末。{mode !== 'ytd' && '每股收益和加权 ROE 仅在累计、年度展示。'}
          “—”表示缺数或不适用。当前数据可能含后续修订，不可用于还原历史时点。
        </p>
      )}
    </footer>
  )
}
export function Finance(props: Props) {
  const res = useData<Financials>(financialPath(props.code))
  if (!res.data) return <State res={res} open={props.onFilings} />
  return <Statements key={props.code} {...props} data={res.data} res={res} />
}
function Statements({
  data,
  res,
  onFilings,
  onClip,
}: Props & { data: Financials; res: Resource<Financials> }) {
  const [tab, setTab] = useState<Tab>('main')
  const [frequency, setFrequency] = useState<Frequency>('ytd')
  const [selection, setSelection] = useState('profit')
  const [focus, setFocus] = useState('')
  const [search, setSearch] = useState('')
  const mode = frequency === 'year' ? 'ytd' : frequency
  const rows = data.rows.filter((r) => frequency !== 'year' || r.period.endsWith('-12-31'))
  const selected = rows.find((r) => r.period === focus) ?? rows[0]
  const windowStart = Math.max(0, Math.floor(rows.indexOf(selected) / 12) * 12)
  const visible = rows.slice(windowStart, windowStart + 12)
  const fields = Object.values(data.fields)
  const available = fields.filter((f) => mode === 'ytd' || f.kind !== 'report')
  const tableKeys =
    tab === 'main'
      ? mainFields(data).filter((f) => available.includes(f))
      : available.filter((f) => f.table === tab && rows.some((r) => valid(r[mode][f.key])))
  const list = search.trim()
    ? available.filter((f) => (f.label + ' ' + f.column).toLowerCase().includes(search.trim().toLowerCase()))
    : tableKeys
  const metric = list.find((f) => f.key === selection) ?? list[0]
  return (
    <section className="panel fin-sheet">
      <div className="fin-controls">
        <div className="fin-tabs">
          {(Object.keys(tabs) as Tab[]).map((k) => (
            <button
              type="button"
              key={k}
              aria-pressed={tab === k}
              onClick={() => {
                setTab(k)
                setSelection(
                  { main: 'profit', income: 'revenue', balance: 'assets', cash: 'cfo', change: 'profit' }[k],
                )
                setSearch('')
              }}
            >
              {tabs[k]}
            </button>
          ))}
        </div>
        <div className="fin-inline">
          <button
            type="button"
            className="btn small"
            onClick={res.refresh}
            disabled={res.loading}
            aria-label="刷新财报"
            title="刷新财报"
          >
            <RefreshCw size={14} />
          </button>
          <Export
            label={data.name + '-' + data.code + '-财报-' + modes[frequency]}
            make={() => financialWorkbook(data, rows, mode, frequency, res.meta?.fetched)}
          />
        </div>
      </div>
      <div className="fin-controls">
        <div className="fin-switch">
          {(Object.keys(modes) as Frequency[]).map((k) => (
            <button
              type="button"
              key={k}
              aria-pressed={frequency === k}
              onClick={() => {
                setFrequency(k)
                setFocus('')
              }}
            >
              {modes[k]}
            </button>
          ))}
        </div>
        <div className="fin-inline">
          {tab !== 'change' && (
            <label className="fin-search">
              <Search size={14} />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索三张报表"
                aria-label="搜索所有报表科目"
              />
            </label>
          )}
          <select
            aria-label="选择财期"
            value={selected?.period || ''}
            onChange={(e) => setFocus(e.target.value)}
          >
            {rows.map((r) => (
              <option key={r.period} value={r.period}>
                {sep(r.period, mode)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <Alerts res={res} row={selected} />
      {!selected ? (
        <div className="fin-empty">暂无这一口径的数据，请切换财期。</div>
      ) : tab === 'change' ? (
        <Changes data={data} row={selected} mode={mode} onClip={onClip} />
      ) : !metric ? (
        <div className="fin-empty">
          {search.trim()
            ? '未匹配报表科目。基本每股收益和加权 ROE 请切换至累计或年度查看。'
            : '当前口径缺少可用数值，请换个口径或核对公司公告。'}
        </div>
      ) : (
        <>
          <Inspector
            field={metric}
            row={selected}
            data={data}
            mode={mode}
            rows={visible}
            onPick={setFocus}
            onClip={onClip}
          />
          <div className="fin-table-head">
            <span>
              {data.org === '通用' ? '一般企业' : data.org}合并报表　{rows.length} 期
            </span>
            {rows.length > 12 ? (
              <span className="fin-inline">
                <button
                  className="fin-link"
                  type="button"
                  disabled={windowStart === 0}
                  onClick={() => setFocus(rows[windowStart - 12].period)}
                >
                  较新财期
                </button>
                <span>
                  {windowStart + 1}–{windowStart + visible.length} / {rows.length}
                </span>
                <button
                  className="fin-link"
                  type="button"
                  disabled={windowStart + 12 >= rows.length}
                  onClick={() => setFocus(rows[windowStart + 12].period)}
                >
                  较早财期
                </button>
              </span>
            ) : (
              <span>选择单元格查看趋势与取数口径</span>
            )}
          </div>
          <div
            className="table-scroll fin-scroll"
            key={frequency + windowStart}
            tabIndex={0}
            aria-label="财务数据，可横向滚动"
          >
            <table className="fin-table">
              <thead>
                <tr>
                  <th>项目 / 单位</th>
                  {visible.map((r) => (
                    <th key={r.period} className={r === selected ? 'focus' : ''}>
                      <button type="button" onClick={() => setFocus(r.period)}>
                        {sep(r.period, mode)}
                        <small>公告 {r.filed ?? '—'}</small>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.map((f) => (
                  <tr key={f.key} className={f === metric ? 'active' : ''}>
                    <th>
                      <button type="button" onClick={() => setSelection(f.key)} title={f.label}>
                        {f.label}
                        <small>{f.unit}</small>
                      </button>
                    </th>
                    {visible.map((r) => {
                      const v = r[mode][f.key]
                      return (
                        <td key={r.period} className={r === selected ? 'focus' : ''}>
                          <button
                            type="button"
                            title={sep(r.period, mode) + ' ' + f.label + ' ' + toValue(f, v)}
                            className={signedField(f) ? sign(v) : ''}
                            onClick={() => {
                              setFocus(r.period)
                              setSelection(f.key)
                            }}
                          >
                            {fmt(units(f, v), 2, signedField(f))}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Foot data={data} onFilings={onFilings} mode={mode} stamp={res.meta?.fetched} />
    </section>
  )
}

type Assumptions = Record<string, string | number>
type ScenarioSlot = 'low' | 'base' | 'high'
type Scenarios = Partial<Record<ScenarioSlot, Assumptions>>
type ValuationProps = Props & {
  saved?: Assumptions
  onSave: (model: Assumptions) => void
  scenarios?: Scenarios
  onScenarios?: (scenarios: Scenarios) => void
}
type Method = 'pe' | 'pb'
type Inputs = {
  growth: number | null
  margin: number | null
  shares: number | null
  multiple: number | null
  roe: number | null
  payout: number | null
}
type ValuationInputs = { method: Method; base: Num; price: Num } & Inputs

// Project the next four fiscal quarters from the latest published balance date.
export function project({
  method,
  base,
  price,
  growth,
  margin,
  shares,
  multiple,
  roe,
  payout,
}: ValuationInputs) {
  const pe = method === 'pe'
  const revenue = pe && pos(base) && valid(growth) && growth >= -100 ? base * (1 + growth / 100) : null
  const profit = valid(revenue) && valid(margin) ? (revenue * margin) / 100 : null
  const bps =
    !pe &&
    pos(base) &&
    valid(roe) &&
    valid(payout) &&
    payout >= 0 &&
    payout <= 100 &&
    (roe >= 0 || payout === 0)
      ? base * (1 + (roe / 100) * (1 - payout / 100))
      : null
  const eps = valid(profit) && pos(shares) ? profit / shares : null
  const perShare = pe ? eps : bps
  const estimate = pos(perShare) && pos(multiple) ? perShare * multiple : null
  const priceCase = pos(estimate) ? estimate : null
  const gap = pos(price) && pos(priceCase) ? 100 * (priceCase / price - 1) : null
  const hurdle = pos(price) && pos(multiple) ? price / multiple : null
  const impliedMargin = pos(hurdle) && pos(revenue) && pos(shares) ? (100 * hurdle * shares) / revenue : null
  const impliedRoe =
    !pe &&
    pos(hurdle) &&
    pos(base) &&
    valid(payout) &&
    payout >= 0 &&
    payout < 100 &&
    (hurdle >= base || payout === 0)
      ? (100 * (hurdle / base - 1)) / (1 - payout / 100)
      : null
  return { revenue, profit, perShare, priceCase, gap, hurdle, impliedMargin, impliedRoe }
}
function numeric(value: string) {
  const n = Number(value.trim())
  return value.trim() && Number.isFinite(n) && Math.abs(n) < 1e10 ? n : null
}
const defaultText = (n: Num, digits = 4) => (valid(n) ? String(+n.toFixed(digits)) : '')
const inputNames = {
  growth: '收入增速',
  margin: '归母净利率',
  shares: '假设股数',
  multiple: '估值倍数',
  roe: '期初净资产回报率',
  payout: '利润分配率',
}
const inputUnits = { growth: '%', margin: '%', shares: '亿股', multiple: '倍', roe: '%', payout: '%' }
const range = [-2, -1, 0, 1, 2]
const fwd = (date: string) => Number(date.slice(0, 4)) + 1 + date.slice(4)
const slots: ScenarioSlot[] = ['low', 'base', 'high']
const slotLabel: Record<ScenarioSlot, string> = { low: '保守', base: '基准', high: '乐观' }
type ScenarioBasis = { period: string; revenue: Num; bps: Num; price: Num; financial: boolean }

// Store the user's assumptions only. Re-evaluate each slot on one common reporting date.
export function scenarioResults(models: Scenarios, basis: ScenarioBasis) {
  const entries = slots.map((slot) => {
    const model = models[slot]
    if (!model || (model.method !== 'pe' && model.method !== 'pb')) return null
    const pe = model.method === 'pe'
    const read = (key: string) => numeric(String(model[key] ?? ''))
    const count = read('shares')
    const blocked = basis.financial && pe
    const inputs: ValuationInputs = {
      method: model.method,
      base: blocked ? null : pe ? basis.revenue : basis.bps,
      price: basis.price,
      growth: read('growth'),
      margin: read('margin'),
      shares: pos(count) ? count * 1e8 : null,
      multiple: read(model.method),
      roe: read('roe'),
      payout: read('payout'),
    }
    const result = project(inputs)
    const metric = pe ? 'margin' : 'roe'
    const rate = inputs[metric]
    const bumped = valid(rate) ? project({ ...inputs, [metric]: rate + 1 }).priceCase : null
    const computed = pos(result.priceCase)
    const implied = computed ? (pe ? result.impliedMargin : result.impliedRoe) : null
    return {
      slot,
      model,
      pe,
      inputs,
      blocked,
      old: model.period !== basis.period,
      price: result.priceCase,
      gap: result.gap,
      perShare: result.perShare,
      hurdle: computed ? result.hurdle : null,
      implied,
      required: pos(basis.price) && pos(result.perShare) ? basis.price / result.perShare : null,
      sensitivity: pos(bumped) && pos(result.priceCase) ? bumped - result.priceCase : null,
      rate,
      headroom: valid(implied) && valid(rate) ? rate - implied : null,
    }
  })
  const anchor = entries[slots.indexOf('base')]
  return entries.map((entry) => {
    if (!entry) return null
    const same = anchor && entry.pe === anchor.pe && pos(entry.price) && pos(anchor.price)
    const delta = pos(entry.price) && pos(anchor?.price) ? entry.price - anchor.price : null
    // First substitute the per-share numerator, then the multiple. The two terms sum to delta.
    const operations =
      same && pos(entry.perShare) && pos(anchor?.perShare) && pos(anchor.inputs.multiple)
        ? (entry.perShare - anchor.perShare) * anchor.inputs.multiple
        : null
    const repricing =
      same && pos(entry.perShare) && pos(entry.inputs.multiple) && pos(anchor?.inputs.multiple)
        ? entry.perShare * (entry.inputs.multiple - anchor.inputs.multiple)
        : null
    return { ...entry, delta, operations, repricing }
  })
}

type Compared = ReturnType<typeof scenarioResults>
type ComparedEntry = NonNullable<Compared[number]>
type ComparisonRow = {
  name: string
  read: (entry: ComparedEntry) => number | string | null
  kind?: 'price' | 'percent' | 'signed' | 'change' | 'points' | 'multiple' | 'shares'
  section?: boolean
}
function comparisonRows(entries: Compared): ComparisonRow[] {
  const pe = entries.some((v) => v?.pe)
  const pb = entries.some((v) => v && !v.pe)
  const both = pe && pb
  const perShare = both ? 'EPS / 每股净资产' : pe ? '每股盈利' : '每股净资产'
  const rate = both ? '利润率 / 回报率' : pe ? '归母净利率' : '期初权益回报率'
  const rows: ComparisonRow[] = [
    { name: '每股情景价（元）', read: (v) => v.price, kind: 'price', section: true },
    { name: '较对照价', read: (v) => v.gap, kind: 'change' },
    { name: '模型', read: (v) => (v.pe ? '市盈率法' : '市净率法') },
    { name: '保存时财期', read: (v) => String(v.model.period) },
  ]
  if (pe)
    rows.push(
      { name: '收入增速', read: (v) => v.inputs.growth, kind: 'percent' },
      { name: '归母净利率', read: (v) => v.inputs.margin, kind: 'percent' },
      {
        name: '假设股数（亿股）',
        read: (v) => (pos(v.inputs.shares) ? v.inputs.shares / 1e8 : null),
        kind: 'shares',
      },
    )
  if (pb)
    rows.push(
      { name: '期初权益回报率', read: (v) => v.inputs.roe, kind: 'percent' },
      { name: '利润分配率', read: (v) => v.inputs.payout, kind: 'percent' },
    )
  rows.push(
    { name: perShare + '（元）', read: (v) => v.perShare },
    {
      name: both ? '市盈率 / 市净率（倍）' : pe ? '市盈率（倍）' : '市净率（倍）',
      read: (v) => v.inputs.multiple,
      kind: 'multiple',
    },
    { name: '对照价所需倍数', read: (v) => v.required, kind: 'multiple', section: true },
    { name: '所需' + perShare + '（元）', read: (v) => v.hurdle },
    { name: '所需' + rate, read: (v) => v.implied, kind: 'percent' },
    { name: '假设减所需值（百分点）', read: (v) => v.headroom, kind: 'points' },
    { name: rate + '增加 1 个百分点（元）', read: (v) => v.sensitivity, kind: 'signed' },
  )
  if (entries[1] && (entries[0] || entries[2]))
    rows.push(
      { name: '较基准价差（元）', read: (v) => v.delta, kind: 'signed', section: true },
      { name: '每股指标影响（元）', read: (v) => v.operations, kind: 'signed' },
      { name: '估值倍数影响（元）', read: (v) => v.repricing, kind: 'signed' },
    )
  return rows
}

function showScenario(value: ReturnType<ComparisonRow['read']>, kind: ComparisonRow['kind']) {
  if (typeof value === 'string') return value
  if (!valid(value)) return '—'
  if (kind === 'percent' || kind === 'change') return pct(value, kind === 'change')
  if (kind === 'multiple') return fmt(value) + 'x'
  if (kind === 'shares') return defaultText(value, 8)
  return fmt(value, 2, kind === 'signed' || kind === 'points')
}

export function comparisonSheet(models: Scenarios, basis: ScenarioBasis): Sheet {
  const entries = scenarioResults(models, basis)
  const price = pos(basis.price) ? basis.price : null
  return {
    name: '已存情景对比',
    rows: [
      ['指标', ...slots.map((slot) => slotLabel[slot])],
      ['本次财报期末', basis.period],
      ['情景期末', fwd(basis.period)],
      ['对照价（元）', price],
      ['近 12 个月收入（元）', basis.revenue ?? null],
      ['期初每股净资产（元）', basis.bps ?? null],
      [
        '状态',
        ...entries.map((v) =>
          !v
            ? '未保存'
            : v.blocked
              ? '金融企业不适用'
              : !pos(v.price)
                ? '缺少有效财务基数'
                : v.old
                  ? '新财期重算，请复核'
                  : '同财期',
        ),
      ],
      ...comparisonRows(entries).map((r) => [
        r.name + (r.kind === 'percent' || r.kind === 'change' ? '（%）' : ''),
        ...entries.map((v) => (v ? r.read(v) : null)),
      ]),
      ['口径', '按本次财务基数重算。对照价视作同一时点的比较基准，未计分红和交易费用。'],
      ['反推', '固定其余输入分别反推估值倍数、每股指标及利润率或回报率。空白表示不适用或缺值。'],
      ['敏感度', '利润率或回报率单独上调 1 个百分点时的每股价差，单位为元。'],
      ['价差拆解', '以基准情景为起点，先替换每股指标，再替换倍数。两项影响合计为同一方法下的价格差。'],
    ],
  }
}

export function Valuation(props: ValuationProps) {
  const res = useData<Financials>(financialPath(props.code))
  if (!res.data) return <State res={res} open={props.onFilings} />
  return <Model key={props.code + res.data.rows[0].period} {...props} data={res.data} res={res} />
}
function Model({
  data,
  res,
  quote,
  saved,
  scenarios = {},
  onScenarios,
  onSave,
  onClip,
  onFinance,
  onFilings,
}: ValuationProps & { data: Financials; res: Resource<Financials> }) {
  const row = data.rows[0],
    t = row.ttm,
    y = row.ytd
  const financial = special(data.org)
  const [method, setMethod] = useState<Method>(financial || saved?.method === 'pb' ? 'pb' : 'pe')
  const [draft, setDraft] = useState<Assumptions>(saved ?? {})
  const [reset, setReset] = useState(false)
  const [reference, setReference] = useState('')
  const [notice, setNotice] = useState('')
  const pe = method === 'pe'
  const multName = pe ? '市盈率' : '市净率'
  const modelTitle = pe ? '盈利 × 市盈率' : '净资产 × 市净率'
  const base = pe ? t.revenue : y.bps
  const q = quote?.code === data.code && quote.currency === 'CNY' ? quote : undefined
  const price = pos(q?.price) ? q.price : null
  const lastAnnual = data.rows.find((r) => r.period.endsWith('-12-31'))
  const latestMultiple = pe ? q?.pe : q?.pb
  const quoteLabel = pos(price) ? fmt(price) + ' 元　' + q?.day : '暂缺'
  const yearPrior = data.rows.find((r) => r.period === yearAgo(row.period))
  const annualRoe = lastAnnual?.ytd.roe
  const baseRoe =
    pos(yearPrior?.ytd.bps) && valid(t.profit) && pos(y.shares)
      ? (100 * t.profit) / y.shares / yearPrior.ytd.bps
      : null
  // For financials use the published common-equity ROE when available. Raw
  // parent earnings may include preferred shares or perpetual capital.
  const roeProxy = valid(annualRoe) ? annualRoe : baseRoe
  const basis = {
    growth: '0',
    margin: defaultText(t.netMargin),
    shares: pos(y.shares) ? defaultText(y.shares / 1e8, 8) : '',
    multiple: pos(latestMultiple) ? defaultText(latestMultiple, 2) : '',
    roe: defaultText(roeProxy),
    payout: '0',
  }
  const keys: (keyof Inputs)[] = pe
    ? ['growth', 'margin', 'shares', 'multiple']
    : ['roe', 'payout', 'multiple']
  const fieldKey = (k: keyof Inputs) => (k === 'multiple' ? method : k)
  const textOf = (k: keyof Inputs) => String(draft[fieldKey(k)] ?? basis[k])
  const vals = (k: keyof Inputs) => numeric(textOf(k))
  const current = () => ({
    method,
    period: row.period,
    ...Object.fromEntries(keys.map((k) => [fieldKey(k), textOf(k)])),
  })
  const count = vals('shares')
  const inputs: ValuationInputs = {
    method,
    base,
    price,
    growth: vals('growth'),
    margin: vals('margin'),
    shares: pos(count) ? count * 1e8 : null,
    multiple: vals('multiple'),
    roe: vals('roe'),
    payout: vals('payout'),
  }
  const out = project(inputs)
  const changeKey = pe ? 'margin' : 'roe'
  const target = inputs[changeKey]
  const grid = range.map((step) => {
    const at = valid(target) ? target + step : null
    const cases = range.map((axis) => {
      const multiple = pos(inputs.multiple) ? inputs.multiple * (1 + axis * 0.1) : null
      const value = project({ ...inputs, [changeKey]: at, multiple }).priceCase
      return { multiple, value }
    })
    return { at, cases }
  })
  const desc: Record<keyof Inputs, string> = {
    growth: '相较最近 12 个月，默认收入持平',
    margin:
      '最近 12 个月 ' +
      pct(t.netMargin) +
      '，扣非口径 ' +
      pct(pos(t.revenue) && valid(t.adjusted) ? (100 * t.adjusted) / t.revenue : null),
    shares: '默认取供应商总股数，可按回购、增发和稀释调整',
    multiple:
      '行情' +
      multName +
      (pe ? '（TTM）' : '') +
      ' ' +
      (pos(latestMultiple) ? fmt(latestMultiple) + ' 倍' : '暂缺，请填入正倍数'),
    roe: valid(annualRoe)
      ? '参考 ' + lastAnnual?.period.slice(0, 4) + ' 年加权 ROE ' + pct(annualRoe) + '，需自行校准'
      : valid(baseRoe)
        ? '参考近 12 月归母净利润 ÷ 股数 ÷ 期初每股净资产，需自行校准'
        : '请自行估计期初净资产回报率',
    payout: '默认全额留存，可填 0 至 100%',
  }
  const methodNote = pe
    ? '以近 12 个月收入为基数。每股盈利按假设股数估算，未单独调整优先股、永续债等分配。'
    : '按期初每股净资产外推，假设股数不变且没有其他综合收益和增资。回报率按期初权益计，分配率按利润比例计。'
  const formula = pe
    ? '每股情景价 = 近 12 月收入 × (1 + 增速) × 归母净利率 ÷ 假设股数 × 市盈率'
    : '每股情景价 = 每股净资产 × [1 + 期初净资产回报率 × (1 − 分配率)] × 市净率'
  const keyPair = pe ? '每股盈利' : '每股净资产'
  const reason = !pos(base)
    ? '缺少正的' + (pe ? '滚动收入，请尝试净资产法。' : '每股净资产，暂无法使用此方法。')
    : keys.some((k) => !valid(vals(k)))
      ? '请补齐假设。'
      : !pos(inputs.multiple)
        ? '请填入正的估值倍数。'
        : pe && !pos(inputs.shares)
          ? '假设股数须为正。'
          : pe && valid(inputs.growth) && inputs.growth < -100
            ? '收入增速不能低于 −100%。'
            : !pe && valid(inputs.payout) && (inputs.payout < 0 || inputs.payout > 100)
              ? '分配率应在 0 到 100% 之间。'
              : !pe && valid(inputs.roe) && inputs.roe < 0 && inputs.payout !== 0
                ? '亏损时请将分配率设为 0%。'
                : !pos(out.perShare)
                  ? keyPair + '不为正，倍数法暂不适用。'
                  : !pos(out.priceCase)
                    ? '结果超出数值范围，请核对假设。'
                    : ''
  const clip =
    data.name +
    '　' +
    fwd(row.period) +
    ' 情景推演（基期 ' +
    row.period +
    '），' +
    modelTitle +
    '。' +
    keys
      .map((k) => (k === 'multiple' ? multName : inputNames[k]) + ' ' + textOf(k) + inputUnits[k])
      .join('，') +
    '。' +
    keyPair +
    ' ' +
    fmt(out.perShare) +
    ' 元，条件价格 ' +
    fmt(out.priceCase) +
    ' 元，对照价 ' +
    quoteLabel +
    '，差异 ' +
    pct(out.gap, true) +
    '。财报来自' +
    data.source +
    '，公告 ' +
    (row.filed ?? '待核实') +
    '。' +
    data.url
  const custom = reference.trim() !== ''
  const comparePrice = custom ? numeric(reference) : price
  const scenarioBasis = { period: row.period, revenue: t.revenue, bps: y.bps, financial, price: comparePrice }
  const entries = scenarioResults(scenarios, scenarioBasis)
  const hasScenarios = entries.some(Boolean)
  const mixed = entries.some((v) => v?.pe) && entries.some((v) => v && !v.pe)
  const prices = entries.map((v) => v?.price).filter(pos)
  const outOfOrder = prices.some((p, i) => i > 0 && p < prices[i - 1])
  function saveScenario(slot: ScenarioSlot) {
    if (!onScenarios || reason) return
    if (scenarios[slot] && !confirm('用当前输入覆盖「' + slotLabel[slot] + '」情景？')) return
    onScenarios({ ...scenarios, [slot]: current() })
    setNotice('已存入「' + slotLabel[slot] + '」情景')
  }
  function loadScenario(slot: ScenarioSlot) {
    const model = scenarios[slot]
    if (!model || (model.method !== 'pe' && model.method !== 'pb')) return
    setMethod(model.method)
    setDraft(model)
    setReset(false)
    setNotice('已载入「' + slotLabel[slot] + '」。修改后可存为另一情景。')
  }
  function clearScenario(slot: ScenarioSlot) {
    if (!onScenarios || !confirm('移除「' + slotLabel[slot] + '」情景？')) return
    const next = { ...scenarios }
    delete next[slot]
    onScenarios(next)
    setNotice('已移除「' + slotLabel[slot] + '」情景')
  }
  function comparison(): Sheet[] {
    if (!hasScenarios) return []
    const sheet = comparisonSheet(scenarios, scenarioBasis)
    sheet.rows.push(
      ['证券', data.name, data.code],
      ['对照价来源', custom ? '手动输入' : (q?.source ?? '缺行情'), custom ? null : (q?.day ?? null)],
      ['财务来源', data.source, data.url],
      ['财报公告日', row.filed],
      ['财务取数时间', res.meta?.fetched ?? null],
      [
        '取数提示',
        [res.meta?.stale ? '历史缓存' : '', res.meta?.warning, ...data.issues, ...row.flags]
          .filter(Boolean)
          .join('。'),
      ],
    )
    return [sheet]
  }
  function sheets(): Sheet[] {
    return [
      {
        name: '估值情景',
        rows: [
          ['项目', '值', '单位或说明'],
          ['公司', data.name, data.code],
          ['财报期末', row.period],
          ['披露日期', row.filed],
          ['情景期末', fwd(row.period)],
          ['模型', modelTitle],
          ['计算', formula],
          ['假设说明', methodNote],
          [pe ? '近 12 个月收入' : '期初每股净资产', base ?? null, '元'],
          ...keys.map((k) => [k === 'multiple' ? multName : inputNames[k], vals(k), inputUnits[k]]),
          ...(pe
            ? [
                ['情景收入', out.revenue, '元'],
                ['情景归母净利润', out.profit, '元'],
              ]
            : []),
          ['情景' + keyPair, out.perShare, '元'],
          ['情景价格', out.priceCase, '元'],
          ['对照价格', price ?? null, '元'],
          ['相对差异', out.gap, '%'],
          ['反推' + keyPair, out.hurdle, '元'],
          ['反推' + inputNames[changeKey], pe ? out.impliedMargin : out.impliedRoe, '%'],
          ['财务数据', data.source, data.url],
          ['财务取数时间', res.meta?.fetched ?? null],
          ['对照行情', q?.source ?? null, q?.day ?? null],
          ['说明', '条件推演，未计分红收益，非目标价。数值固定为导出快照。'],
        ],
      },
      {
        name: '敏感度',
        rows: [
          [inputNames[changeKey] + '（%） / ' + multName + '（倍）', ...grid[0].cases.map((x) => x.multiple)],
          ...grid.map((g) => [g.at, ...g.cases.map((c) => c.value)]),
          ['说明', '行按百分点变化，列按倍数相对变化。每格单位为元。'],
        ],
      },
      ...comparison(),
    ]
  }
  const changedPeriod = draft.period && draft.period !== row.period
  return (
    <section className="panel fin-model">
      <div className="fin-controls">
        <div className="fin-tabs">
          {!financial && (
            <button type="button" aria-pressed={pe} onClick={() => setMethod('pe')}>
              市盈率法
            </button>
          )}
          <button type="button" aria-pressed={!pe} onClick={() => setMethod('pb')}>
            市净率法
          </button>
        </div>
        <div className="fin-inline">
          <button type="button" className="btn small" onClick={onFinance}>
            查财务数据 <ArrowRight size={13} />
          </button>
          {!reason && <Export label={data.name + '-' + data.code + '-估值情景'} make={sheets} />}
        </div>
      </div>
      <Alerts res={res} row={row} />
      <div className="fin-model-basis">
        <span>
          财报 <b>{row.period}</b>
        </span>
        <span>
          {pe ? '近 12 月' + data.fields.revenue.label : '每股净资产'}{' '}
          <b>{pe ? amount(base) : fmt(base) + ' 元'}</b>
        </span>
        <span>
          行情 <b>{quoteLabel}</b>
        </span>
      </div>
      {financial && (
        <p className="fin-caption">
          {data.org}使用每股净资产推演。盈利能力、资本要求及资产质量会影响可持续回报，请结合业务指标判断。
        </p>
      )}
      {changedPeriod && !reset && (
        <p className="fin-alert">保存时的财期为 {draft.period}，当前已取新财报。请核对沿用的假设。</p>
      )}
      <div className="fin-model-grid">
        <div className="fin-form">
          <div className="fin-flex">
            <h3>未来四季假设</h3>
            <button
              type="button"
              className="fin-link"
              onClick={() => {
                setDraft({})
                setReset(true)
              }}
            >
              恢复参考值
            </button>
          </div>
          {keys.map((k) => (
            <label className="fin-field" key={k}>
              <span>{k === 'multiple' ? multName : inputNames[k]}</span>
              <span className="fin-number">
                <input
                  type="number"
                  step="any"
                  aria-label={k === 'multiple' ? multName : inputNames[k]}
                  value={textOf(k)}
                  onChange={(e) => setDraft({ ...draft, [fieldKey(k)]: e.currentTarget.value })}
                />
                <span>{inputUnits[k]}</span>
              </span>
              <small>{desc[k]}</small>
            </label>
          ))}
          {pe && valid(t.adjusted) && pos(t.revenue) && (
            <button
              type="button"
              className="fin-link"
              onClick={() =>
                setDraft({
                  ...draft,
                  margin: defaultText((100 * (t.adjusted as number)) / (t.revenue as number)),
                })
              }
            >
              按扣非利润率代入
            </button>
          )}
          <div className="fin-actions">
            <button
              type="button"
              className="btn primary"
              disabled={!!reason}
              onClick={() => {
                const model = current()
                setDraft({ ...draft, ...model })
                onSave(model)
              }}
            >
              <Save size={14} />
              保存假设
            </button>
            {onClip && (
              <button type="button" className="btn" disabled={!!reason} onClick={() => onClip(clip)}>
                <ClipboardPenLine size={14} />
                记笔记
              </button>
            )}
          </div>
          {saved?.method && (
            <small>
              上次保存　{saved.period}　{saved.method === 'pe' ? '市盈率法' : '市净率法'}
            </small>
          )}
        </div>
        <div className="fin-result">
          <div className="fin-flex">
            <h3>{fwd(row.period)} 情景价格</h3>
            <span>每股 / 元</span>
          </div>
          <div className="fin-output" aria-live="polite">
            <strong>{reason ? '—' : fmt(out.priceCase)}</strong>
            {reason ? (
              <span className="fin-alert">{reason}</span>
            ) : (
              <span>
                较对照价 <b className={sign(out.gap)}>{pct(out.gap, true)}</b>
              </span>
            )}
          </div>
          {!reason && (
            <>
              <div className="fin-inline fin-results">
                {pe && (
                  <span>
                    归母净利润 <b>{amount(out.profit)}</b>
                  </span>
                )}
                <span>
                  {keyPair} <b>{fmt(out.perShare)} 元</b>
                </span>
              </div>
              <h3>价格敏感度</h3>
              <div className="fin-caption">
                横向为{multName}，纵向为{inputNames[changeKey]}。中心格是当前假设。
              </div>
              <div className="table-scroll">
                <table className="fin-sens">
                  <thead>
                    <tr>
                      <th>{pe ? '利润率' : '回报率'}</th>
                      {grid[0].cases.map((c, i) => (
                        <th key={i}>{fmt(c.multiple)}x</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {grid.map((g, i) => (
                      <tr key={i}>
                        <th>{pct(g.at)}</th>
                        {g.cases.map((c, j) => (
                          <td
                            key={j}
                            className={i === 2 && j === 2 ? 'base' : i === 2 || j === 2 ? 'center' : ''}
                          >
                            {fmt(c.value)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pos(price) && (
                <div className="fin-reverse">
                  <b>按对照价反推</b>　若{multName}为 {fmt(inputs.multiple)} 倍，需{keyPair} {fmt(out.hurdle)}{' '}
                  元。
                  {valid(pe ? out.impliedMargin : out.impliedRoe) && (
                    <>
                      其余假设不变时，对应{inputNames[changeKey]}{' '}
                      {pct(pe ? out.impliedMargin : out.impliedRoe)}。
                    </>
                  )}
                  {!pe && !valid(out.impliedRoe) && (
                    <span>
                      {inputs.payout === 100
                        ? '利润全部分配时，无法从此模型反推回报率。'
                        : '按此倍数反推会出现亏损，请将利润分配率设为零后再核对。'}
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {onScenarios && (
        <section className="fin-cases" aria-label="已存情景对比">
          <div className="fin-flex">
            <h3>情景对比</h3>
            {hasScenarios && (
              <Export text="导出对比" label={data.name + '-' + data.code + '-已存情景'} make={comparison} />
            )}
          </div>
          <p className="fin-caption">调整上方假设，再存入对应情景。各情景独立保存，按最新财报重新计算。</p>
          <div className="fin-case-controls">
            <div className="fin-inline">
              {slots.map((slot) => (
                <button
                  className="btn small"
                  key={slot}
                  type="button"
                  disabled={!!reason}
                  onClick={() => saveScenario(slot)}
                >
                  {scenarios[slot] ? '更新' : '存为'}
                  {slotLabel[slot]}
                </button>
              ))}
            </div>
            {hasScenarios && (
              <div className="fin-inline">
                <label htmlFor="case-reference">本表对照价</label>
                <span className="fin-number">
                  <input
                    id="case-reference"
                    type="number"
                    min="0"
                    step="any"
                    aria-label="情景对照价"
                    placeholder={pos(price) ? fmt(price) : '输入价格'}
                    value={reference}
                    onChange={(e) => setReference(e.currentTarget.value)}
                  />
                  <span>元</span>
                </span>
                {custom ? (
                  <button type="button" className="fin-link" onClick={() => setReference('')}>
                    恢复行情
                  </button>
                ) : (
                  <small>{q?.day ?? '行情暂缺'}</small>
                )}
              </div>
            )}
          </div>
          <div className="fin-case-note" role="status">
            {notice}
          </div>
          {hasScenarios && (
            <>
              {custom && !pos(comparePrice) && (
                <p className="fin-alert">自定对照价须为正。比较与反推值暂时留空。</p>
              )}
              {entries.some((v) => v?.old) && (
                <p className="fin-alert">有情景来自其他财期。现按 {row.period} 重算，请核对原假设。</p>
              )}
              {entries.some((v) => v && !pos(v.price)) && (
                <p className="fin-alert">部分情景缺少有效财务基数，或估值方法与行业不符。</p>
              )}
              {outOfOrder && (
                <p className="fin-alert">价格没有按保守、基准、乐观依次上升。已保留原顺序，请核对输入。</p>
              )}
              <div className="table-scroll">
                <table className="fin-case-table">
                  <thead>
                    <tr>
                      <th scope="col">
                        情景期末 <span>{fwd(row.period)}</span>
                      </th>
                      {slots.map((slot, i) => (
                        <th key={slot} scope="col">
                          <b>{slotLabel[slot]}</b>
                          {entries[i] ? (
                            <div>
                              <button
                                type="button"
                                className="fin-link"
                                aria-label={'载入' + slotLabel[slot] + '情景'}
                                disabled={entries[i]?.blocked}
                                onClick={() => loadScenario(slot)}
                              >
                                载入
                              </button>
                              <button
                                type="button"
                                className="fin-link"
                                aria-label={'移除' + slotLabel[slot] + '情景'}
                                onClick={() => clearScenario(slot)}
                              >
                                移除
                              </button>
                            </div>
                          ) : (
                            <small>未保存</small>
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {comparisonRows(entries).map((r) => (
                      <tr key={r.name} className={r.section ? 'fin-case-line' : ''}>
                        <th scope="row">{r.name}</th>
                        {entries.map((entry, i) => {
                          const v = entry ? r.read(entry) : null
                          const tone =
                            typeof v === 'number' && (r.kind === 'change' || r.kind === 'signed')
                              ? sign(v)
                              : ''
                          return (
                            <td key={slots[i]} className={tone}>
                              {showScenario(v, r.kind)}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="fin-caption">
                {custom && <p>自定对照价只用于本表和对比导出，离开页面后恢复行情。</p>}
                <p>
                  每次只改变一个变量反推对照价。利润率或回报率提高 1 个百分点时，表中显示对应的每股价格变动。
                </p>
                {entries[1] && (entries[0] || entries[2]) && (
                  <p>
                    以基准情景为起点，先替换每股指标，再替换倍数。两项影响合计为每股价差。
                    {mixed && '市盈率法和市净率法的每股指标不同，跨方法只比较价格。'}
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      )}
      <div className="fin-method">
        <b>{formula}</b>
        <p>{methodNote} 这是从财报期末开始的条件推演，不代表未来回报。未计交易成本和股息收益。</p>
      </div>
      <Foot data={data} stamp={res.meta?.fetched} onFilings={onFilings} />
    </section>
  )
}
