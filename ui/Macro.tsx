import { useMemo, useState } from 'react'
import { ArrowDownToLine, ExternalLink } from 'lucide-react'
import { exportBook, useData } from './api'
import type { Meta, Sheet } from './api'
import { Export, Load, Refresh } from './Common'
import { Chart, seriesColors } from './chart'
import { fmt, number, tone } from './model'
import './macro.css'

const endpoints = {
  rates: '/api/rates',
  fx: '/api/indicator?key=fx',
  dexchus: '/api/indicator?key=dexchus',
  monthly: '/api/indicators',
}
type Mode = keyof typeof endpoints
const fields = {
  cn2: ['中国 2 年', '%'],
  cn5: ['中国 5 年', '%'],
  cn10: ['中国 10 年', '%'],
  cn30: ['中国 30 年', '%'],
  us2: ['美国 2 年', '%'],
  us5: ['美国 5 年', '%'],
  us10: ['美国 10 年', '%'],
  us30: ['美国 30 年', '%'],
  gap10: ['中减美 10 年', 'bp'],
  gap2: ['中减美 2 年', 'bp'],
  cnSlope: ['中国 10 年减 2 年', 'bp'],
  usSlope: ['美国 10 年减 2 年', 'bp'],
  usdCny: ['USD/CNY', ''],
  usdHkd: ['USD/HKD', ''],
  hkdCny: ['HKD/CNY', ''],
  usdCad: ['USD/CAD', ''],
  hkdCad: ['HKD/CAD', ''],
  cnyCad: ['CNY/CAD', ''],
  cpi: ['CPI 同比', '%'],
  ppi: ['PPI 同比', '%'],
  cpiMoM: ['CPI 环比', '%'],
  m2: ['M2 同比', '%'],
  pmi: ['制造业 PMI', '点'],
  nonManufacturing: ['非制造业商务活动', '点'],
} as const
type Key = keyof typeof fields
type Row = { date: string } & Partial<Record<Key, number | null>>
type Dataset = { source: string; rows: Row[]; links: Record<string, string>; warnings: string[] }
type View = { title: string; top: Key[]; axes: Record<string, Key[]>; notes: string[] }
const views: Record<Mode, View> = {
  rates: {
    title: '中美国债',
    top: ['cn10', 'us10', 'gap10', 'cnSlope', 'usSlope'],
    axes: {
      '10 年': ['cn10', 'us10'],
      '2 年': ['cn2', 'us2'],
      '5 年': ['cn5', 'us5'],
      '30 年': ['cn30', 'us30'],
      中美利差: ['gap10', 'gap2'],
      期限利差: ['cnSlope', 'usSlope'],
    },
    notes: [
      '国债收益率用百分数。1 个基点（bp）等于 0.01 个百分点。中美利差为中国减美国，期限利差为各自的 10 年减 2 年。',
      '按来源当地日期对齐。两地收盘时刻、币种和收益率曲线编制方法不同。同日利差仅使用两地都有数据的期限。',
    ],
  },
  fx: {
    title: '日均交叉汇率',
    top: ['usdCny', 'hkdCny', 'usdHkd'],
    axes: { 'USD/CNY': ['usdCny'], 'HKD/CNY': ['hkdCny'], 'USD/HKD': ['usdHkd'] },
    notes: [
      '加拿大央行公布每单位外币的加元日均参考价。USD/CNY 表示每 1 美元对应多少人民币，数值上升表示人民币相对美元走弱。',
      '同日 USD/CAD ÷ CNY/CAD 得到 USD/CNY，其他货币对依此计算。各原值有舍入，交叉计算含误差。仅作参考，不含银行点差和费用。',
    ],
  },
  dexchus: {
    title: '纽约午间汇率',
    top: ['usdCny'],
    axes: { 'USD/CNY': ['usdCny'] },
    notes: [
      '美联储 H.10 经 FRED 发布的纽约午间电汇买入参考价。每 1 美元对应多少人民币。按观测日排列，发布有时滞。',
      '采样时间与日均交叉汇率不同，两组数据分开使用。',
    ],
  },
  monthly: {
    title: '中国月度指标',
    top: ['cpi', 'ppi', 'pmi', 'nonManufacturing', 'm2'],
    axes: {
      物价同比: ['cpi', 'ppi'],
      景气指数: ['pmi', 'nonManufacturing'],
      货币供应: ['m2'],
      'CPI 环比': ['cpiMoM'],
    },
    notes: [
      '按统计所属月展示，数据可能后续修订。不同指标的公布日有差异，某月空值不会沿用上月数据。',
      'CPI 为居民消费价格，PPI 为工业生产者出厂价格，M2 为广义货币。制造业 PMI 与非制造业商务活动指数以 50 为荣枯线。',
    ],
  },
}
const unit = (k: Key) => fields[k][1]
const name = (k: Key) => fields[k][0]
const precision = (k: Key) => (unit(k) === '' || (k.startsWith('cn') && unit(k) === '%') ? 4 : 2)
const format = (k: Key, x?: number | null) => (number(x) ? fmt(x, precision(k)) + unit(k) : '—')
const deltaUnit = (mode: Mode, k: Key) =>
  mode === 'rates' ? 'bp' : mode === 'monthly' ? (unit(k) === '点' ? '点' : '百分点') : '%'
