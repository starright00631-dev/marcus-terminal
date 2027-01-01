import type { Financials } from './Finance'
import type { Meta, Sheet } from './api'
import { label, number } from './model'

type Field = Financials['fields'][string]
type Row = Financials['rows'][number]
type Value = number | null
export type Peer = { data: Financials; meta?: Meta; color: string }
export const frequencies = {
  year: '年度',
  ttm: '滚动 12 月',
  quarter: '单季',
  q1: '一季报累计',
  half: '半年报累计',
  nine: '前三季累计',
}
export type Frequency = keyof typeof frequencies
export type View = 'raw' | 'indexed' | 'yoy'
const ends = ['03-31', '06-30', '09-30', '12-31']
const annualEnd = { year: '12-31', q1: '03-31', half: '06-30', nine: '09-30' }
const modeFor = (f: Frequency) => (f === 'quarter' || f === 'ttm' ? f : 'ytd')
const year = (d: string) => Number(d.slice(0, 4))
const serial = (d: string) => year(d) * 4 + ends.indexOf(d.slice(5))
const dateOf = (q: number) => Math.floor(q / 4) + '-' + ends[q % 4]
const prior = (d: string) => year(d) - 1 + d.slice(4)
const safe = (x: unknown): Value => (number(x) ? x : null)
const difference = (x: Value, y: Value) => (number(x) && number(y) ? safe(x - y) : null)
const positive = (x: Value): x is number => number(x) && x > 0

// Keep the selector focused on measures with a coherent cross-company definition.
// Field metadata comes from each company's own statement template.
const metrics = [
  'revenue',
  'profit',
  'adjusted',
  'netMargin',
  'grossMargin',
  'roe',
  'eps',
  'bps',
  'cfo',
  'fcf',
  'cashConversion',
  'capex',
  'rdRatio',
  'research',
  'nonRecurring',
  'assets',
  'equity',
  'debtRatio',
  'currentRatio',
  'receivables',
  'inventory',
  'goodwill',
  'operatingRevenue',
  'operatingProfit',
  'shares',
  'nim',
  'npl',
  'coverage',
  'cet1',
  'car',
  'costIncome',
  'loans',
  'deposits',
  'nbv',
  'capitalRatio',
]

export function comparableFields(peers: Peer[], frequency: Frequency) {
  if (!peers.length) return []
  const mode = modeFor(frequency)
  const defs = peers[0].data.fields
  return metrics
    .map((key) => defs[key])
    .filter((f) => {
      if (!f || !(f.scale > 0) || (f.kind === 'report' && mode !== 'ytd')) return false
      return peers.every(({ data }) => {
        const other = data.fields[f.key]
        // Industrial companies and financial institutions use different revenue denominators.
        if (f.key === 'netMargin' && defs.revenue?.column !== data.fields.revenue?.column) return false
        return (
          other &&
          other.column === f.column &&
          other.unit === f.unit &&
          other.scale === f.scale &&
          other.kind === f.kind
        )
      })
    })
}

export function peerTrend(peers: Peer[], field: Field, frequency: Frequency, years: number, cutoff = '') {
  const mode = modeFor(frequency)
  const fixed = frequency === 'quarter' || frequency === 'ttm' ? null : annualEnd[frequency]
  const rate = field.unit === '%' || field.unit === '倍'
  const changeUnit = field.unit === '%' ? '百分点' : field.unit
  const yoyUnit = rate ? changeUnit : '%'
  const maps = peers.map(({ data }) => {
    const observations = new Map<string, Row>()
    // Never shift observations across missing periods or through an IPO boundary.
    for (const row of data.rows) {
      const date = row.period
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || !ends.includes(date.slice(5))) continue
      if (!fixed || date.endsWith(fixed)) observations.set(date, row)
    }
    return observations
  })
  const raw = (r?: Row) => safe(r?.[mode]?.[field.key])
  const common = Array.from(maps[0]?.keys() ?? [])
    .filter((d) => maps.every((m) => number(raw(m.get(d)))))
    .sort()
  const end = common.includes(cutoff) ? cutoff : common.at(-1)
  if (!end) return null
  const eligible = common.filter((d) => d <= end && (!years || serial(d) >= serial(end) - 4 * years))
  // For seasonal data prefer the same quarter as the endpoint. A short series
  // is still viewable, but e.g. Q1 -> Q3 will never produce an annual rate.
  const start = eligible.find((d) => d < end && d.slice(5) === end.slice(5)) ?? eligible[0]
  const span = start.slice(5) === end.slice(5) ? year(end) - year(start) : 0
  const dates: string[] = []
  for (let i = serial(start); i <= serial(end); i += fixed ? 4 : 1) dates.push(dateOf(i))

  const series = peers.map((peer, i) => {
    const rows = maps[i]
    const first = raw(rows.get(start))!
    const last = raw(rows.get(end))!
    const latest = Array.from(rows.keys())
      .filter((d) => number(raw(rows.get(d))))
      .sort()
      .at(-1)!
    const values = dates.map((d) => raw(rows.get(d)))
    const display = values.map((x) => (number(x) ? safe(x / field.scale) : null))
    const indexed = values.map((x) =>
      number(x) && positive(first) && !rate ? safe((100 * x) / first) : null,
    )
    const yoy = dates.map((d, k) => {
      const now = values[k]
      const then = raw(rows.get(prior(d)))
      if (rate) return difference(now, then)
      return number(now) && positive(then) ? safe(100 * (now / then - 1)) : null
    })
    const cagr =
      !rate && span > 0 && values.every((x) => x === null || positive(x))
        ? safe(100 * Math.expm1((Math.log(last) - Math.log(first)) / span))
        : null
    return {
      ...peer,
      rows,
      latest,
      values,
      raw: display,
      indexed,
      yoy,
      cagr,
      delta: safe((last - first) / field.scale),
      count: values.filter(number).length,
    }
  })
  const complete = dates.filter((d) => common.includes(d)).length
  const canIndex = !rate && series.every((s) => positive(s.values[0]))
  return {
    series,
    field,
    frequency,
    dates,
    common,
    start,
    end,
    span,
    rate,
    changeUnit,
    yoyUnit,
    complete,
    canIndex,
  }
}

