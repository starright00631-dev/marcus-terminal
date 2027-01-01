import { useMemo, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { exportBook, useData } from './api'
import type { Resource } from './api'
import type { Financials } from './Finance'
import { Export, Refresh } from './Common'
import { Chart, seriesColors } from './chart'
import { fmt, indices, isCN, label, number } from './model'
import { useDesk } from './workspace'
import { cagrNote, comparableFields, frequencies, peerSheets, peerTrend, yoyNote } from './peerTrends'
import type { Frequency, Peer, Trend, View } from './peerTrends'
import './peerTrends.css'

type Feed = Resource<Financials>

// Each company may trigger four upstream requests. Keep two queues of up to
// four A-shares each, sharing the single-company cache and refresh behavior.
function useFeed(code?: string, previous?: Feed) {
  const active = code && (!previous || previous.data || previous.error)
  return useData<Financials>(active ? '/api/financials?code=' + encodeURIComponent(code) : null)
}

export default function PeerFinancials({ codes }: { codes: string[] }) {
  const { name } = useDesk()
  const selected = codes.filter(isCN)
  const excluded = codes.filter((c) => !isCN(c))
  const a = useFeed(selected[0]),
    b = useFeed(selected[1])
  const c = useFeed(selected[2], a),
    d = useFeed(selected[3], b)
  const e = useFeed(selected[4], c),
    f = useFeed(selected[5], d)
  const g = useFeed(selected[6], e),
    h = useFeed(selected[7], f)
  const feeds = [a, b, c, d, e, f, g, h].slice(0, selected.length)
  const pending = feeds.filter((r) => !r.data && !r.error).length
  const peers: Peer[] = []
  const omitted = excluded.map((code) => label(code) + ' 非 A 股')
  const notes = feeds.map((r, i) => {
    const code = selected[i]
    const data = r.data?.code === code ? r.data : null
    if (data) peers.push({ data, meta: r.meta, color: seriesColors[codes.indexOf(code)] })
    const reason = r.error || (r.data && !data ? '证券代码不符' : '')
    if (!data && reason) omitted.push(label(code) + ' ' + reason)
    const messages = [
      reason,
      r.meta?.stale && '正在使用 ' + r.meta.fetched.slice(0, 10) + ' 的缓存',
      r.meta?.warning,
      ...(data?.issues ?? []),
    ].filter(Boolean)
    return messages.length ? (
      <div key={code} className="caution">
        {name(code)}
        {!data && '未纳入'}　{messages.join('。')} <Refresh r={r} />
      </div>
    ) : null
  })
  return (
    <div className="pt-panel">
      {!!excluded.length && (
        <p className="pt-hint">
          财务趋势仅涵盖 A 股。本次未纳入{excluded.map((code) => indices[code] ?? name(code)).join('、')}。
        </p>
      )}
      {notes}
      {!selected.length ? (
        <div className="empty">添加 A 股即可按共同财期比较收入、利润与现金流。</div>
      ) : pending ? (
        <div className="loading" role="status">
          正在读取 A 股财报　{selected.length - pending} / {selected.length}
        </div>
      ) : (
        !!peers.length && <Workbench peers={peers} omitted={omitted} />
      )}
    </div>
  )
}

const windows = [
  [3, '近 3 年'],
  [5, '近 5 年'],
  [8, '近 8 年'],
  [0, '全部'],
] as const
const views = { raw: '原值', indexed: '起点 = 100', yoy: '同比' }

function Workbench({ peers, omitted }: { peers: Peer[]; omitted: string[] }) {
  const [frequency, selectFrequency] = useState<Frequency>('year')
  const [metric, selectMetric] = useState('revenue')
  const [years, selectYears] = useState(5)
  const [cutoff, selectEnd] = useState('')
  const [requested, show] = useState<View>('raw')
  const fields = comparableFields(peers, frequency)
  const field = fields.find((f) => f.key === metric) ?? fields[0]
  const t = field && peerTrend(peers, field, frequency, years, cutoff)
  const view = requested === 'indexed' && !t?.canIndex ? 'raw' : requested
  const mixed = new Set(peers.map((s) => s.data.org)).size > 1
  const exportData = () =>
    t
      ? exportBook(
          'Marcus-财务对比-' + field.label + '-' + frequencies[frequency] + '-' + t.end,
          peerSheets(t, omitted),
        )
      : Promise.resolve()
  return (
    <>
      <div className="pt-tools">
        <div className="line flex-wrap">
          <select
            className="field"
            aria-label="对比财务指标"
            value={field?.key ?? ''}
            onChange={(e) => {
              selectMetric(e.target.value)
              selectEnd('')
              show('raw')
            }}
          >
            {fields.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <select
            className="field"
            aria-label="对比财报口径"
            value={frequency}
            onChange={(e) => {
              const next = e.target.value as Frequency
              selectFrequency(next)
              selectMetric(comparableFields(peers, next).find((f) => f.key === field?.key)?.key ?? '')
              selectEnd('')
              show('raw')
            }}
          >
            {Object.entries(frequencies).map(([key, name]) => (
              <option value={key} key={key}>
                {name}
              </option>
            ))}
          </select>
          <select
            className="field"
            aria-label="对比年限"
            value={years}
            onChange={(e) => selectYears(Number(e.target.value))}
          >
            {windows.map(([n, name]) => (
              <option value={n} key={n}>
                {name}
              </option>
            ))}
          </select>
          {t && (
            <select
              className="field"
              aria-label="截至共同财期"
              value={t.end}
              onChange={(e) => selectEnd(e.target.value)}
            >
              {[...t.common].reverse().map((d) => (
                <option value={d} key={d}>
                  截至 {d}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="line flex-wrap">
          {t && (
            <div className="switch" role="group" aria-label="财务图表口径">
              {(Object.keys(views) as View[]).map((key) =>
                key === 'indexed' && !t.canIndex ? null : (
                  <button
                    key={key}
                    aria-pressed={view === key}
                    className={view === key ? 'on' : ''}
                    onClick={() => show(key)}
                  >
                    {views[key]}
                  </button>
                ),
              )}
            </div>
          )}
          <Export run={exportData} text="导出财务对比" disabled={!t} />
        </div>
      </div>
      {mixed && <p className="pt-hint">企业类型不同。仅列共同口径的科目，跨行业的经营模式仍有差异。</p>}
      {peers.length === 1 && <p className="pt-hint">当前只列一家企业。可继续添加 A 股进行对比。</p>}
      {!t ? (
        <div className="empty" role="status">
          {field?.label}没有共同有效财期。请更换指标、财报口径或证券。
        </div>
      ) : (
        <Results trend={t} view={view} />
      )}
    </>
  )
}

const unitOf = (t: Trend, view: View) =>
  view === 'yoy' ? t.yoyUnit : view === 'indexed' ? '起点 = 100' : t.field.unit

function TrendChart({ trend: t, view }: { trend: Trend; view: View }) {
  const unit = unitOf(t, view)
  const option = useMemo(() => {
    const formatAxis = (x: number) => {
      const size = Math.abs(x)
      return size >= 1e4 ? fmt(x / 1e4, 1) + '万' : x.toLocaleString('en-US', { maximumFractionDigits: 4 })
    }
    return {
      animation: false,
      textStyle: { color: '#627188', fontSize: 11, fontFamily: 'Arial, Microsoft YaHei, sans-serif' },
      grid: { left: 64, right: 24, bottom: 32, top: 18 },
      tooltip: {
        trigger: 'axis',
        renderMode: 'richText',
        confine: true,
        valueFormatter: (x: unknown) =>
          number(x) ? fmt(x, 2, view === 'yoy') + (view === 'indexed' ? '' : unit) : '—',
      },
      xAxis: {
        type: 'category',
        boundaryGap: t.dates.length === 1,
        data: t.dates.map((d) => (t.frequency === 'year' ? d.slice(0, 4) : d.slice(0, 7))),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { hideOverlap: true },
      },
      yAxis: {
        type: 'value',
        scale: true,
        axisLabel: { formatter: formatAxis },
        splitLine: { lineStyle: { type: 'dashed', color: '#e1e8f3' } },
      },
      series: t.series.map((s) => ({
        type: 'line',
        name: s.data.name,
        data: s[view],
        symbol: 'circle',
        symbolSize: t.dates.length <= 12 ? 6 : 4,
        itemStyle: { color: s.color },
        lineStyle: { width: 2 },
        connectNulls: false,
        showAllSymbol: true,
      })),
    }
  }, [t, view, unit])
  if (!t.series.some((s) => s[view].some(number)))
    return <div className="empty">此区间缺少有效的上年同期基数。</div>
  return <Chart option={option} height={260} title={t.field.label + views[view] + '对比走势'} />
}

function Results({ trend: t, view }: { trend: Trend; view: View }) {
  const { open } = useDesk()
  const { series, dates, field } = t
  const late = series.filter((s) => s.latest > t.end)
  const summary: [string, (s: Trend['series'][number]) => number | null][] = [
    ['末期同比（' + t.yoyUnit + '）', (s) => s.yoy.at(-1)!],
    ['区间变动（' + t.changeUnit + '）', (s) => s.delta],
  ]
  if (!t.rate) summary.push(['复合年增长率（%）', (s) => s.cagr])
  const warnings = series.flatMap((s) =>
    dates.flatMap((d) => {
      const row = s.rows.get(d)
      const extra = row?.substitutions?.[field.key]
      const flags = [...(row?.flags ?? []), extra && '主要指标补充字段 ' + extra].filter(Boolean)
      return flags.length ? [s.data.name + ' ' + d + '　' + flags.join('。')] : []
    }),
  )
  return (
    <>
      <div className="pt-title">
        <b>
          {field.label} · {frequencies[t.frequency]}
          {view === 'yoy' ? '同比' : ''}（{unitOf(t, view)}）
        </b>
        <span>
          {t.start} 至 {t.end}　{t.complete} / {dates.length} 个共同财期
        </span>
      </div>
      {!!late.length && (
        <p className="pt-hint">
          区间外还有更新数据　{late.map((s) => s.data.name + ' ' + s.latest).join('、')}
        </p>
      )}
      {t.complete < dates.length && <p className="pt-hint">部分财期缺值，图表保留断点，表格以「—」标明。</p>}
      <TrendChart trend={t} view={view} />
      <div className="table-scroll pt-scroll">
        <table className="data-table" aria-label="财务指标原值与区间比较">
          <thead>
            <tr>
              <th scope="col" className="pin">
                原值（{field.unit}）
              </th>
              {series.map(({ data, color }) => (
                <th scope="col" key={data.code}>
                  <button
                    className="hover-link"
                    title={label(data.code) + ' · 查看财务报表'}
                    onClick={() => open(data.code, 'finance')}
                  >
                    <i className="dot" style={{ background: color }} />
                    {data.name}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {summary.map(([title, read]) => (
              <tr className="pt-metric" key={title}>
                <td className="pin">{title}</td>
                {series.map((s) => (
                  <td key={s.data.code}>{fmt(read(s), 2, true)}</td>
                ))}
              </tr>
            ))}
            {[...dates].reverse().map((d, i) => (
              <tr key={d}>
                <td className="pin">{d}</td>
                {series.map((s) => {
                  const row = s.rows.get(d)
                  const info = row?.filed ? '公告 ' + row.filed : '缺公告日期'
                  const val = s.values[dates.length - i - 1]
                  return (
                    <td key={s.data.code} title={info + (number(val) ? ' · 原值 ' + val : '')}>
                      {fmt(s.raw[dates.length - i - 1])}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="pt-foot">
        <p>
          {t.rate ? '比例用百分点、倍数用绝对差比较。' : cagrNote} {yoyNote}
          {!t.rate && !t.canIndex && ' 存在非正起点，未生成相对走势。'}
        </p>
        <p>数据按人民币合并报表列示，历史数据可能有重述。点击表头公司名查单家公司财报。</p>
        <div className="line flex-wrap">
          东方财富
          {series.map(({ data }) => (
            <a key={data.code} href={data.url} target="_blank" rel="noreferrer">
              {data.name} <ExternalLink size={11} />
            </a>
          ))}
        </div>
        {!!warnings.length && (
          <details>
            <summary>报表核对提示（{warnings.length}）</summary>
            {warnings.map((note, i) => (
              <p key={i}>{note}</p>
            ))}
          </details>
        )}
      </div>
    </>
  )
}