const allKeys = (mode: Mode): Key[] => {
  const groups = Object.values(views[mode].axes)
  if (mode === 'fx') groups.push(['usdCad', 'cnyCad', 'hkdCad'])
  return groups.flat()
}
function delta(mode: Mode, key: Key, first?: Row, last?: Row) {
  const a = first?.[key],
    b = last?.[key]
  if (!number(a) || !number(b) || first?.date === last?.date) return null
  if (mode === 'fx' || mode === 'dexchus') return a > 0 ? (b / a - 1) * 100 : null
  return (b - a) * (mode === 'rates' && unit(key) === '%' ? 100 : 1)
}
function diffText(mode: Mode, key: Key, first?: Row, last?: Row) {
  const d = delta(mode, key, first, last)
  return number(d) ? fmt(d, 2, true) + deltaUnit(mode, key) : '—'
}
const columns = (keys: Key[]) => keys.map((k) => name(k) + (unit(k) ? '（' + unit(k) + '）' : ''))
const common = (r: Row) => number(r.cn10) && number(r.us10)
const intervals = [
  [1, '1 月'],
  [3, '3 月'],
  [12, '1 年'],
  [36, '3 年'],
  [60, '5 年'],
  [0, '全部'],
] as const

// Subtract calendar months, retaining month ends (March 31 -> February 28/29).
export function periodStart(last: string, months: number) {
  if (!months) return ''
  const [year, month, day] = last.split('-').map(Number)
  const maxDay = new Date(Date.UTC(year, month - months, 0)).getUTCDate()
  return new Date(Date.UTC(year, month - 1 - months, Math.min(day || 1, maxDay)))
    .toISOString()
    .slice(0, last.length)
}
function stats(rows: Row[], k: Key) {
  const valid = rows.filter((r) => number(r[k]))
  return {
    count: valid.length,
    low: valid.length ? valid.reduce((a, b) => (a[k]! <= b[k]! ? a : b)) : undefined,
    high: valid.length ? valid.reduce((a, b) => (a[k]! >= b[k]! ? a : b)) : undefined,
  }
}
function workbook(mode: Mode, d: Dataset, rows: Row[], aligned: boolean, meta?: Meta): Sheet[] {
  const keys = allKeys(mode)
  const start = rows[0],
    end = rows[rows.length - 1]
  return [
    {
      name: '区间比较',
      rows: [
        [
          '指标',
          '原单位',
          '起点 ' + start.date,
          '终点 ' + end.date,
          '区间变化',
          '变化单位',
          '区间最低',
          '最低日期',
          '区间最高',
          '最高日期',
          '有效期数',
          '总期数',
        ],
        ...keys.map((k) => {
          const { low, high, count } = stats(rows, k)
          return [
            name(k),
            unit(k) || '参考汇率',
            start[k] ?? null,
            end[k] ?? null,
            delta(mode, k, start, end),
            deltaUnit(mode, k),
            low?.[k] ?? null,
            low?.date || '',
            high?.[k] ?? null,
            high?.date || '',
            count,
            rows.length,
          ]
        }),
      ],
    },
    {
      name: '所选区间',
      rows: [
        [mode === 'monthly' ? '所属月' : '观测日', ...columns(keys)],
        ...rows.map((r) => [r.date, ...keys.map((k) => r[k] ?? null)]),
      ],
    },
    {
      name: '来源与口径',
      rows: [
        ['项目', '说明'],
        ['数据源', d.source],
        ['获取时间', meta?.fetched || ''],
        ['状态', meta?.stale ? '过期缓存' : '读取成功'],
        ['观测范围', aligned ? '仅两地均有 10 年期数据的日期' : '按来源日期排列'],
        ['缺项', '空格表示没有数值，百分数以 3 表示 3%。'],
        ...views[mode].notes.map((s) => ['计算说明', s]),
        ...Object.entries(d.links),
        ...[meta?.warning, ...d.warnings].filter(Boolean).map((s) => ['数据提示', s || '']),
      ],
    },
  ]
}