export type Trend = NonNullable<ReturnType<typeof peerTrend>>
export const cagrNote = '复合年增长率按同一季末跨整年的首末值计算。期内已知值含零或负数时留空。'
export const yoyNote = '同比与上年同一财期比较。金额和每股值等需上年基数为正，比例与倍数取差值。'

export function peerSheets(t: Trend, omitted: string[]): Sheet[] {
  const { field, series, dates, start, end, changeUnit, yoyUnit, rate, frequency } = t
  const header = series.map((s) => s.data.name + ' ' + label(s.data.code))
  const row = (name: string, read: (item: Trend['series'][number]) => number | string | null) => [
    name,
    ...series.map(read),
  ]
  const matrix = (key: View, name: string, unit: string) => ({
    name,
    rows: [
      ['财期末（' + unit + '）', ...header],
      ...dates.map((d, i) => [d, ...series.map((s) => s[key][i])]),
    ],
  })
  const sheets: Sheet[] = [
    {
      name: '区间比较',
      rows: [
        [field.label + ' · ' + frequencies[frequency], ...header],
        row('取数最新财期', (s) => s.latest),
        row('起点 ' + start + '（' + field.unit + '）', (s) => s.raw[0]),
        row('终点 ' + end + '（' + field.unit + '）', (s) => s.raw.at(-1)!),
        row('末期同比（' + yoyUnit + '）', (s) => s.yoy.at(-1)!),
        row('区间变动（' + changeUnit + '）', (s) => s.delta),
        ...(!rate ? [row('复合年增长率（%）', (s) => s.cagr)] : []),
        row('区间非空期数', (s) => s.count),
      ],
    },
    matrix('raw', '财务原值', field.unit),
    matrix('yoy', '同比', yoyUnit),
  ]
  if (t.canIndex) sheets.push(matrix('indexed', '相对走势', '起点为 100'))
  sheets.push(
    {
      name: '公告与来源',
      rows: [
        [
          '证券代码',
          '名称',
          '财报期末',
          '本期原值（未缩放）',
          '上年同期原值（未缩放）',
          '公告日',
          '供应商更新日',
          '主要指标补充字段',
          '本期核对提示',
          '数据来源',
          '链接',
          '本机取数时间',
          '取数提示',
        ],
        ...series.flatMap(({ data, rows, values, meta }) =>
          dates.map((date, k) => {
            const report = rows.get(date)
            return [
              data.code,
              data.name,
              date,
              values[k],
              safe(rows.get(prior(date))?.[modeFor(frequency)]?.[field.key]),
              report?.filed ?? null,
              report?.updated ?? null,
              report?.substitutions?.[field.key] ?? null,
              report ? report.flags.join('。') : '缺本期财报',
              data.source,
              data.url,
              meta?.fetched ?? null,
              [meta?.stale ? '历史缓存' : '', meta?.warning, ...data.issues].filter(Boolean).join('。'),
            ]
          }),
        ),
      ],
    },
    {
      name: '计算口径',
      rows: [
        ['项目', '口径'],
        ['指标', field.label],
        ['财报频率', frequencies[frequency]],
        ['供应商字段或计算式', field.column],
        ['显示单位', field.unit],
        ['原值除数', field.scale],
        ['共同财期数', t.complete],
        ['区间总期数', dates.length],
        ['区间', '首尾均取全部入表公司有值的相同财期。缺失期不填零，不作插值。'],
        ['同比', yoyNote],
        ['复合年增长率', rate ? '比例和倍数只比较差值。' : cagrNote],
        ['日期', '公告日取本财期各表最晚公告日，历史值为供应商当前版本。金额为人民币。'],
        ['未纳入', omitted.join('。') || '无'],
      ],
    },
  )
  return sheets
}