function Headlines({ mode, data, choose }: { mode: Mode; data: Dataset; choose: (k: Key) => void }) {
  return (
    <div className={'mc-headlines mc-' + mode}>
      {views[mode].top.map((k) => {
        const usable = data.rows.filter((r) => number(r[k]))
        const x = usable.at(-1),
          prior = usable.at(-2)
        const d = delta(mode, k, prior, x)
        return (
          <button key={k} onClick={() => choose(k)} title={'查看' + name(k) + '走势'}>
            <span>{name(k)}</span>
            <strong>{format(k, x?.[k])}</strong>
            <small>{x?.date || '暂无数据'}</small>
            <small className={tone(d)} title={prior ? '对比 ' + prior.date : ''}>
              {number(d) ? '较上次 ' + diffText(mode, k, prior, x) : '—'}
            </small>
          </button>
        )
      })}
    </div>
  )
}

const axisStyle = { color: '#63738a', fontFamily: 'Arial, Microsoft YaHei, sans-serif', fontSize: 11 }
const axis = {
  axisLine: { show: false },
  axisTick: { show: false },
  axisLabel: { ...axisStyle, hideOverlap: true },
  splitLine: { lineStyle: { color: '#e5ebf2', type: 'dashed' } },
}
function Trend({ rows, keys }: { rows: Row[]; keys: Key[] }) {
  const option = useMemo(() => {
    const dates = rows.map((r) => r.date)
    const threshold = unit(keys[0]) === '点' ? 50 : unit(keys[0]) === 'bp' ? 0 : null
    const values = rows.flatMap((r) => keys.map((k) => r[k]).filter(number))
    const mark =
      threshold !== null && (threshold === 50 || (Math.min(...values) <= 0 && Math.max(...values) >= 0))
    return {
      animation: false,
      color: seriesColors,
      textStyle: axisStyle,
      grid: { left: 59, right: 18, top: 12, bottom: 55 },
      tooltip: { trigger: 'axis', confine: true, renderMode: 'richText' },
      xAxis: { ...axis, type: 'category', data: dates, boundaryGap: false, splitLine: { show: false } },
      yAxis: { ...axis, type: 'value', scale: true, splitNumber: 5 },
      dataZoom:
        rows.length > 12
          ? [
              {
                type: 'slider',
                height: 14,
                bottom: 8,
                left: 59,
                right: 18,
                showDetail: false,
                borderColor: '#e3e9f1',
                backgroundColor: '#f6f8fb',
                fillerColor: '#dce6fb88',
                handleSize: 13,
              },
            ]
          : [],
      series: keys.map((k, i) => ({
        type: 'line',
        name: name(k),
        data: rows.map((r) => r[k] ?? null),
        connectNulls: false,
        showSymbol: rows.length < 14,
        symbol: 'circle',
        symbolSize: 5,
        tooltip: { valueFormatter: (v: number | null) => format(k, v) },
        lineStyle: { width: 1.85 },
        markLine:
          i === 0 && mark
            ? {
                symbol: 'none',
                label: { show: false },
                lineStyle: { color: '#8599b5', type: 'dashed' },
                data: [{ yAxis: threshold }],
              }
            : undefined,
      })),
    }
  }, [rows, keys])
  return (
    <div>
      <div className="mc-legend">
        {keys.map((k, i) => (
          <span key={k}>
            <i style={{ background: seriesColors[i] }} />
            {name(k)}
            {unit(k) && ' · ' + unit(k)}
          </span>
        ))}
      </div>
      {rows.some((r) => keys.some((k) => number(r[k]))) ? (
        <Chart title={keys.map(name).join('、') + '历史走势'} option={option} height={260} />
      ) : (
        <div className="empty">选定期间暂无该指标。</div>
      )}
    </div>
  )
}

function Curve({ start, end }: { start: Row; end: Row }) {
  const option = useMemo(() => {
    const terms = [2, 5, 10, 30]
    const series = [end, ...(start === end ? [] : [start])].flatMap((r, i) =>
      ['cn', 'us'].map((country, j) => ({
        name: (j ? '美国' : '中国') + ' ' + r.date,
        type: 'line',
        symbol: 'circle',
        symbolSize: i ? 5 : 7,
        showSymbol: true,
        tooltip: { valueFormatter: (v: number | null) => (number(v) ? fmt(v, j ? 2 : 4) + '%' : '—') },
        lineStyle: { width: i ? 1.5 : 2, type: i ? 'dashed' : 'solid', opacity: i ? 0.72 : 1 },
        itemStyle: { color: seriesColors[j] },
        data: terms.map((t) => r[(country + t) as Key] ?? null),
        connectNulls: false,
      })),
    )
    return {
      animation: false,
      textStyle: axisStyle,
      grid: { left: 44, right: 24, top: 14, bottom: 35 },
      xAxis: {
        ...axis,
        type: 'category',
        data: terms.map((t) => t + '年'),
        boundaryGap: false,
        splitLine: { show: false },
      },
      yAxis: {
        ...axis,
        type: 'value',
        scale: true,
        splitNumber: 5,
        axisLabel: { ...axisStyle, formatter: '{value}%' },
      },
      tooltip: { trigger: 'axis', confine: true, renderMode: 'richText' },
      series,
    }
  }, [start, end])
  return (
    <section className="mc-curve">
      <div className="mc-legend">
        <b>收益率曲线</b>
        <span>
          <i style={{ background: seriesColors[0] }} />
          中国
        </span>
        <span>
          <i style={{ background: seriesColors[1] }} />
          美国
        </span>
      </div>
      <Chart title="中美国债收益率曲线" option={option} height={236} />
      <small>
        实线 {end.date}
        {start !== end ? '　虚线 ' + start.date : ''}
      </small>
    </section>
  )
}

function Comparison({ mode, rows, keys }: { mode: Mode; rows: Row[]; keys: Key[] }) {
  const start = rows[0],
    end = rows[rows.length - 1]
  const visible = mode === 'fx' ? allKeys(mode).slice(0, 3) : allKeys(mode)
  return (
    <div className="table-scroll mc-diff">
      <table className="data-table">
        <thead>
          <tr>
            {['指标', start.date, end.date, '区间变化', '区间最低', '区间最高', '有效期数'].map((s, i) => (
              <th className={i === 0 ? 'pin' : ''} key={i}>
                {s}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visible.map((k) => {
            const { low, high, count } = stats(rows, k)
            return (
              <tr key={k} className={keys.includes(k) ? 'mc-active' : ''}>
                <td className="pin">{name(k)}</td>
                <td>{format(k, start[k])}</td>
                <td>{format(k, end[k])}</td>
                <td className={tone(delta(mode, k, start, end))}>{diffText(mode, k, start, end)}</td>
                {[low, high].map((x, i) => (
                  <td key={i}>
                    {format(k, x?.[k])}
                    <small>{x?.date}</small>
                  </td>
                ))}
                <td>
                  {count} / {rows.length}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Convert({ row, keys }: { row: Row; keys: Key[] }) {
  const [amount, set] = useState('10000')
  const [reverse, toggle] = useState(false)
  const k = keys[0],
    v = row[k]
  const [a, b] = name(k).split('/')
  const input = Number(amount)
  const rate = number(v) && v > 0 ? (reverse ? 1 / v : v) : null
  const result = amount && number(rate) && input >= 0 && Number.isFinite(input * rate) ? input * rate : null
  return (
    <section className="mc-convert">
      <h3>按所选截止日试算</h3>
      <small>
        {row.date} · 每 1 {reverse ? b : a} 约合 {fmt(rate, 6)} {reverse ? a : b}
      </small>
      <label>
        <input
          className="field"
          type="number"
          min="0"
          step="any"
          value={amount}
          onChange={(e) => set(e.target.value)}
          aria-label="换算金额"
        />
        <b>{reverse ? b : a}</b>
      </label>
      <button className="link" onClick={() => toggle(!reverse)}>
        切换方向
      </button>
      <strong>
        {fmt(result)} {reverse ? a : b}
      </strong>
      <small>按参考汇率估算，不含费用。所选日期缺数时留空。</small>
    </section>
  )
}

function Historical({ rows, keys, monthly }: { rows: Row[]; keys: Key[]; monthly: boolean }) {
  const [limit, inc] = useState(30)
  const display = [...rows].reverse().slice(0, limit)
  return (
    <details className="mc-history">
      <summary>
        查看历史数据 · {rows.length} {monthly ? '个月' : '个观测日'}
      </summary>
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th className="pin">{monthly ? '所属月' : '观测日'}</th>
              {columns(keys).map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {display.map((row) => (
              <tr key={row.date}>
                <td className="pin">{row.date}</td>
                {keys.map((k) => (
                  <td key={k}>{fmt(row[k], precision(k))}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {limit < rows.length && (
        <button className="btn small" onClick={() => inc(limit + 60)}>
          再看 {Math.min(rows.length - limit, 60)} 期
        </button>
      )}
    </details>
  )
}

function Analysis({ mode, data, meta }: { mode: Mode; data: Dataset; meta?: Meta }) {
  const view = views[mode],
    monthly = mode === 'monthly',
    rates = mode === 'rates'
  const groups = Object.keys(view.axes)
  const [title, switchTo] = useState(groups[0])
  const keys = view.axes[title]
  const [commonOnly, align] = useState(rates)
  const [months, range] = useState(monthly ? 36 : 12)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const pool = useMemo(() => (commonOnly ? data.rows.filter(common) : data.rows), [data, commonOnly])
  const last = pool.at(-1)?.date || ''
  const lower = months === -1 ? from : periodStart(last || data.rows.at(-1)!.date, months)
  const upper = months === -1 ? to : last
  const rows = useMemo(
    () => pool.filter((r) => (!lower || r.date >= lower) && (!upper || r.date <= upper)),
    [pool, lower, upper],
  )
  const start = rows[0],
    end = rows[rows.length - 1]
  const minDate = pool[0]?.date || ''
  function editRange(begin: string, finish: string) {
    range(-1)
    setFrom(begin)
    setTo(finish)
  }
  function selectField(k: Key) {
    const next = groups.find((g) => view.axes[g].includes(k))
    if (next) switchTo(next)
  }
  const tableKeys = allKeys(mode)
  const dateProps = { className: 'field', type: monthly ? 'month' : 'date', min: minDate, max: last }
  return (
    <>
      <Headlines mode={mode} data={data} choose={selectField} />
      <section className="panel">
        <div className="mc-controls">
          <div className="line flex-wrap">
            <div className="ranges">
              {intervals
                .filter(([m]) => !monthly || m === 0 || m >= 12)
                .map(([m, label]) => (
                  <button
                    key={m}
                    aria-pressed={m === months}
                    type="button"
                    className={m === months ? 'on' : ''}
                    onClick={() => range(m)}
                  >
                    {label}
                  </button>
                ))}
            </div>
            <div className="line mc-dates">
              <input
                {...dateProps}
                value={lower || minDate}
                aria-label="区间起点"
                onChange={(e) => editRange(e.target.value, upper || last)}
              />
              <span>至</span>
              <input
                {...dateProps}
                value={upper || last}
                aria-label="区间终点"
                onChange={(e) => editRange(lower || minDate, e.target.value)}
              />
            </div>
          </div>
          <div className="line flex-wrap">
            {rates && (
              <label className="check">
                <input type="checkbox" checked={commonOnly} onChange={(e) => align(e.target.checked)} />
                仅两地均有 10 年期的日期
              </label>
            )}
            <Export
              text="导出区间"
              disabled={!rows.length}
              run={() =>
                exportBook(
                  view.title + '-' + start.date + '-' + end.date,
                  workbook(mode, data, rows, commonOnly, meta),
                )
              }
            />
          </div>
        </div>
        {rows.length ? (
          <>
            <div className="mc-selector">
              <div className="ranges">
                {groups.map((g) => (
                  <button
                    key={g}
                    aria-pressed={title === g}
                    className={title === g ? 'on' : ''}
                    onClick={() => switchTo(g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
              <small>
                实际比较 {start.date} 至 {end.date} · {rows.length} 期
              </small>
            </div>
            <div className={'mc-plots' + (monthly ? ' mc-wide' : '')}>
              <Trend rows={rows} keys={keys} />
              {rates ? <Curve start={start} end={end} /> : monthly ? null : <Convert row={end} keys={keys} />}
            </div>
            <div className="mc-guide">
              {rows.length === 1
                ? '当前区间仅有一期，无法计算变化。'
                : monthly
                  ? '按所选月份逐项比较，缺数时请调整截止月。'
                  : '按区间两端实际观测日比较。'}
              图内缩放只改变视图。
            </div>
            <Comparison mode={mode} rows={rows} keys={keys} />
            <Historical rows={rows} keys={tableKeys} monthly={monthly} />
          </>
        ) : (
          <div className="empty">
            {lower && upper && lower > upper ? '起点不能晚于终点。' : '所选区间没有符合条件的观测。'}
            <button
              className="link"
              onClick={() => {
                align(false)
                range(0)
              }}
            >
              查看全部
            </button>
          </div>
        )}
      </section>
      <section className="panel mc-source">
        <div className="between flex-wrap">
          <b>{data.source}</b>
          <div className="line flex-wrap">
            {Object.entries(data.links).map(([title, url]) => (
              <a className="link" target="_blank" rel="noreferrer" key={url} href={url}>
                {title}
                <ExternalLink size={12} />
              </a>
            ))}
            <a className="link" href={endpoints[mode].replace('/api/', '/api/csv/')}>
              全量 CSV
              <ArrowDownToLine size={13} />
            </a>
          </div>
        </div>
        {view.notes.map((line) => (
          <p key={line}>{line}</p>
        ))}
        <p>
          顶部为各指标最新值，变化与各自上一个有效观测比较。原始日期 {data.rows[0].date} 至{' '}
          {data.rows.at(-1)?.date}。
          {meta?.fetched && '取得于 ' + meta.fetched.slice(0, 19).replace('T', ' ') + ' 北京时间。'}
        </p>
      </section>
    </>
  )
}

export function Macro() {
  const [mode, choose] = useState<Mode>('rates')
  const res = useData<Dataset>(endpoints[mode])
  const fx = mode === 'fx' || mode === 'dexchus'
  return (
    <div className="stack mc-workbench">
      <section className="panel">
        <div className="panel-head flex-wrap">
          <h1>宏观与利率</h1>
          <div className="line flex-wrap">
            <div className="switch">
              <button className={mode === 'rates' ? 'on' : ''} onClick={() => choose('rates')}>
                中美国债
              </button>
              <button className={fx ? 'on' : ''} onClick={() => choose('fx')}>
                外汇参考
              </button>
              <button className={mode === 'monthly' ? 'on' : ''} onClick={() => choose('monthly')}>
                中国月度
              </button>
            </div>
            <Refresh r={res} text="刷新" />
          </div>
        </div>
        {fx && (
          <div className="mc-fx-tabs line flex-wrap">
            <div className="ranges">
              <button className={mode === 'fx' ? 'on' : ''} onClick={() => choose('fx')}>
                加拿大央行 · 日均交叉
              </button>
              <button className={mode === 'dexchus' ? 'on' : ''} onClick={() => choose('dexchus')}>
                美联储 · 纽约午间
              </button>
            </div>
            <small>币种按每 1 单位基础货币标价。参考价有发布时滞。</small>
          </div>
        )}
        <Load r={res} empty={'正在读取' + views[mode].title + '…'} />
        {!!res.data?.warnings.length && (
          <div role="status" className="caution">
            {res.data.warnings.join('。')}
          </div>
        )}
      </section>
      {!!res.data?.rows.length && <Analysis key={mode} mode={mode} data={res.data} meta={res.meta} />}
    </div>
  )
}
