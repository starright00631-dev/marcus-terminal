import { useState } from 'react'
import { CalendarDays, ExternalLink, NotebookPen } from 'lucide-react'
import { download, exportBook, useData } from './api'
import type { Meta, Sheet } from './api'
import { Dialog, Export, GroupMenu, Load, Refresh } from './Common'
import { fmt, isCN, isCode, isoDay, label, number } from './model'
import type { Holding } from './model'
import { useDesk } from './workspace'
import './calendar.css'

type Day = string | null
type Base = {
  code: string
  name: string
  period: string
  title: string
  status: string
  warning: string
  url: string | null
  reference: string
}
type Distribution = Base & {
  kind: 'distribution'
  summary: string
  scope: string
  implemented: boolean
  noPayment: boolean
  board: Day
  shareholder: Day
  notice: Day
  record: Day
  ex: Day
  pay: Day
  cash10: number | null
  stock10: number | null
  transfer10: number | null
  eligibleEstimate: boolean
}
type Earnings = Base & {
  kind: 'earnings'
  published: boolean
  first: Day
  change1: Day
  change2: Day
  change3: Day
  scheduled: Day
  actual: Day
}
export type CalendarRow = Distribution | Earnings
export type CalendarData = {
  rows: CalendarRow[]
  codes: string[]
  warnings: string[]
  source: string
  since: string
}
type EventItem = { date: string; label: string; code: string; name: string; row: CalendarRow }
type View = 'next' | 'plans' | 'reports'
type Positions = Record<string, Holding>

const calendarNote = '分配金额按每 10 股列示。预案可能调整，实施方案以公告为准。披露预约可改期。'
const estimateNote =
  '税前试算 = 当前持股 × 每 10 股含税派现金额 ÷ 10。仅估算登记日尚未过去的明确实施方案。实际权益取决于登记日持股。'
const missingNote =
  '日期均按来源列示。董事会预案和股东会决议列出公告日期，会议本身可能早于公告。缺失项目留空。'
const tabs = { next: '接下来', plans: '分红送转', reports: '财报预约' }
const todayLabel = (day: string, today: string) => (day === today ? '今天' : day)
const precise = (value?: number | null) =>
  number(value) ? value.toLocaleString('en-US', { maximumFractionDigits: 12 }) : '—'
const isPayment = (r: CalendarRow): r is Distribution => r.kind === 'distribution'
const isReport = (r: CalendarRow): r is Earnings => r.kind === 'earnings'
const changed = (r: Earnings) =>
  Boolean(r.change1 || r.change2 || r.change3 || (r.first && r.scheduled && r.first !== r.scheduled))
const pending = (r: Distribution) => !r.implemented && !r.noPayment
const source = (r: CalendarRow) => r.url || r.reference

export function calendarPath(codes: string[]): string | null {
  const keys = [...new Set(codes.filter((c) => isCN(c) && isCode(c)))].sort()
  return keys.length && keys.length <= 120 ? '/api/calendar?codes=' + keys.join(',') : null
}

export function calendarEvents(rows: CalendarRow[], today: string = isoDay()): EventItem[] {
  const events: EventItem[] = []
  for (const row of rows) {
    // Conflicting dates or uncertain applicability belong in the detail tables.
    if (row.warning) continue
    const add = (date: Day, label: string) => {
      if (date && date >= today) events.push({ date, label, code: row.code, name: row.name, row })
    }
    if (row.kind === 'earnings') {
      if (!row.published && !row.actual) add(row.scheduled, '预约披露')
    } else if (row.implemented && !row.noPayment) {
      add(row.record, '股权登记')
      add(row.ex, '除权除息')
      if (number(row.cash10) && row.cash10 > 0) add(row.pay, '现金派发')
    }
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code))
}

// Estimate once per distribution. A past record date cannot be valued from
// today's shares. No payout, record date or exchange currency is imputed.
export function cashEstimate(row: Distribution, position: Holding | undefined, today: string, stale = false) {
  if (
    stale ||
    !row.eligibleEstimate ||
    !row.implemented ||
    !row.notice ||
    row.notice > (row.record || today) ||
    row.noPayment ||
    row.warning ||
    !number(row.cash10) ||
    row.cash10 <= 0 ||
    !row.record ||
    row.record < today ||
    !row.pay ||
    row.pay < row.record ||
    !row.ex ||
    row.ex < row.record ||
    !position ||
    position.currency !== 'CNY' ||
    !Number.isSafeInteger(position.shares) ||
    position.shares <= 0
  )
    return null
  const result = (position.shares * row.cash10) / 10
  return Number.isFinite(result) ? result : null
}

function dates(r: CalendarRow): [string, Day][] {
  if (r.kind === 'distribution')
    return [
      ['董事会预案公告', r.board],
      ['股东会决议公告', r.shareholder],
      [r.implemented ? '实施公告' : '方案公告', r.notice],
      ['股权登记日', r.record],
      ['除权除息日', r.ex],
      ['现金派发日', r.pay],
    ]
  return [
    ['首次预约', r.first],
    ['第一次改期', r.change1],
    ['第二次改期', r.change2],
    ['第三次改期', r.change3],
    ['最新预约', r.scheduled],
    ['实际披露', r.actual],
  ]
}

function description(r: CalendarRow) {
  const plan = r.kind === 'distribution' ? r.summary : ''
  const datesPresent = dates(r)
    .filter(([, day]) => !!day)
    .map(([title, day]) => title + ' ' + day)
  return [r.name + ' ' + label(r.code), r.title, r.status, plan, ...datesPresent, r.warning]
    .filter(Boolean)
    .join(' · ')
}

function exportData(d: CalendarData, positions: Positions, today: string, meta?: Meta): Sheet[] {
  const plans = d.rows.filter(isPayment)
  const appointments = d.rows.filter(isReport)
  const events = calendarEvents(d.rows, today)
  const sheets: Sheet[] = []
  if (events.length)
    sheets.push({
      name: '未来日程',
      rows: [
        ['日期', '事项', '证券代码', '名称', '报告期', '进度', '方案或财报', '核对链接', '提示'],
        ...events.map((e) => [
          e.date,
          e.label,
          label(e.code),
          e.name,
          e.row.period,
          e.row.status,
          isPayment(e.row) ? e.row.summary : e.row.title,
          source(e.row),
          e.row.warning,
        ]),
      ],
    })
  if (plans.length)
    sheets.push({
      name: '分红送转',
      rows: [
        [
          '证券代码',
          '名称',
          '资料对应报告期',
          '进度',
          '原方案摘要',
          '分配对象',
          '董事会预案公告',
          '股东会决议公告',
          '方案公告',
          '登记日',
          '除权除息日',
          '派现日',
          '含税派现（元/10 股）',
          '送红股（股/10 股）',
          '转增（股/10 股）',
          '参与试算的当前股数',
          '本次税前试算（元）',
          '核对链接',
          '提示',
        ],
        ...plans.map((r) => {
          const amount = cashEstimate(r, positions[r.code], today, meta?.stale)
          return [
            label(r.code),
            r.name,
            r.period,
            r.status,
            r.summary,
            r.scope,
            r.board,
            r.shareholder,
            r.notice,
            r.record,
            r.ex,
            r.pay,
            r.cash10,
            r.stock10,
            r.transfer10,
            amount === null ? null : positions[r.code].shares,
            amount,
            source(r),
            r.warning,
          ]
        }),
      ],
    })
  if (appointments.length)
    sheets.push({
      name: '财报预约',
      rows: [
        [
          '证券代码',
          '名称',
          '报告期',
          '报告',
          '状态',
          '首次预约',
          '第一次改期',
          '第二次改期',
          '第三次改期',
          '最新预约',
          '实际披露',
          '核对链接',
          '提示',
        ],
        ...appointments.map((r) => [
          label(r.code),
          r.name,
          r.period,
          r.title,
          r.status,
          r.first,
          r.change1,
          r.change2,
          r.change3,
          r.scheduled,
          r.actual,
          source(r),
          r.warning,
        ]),
      ],
    })
  sheets.push({
    name: '来源与口径',
    rows: [
      ['项目', '内容'],
      ['数据来源', d.source],
      ['获取时间', meta?.fetched || ''],
      ['日期基准（北京时间）', today],
      ['报告期起点', d.since],
      ['记录范围', '当前证券范围的全部已加载资料，不受界面筛选影响。'],
      ['证券', d.codes.join('、')],
      ['口径', calendarNote],
      ['试算', estimateNote],
      ['日期', missingNote],
      ['状态', meta?.stale ? '旧缓存，未试算现金' : d.warnings.length ? '部分资料缺失' : '读取成功'],
      ...d.warnings.map((s) => ['提示', s]),
    ],
  })
  return sheets
}

// RFC 5545 TEXT escaping, CRLF and folding at 75 UTF-8 octets.
function icsLine(line: string) {
  const encode = new TextEncoder()
  let out = '',
    length = 0
  for (const char of line) {
    const bytes = encode.encode(char).length
    if (length + bytes > 75) {
      out += '\r\n '
      length = 1
    }
    out += char
    length += bytes
  }
  return out
}
function icsText(text: string) {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\r\n?|\n/g, '\\n')
    .replace(/[,;]/g, '\\$&')
}
export function calendarFile(events: EventItem[], now = new Date()) {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Marcus//A-share calendar//ZH',
    'CALSCALE:GREGORIAN',
  ]
  for (const e of events) {
    const { row: r } = e
    const tag = { 股权登记: 'record', 除权除息: 'ex', 现金派发: 'pay', 预约披露: 'report' }[e.label]
    const uid = [e.code, r.period, tag, isPayment(r) ? r.record || r.notice : ''].filter(Boolean).join('-')
    lines.push(
      'BEGIN:VEVENT',
      'UID:' + uid + '@marcus.local',
      'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + e.date.replace(/-/g, ''),
      'SUMMARY:' + icsText(e.name + ' ' + e.label + ' · ' + r.title),
      'DESCRIPTION:' + icsText(description(r) + '\n请核对最新公告。'),
      'URL:' + source(r),
      'STATUS:' + (isReport(r) ? 'TENTATIVE' : 'CONFIRMED'),
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
    )
  }
  lines.push('END:VCALENDAR')
  return lines.map(icsLine).join('\r\n') + '\r\n'
}

function ShowItem({
  r,
  close,
  stale,
  today,
}: {
  r: CalendarRow
  close: () => void
  stale: boolean
  today: string
}) {
  const { open, editNote, desk } = useDesk()
  const position = desk.positions[r.code]
  const cash = isPayment(r) ? cashEstimate(r, position, today, stale) : null
  const pendingReport = isReport(r) && !r.published && r.scheduled && r.scheduled < today
  return (
    <Dialog title={r.name + ' · ' + r.title} close={close}>
      <div className="ac-detail">
        <p>
          <b>{r.status}</b>
          {isPayment(r) && '　' + (r.summary || '无方案摘要')}
        </p>
        {isPayment(r) && !r.noPayment && (
          <>
            <p>分配对象　{r.scope || '待核对'}</p>
            <dl className="ac-amounts">
              <div>
                <dt>每 10 股含税派现</dt>
                <dd>{number(r.cash10) ? precise(r.cash10) + ' 元' : '—'}</dd>
              </div>
              <div>
                <dt>送红股</dt>
                <dd>{number(r.stock10) ? precise(r.stock10) + ' 股' : '—'}</dd>
              </div>
              <div>
                <dt>转增</dt>
                <dd>{number(r.transfer10) ? precise(r.transfer10) + ' 股' : '—'}</dd>
              </div>
            </dl>
            {number(cash) && (
              <p className="ac-sum">
                当前 {precise(position.shares)} 股 × {precise(r.cash10)} ÷ 10，税前约 {fmt(cash)} 元
              </p>
            )}
            {r.record && r.record < today && (
              <p className="muted">登记日已过，无法从今日持股判断当时的权益。</p>
            )}
            {!r.implemented && <p className="warning">尚无实施方案，暂不试算。</p>}
          </>
        )}
        <dl className="ac-dates">
          {dates(r).map(([key, day]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd className={day && day === today ? 'ac-today' : ''}>{day || '—'}</dd>
            </div>
          ))}
        </dl>
        {isPayment(r) ? <small>{missingNote}</small> : <small>预约可能继续变更，请以实际披露为准。</small>}
        {(r.warning || pendingReport) && (
          <p className="warning">
            {r.warning || (pendingReport ? '预约日已过，来源尚未提供实际披露日期。' : '')}
          </p>
        )}
        <div className="line flex-wrap">
          {r.url && (
            <a className="link" href={r.url} target="_blank" rel="noreferrer">
              打开公告
              <ExternalLink size={13} />
            </a>
          )}
          <a className="link" href={r.reference} target="_blank" rel="noreferrer">
            来源数据
            <ExternalLink size={13} />
          </a>
        </div>
      </div>
      <div className="actions">
        <button
          className="btn"
          onClick={() => {
            close()
            editNote(r.code, description(r) + '\n' + source(r))
          }}
        >
          <NotebookPen size={14} />
          写入笔记
        </button>
        <button
          className="btn primary"
          onClick={() => {
            close()
            open(r.code, 'reports')
          }}
        >
          查看公司公告
        </button>
      </div>
    </Dialog>
  )
}

function Security({ r }: { r: Base }) {
  const { open } = useDesk()
  return (
    <td className="pin">
      <button className="security" onClick={() => open(r.code)}>
        {r.name}
        <small>{label(r.code)}</small>
      </button>
    </td>
  )
}

function Reference({ row, show }: { row: CalendarRow; show: () => void }) {
  return (
    <td className="ac-ref">
      <button className="link" onClick={show}>
        明细
      </button>
      <a className="link" href={source(row)} target="_blank" rel="noreferrer">
        {row.url ? '公告' : '来源'}
        <ExternalLink size={12} />
      </a>
    </td>
  )
}

function List({ data, meta, today }: { data: CalendarData; meta?: Meta; today: string }) {
  const { desk, name } = useDesk()
  const [query, search] = useState('')
  const [view, choose] = useState<View>('next')
  const [stage, change] = useState('nonempty')
  const [when, limitDays] = useState(0)
  const [subset, filter] = useState('all')
  const [limit, more] = useState(40)
  const [selected, inspect] = useState<CalendarRow>()
  const stale = !!meta?.stale
  const term = query.trim().toLowerCase()
  const rows = data.rows.filter(
    (r) => !term || [r.name, r.code, r.title, r.period, label(r.code)].join(' ').toLowerCase().includes(term),
  )
  const allEvents = calendarEvents(rows, today)
  const events = allEvents.filter((e) => !when || e.date <= isoDay(when))
  const allPlans = rows.filter(isPayment)
  const approvals = allPlans.filter(pending)
  const reports = rows.filter(isReport)
  const plans = allPlans
    .filter(
      (r) =>
        stage === 'all' ||
        (stage === 'nonempty' ? !r.noPayment : stage === 'implemented' ? r.implemented : pending(r)),
    )
    .sort((a, b) => (b.notice || b.period).localeCompare(a.notice || a.period))
  const appointments = reports
    .filter(
      (r) =>
        subset === 'all' ||
        (subset === 'changed' ? changed(r) : subset === 'booked' ? !r.published : r.published),
    )
    .sort((a, b) =>
      a.published === b.published
        ? a.published
          ? (b.actual || b.period).localeCompare(a.actual || a.period)
          : (a.scheduled || '9999').localeCompare(b.scheduled || '9999')
        : Number(a.published) - Number(b.published),
    )
  const booked = reports.filter((r) => !r.warning && !r.published && r.scheduled && r.scheduled >= today)
  const income = allPlans.map((r) => cashEstimate(r, desk.positions[r.code], today, stale)).filter(number)
  const missing = data.codes.filter((c) => !data.rows.some((r) => r.code === c))
  const missingReports = data.codes.filter((c) => !data.rows.some((r) => r.code === c && isReport(r)))
  const missingPlans = data.codes.filter((c) => !data.rows.some((r) => r.code === c && isPayment(r)))
  const checks = allPlans.filter((r) => !r.noPayment && r.warning).length
  const count = { next: events.length, plans: plans.length, reports: appointments.length }
  const concise = (codes: string[]) =>
    codes.slice(0, 6).map(name).join('、') + (codes.length > 6 ? ' 等 ' + codes.length + ' 家' : '')
  const headers = {
    next: ['证券', '日期', '事项', '报告与方案', '进度', '核对'],
    plans: [
      '证券',
      '财期 / 方案公告',
      '分配方案',
      '股权登记',
      '除权除息',
      '派现日',
      '税前试算（元）',
      '核对',
    ],
    reports: ['证券', '报告', '首次预约', '最新预约', '实际披露', '状态', '核对'],
  }
  const clear = () => {
    search('')
    filter('all')
    change('nonempty')
    limitDays(0)
    more(40)
  }
  return (
    <>
      {!!data.warnings.length && (
        <div role="status" className="caution">
          {data.warnings.join('。')}
        </div>
      )}
      {(missingPlans.length > 0 || missingReports.length > 0) && (
        <details className="ac-coverage">
          <summary>
            {missing.length ? '未返回资料 ' + missing.length + ' 家' : '部分资料缺失'} · 查看范围
          </summary>
          {!!missingPlans.length && <p>未返回分红记录　{concise(missingPlans)}</p>}
          {!!missingReports.length && <p>未返回财报预约　{concise(missingReports)}</p>}
        </details>
      )}
      <div className="ac-summary">
        <button
          onClick={() => {
            choose('next')
            limitDays(0)
            more(40)
          }}
        >
          <small>下个事项</small>
          <strong>{allEvents[0]?.date || '—'}</strong>
          <span>{allEvents.length ? allEvents[0].name + ' · ' + allEvents[0].label : '暂无已排期事项'}</span>
        </button>
        <button
          onClick={() => {
            choose('plans')
            change('pending')
            more(40)
          }}
        >
          <small>预案及其他进度</small>
          <strong>{approvals.length} 项</strong>
          <span>{checks ? '分红记录中有 ' + checks + ' 项待核对' : '未计入现金试算'}</span>
        </button>
        <button
          onClick={() => {
            choose('reports')
            filter('booked')
            more(40)
          }}
        >
          <small>待披露财报</small>
          <strong>{booked.length} 份</strong>
          <span>已改期 {booked.filter(changed).length} 份</span>
        </button>
        <button
          onClick={() => {
            choose('plans')
            change('implemented')
            more(40)
          }}
        >
          <small>按当前持股试算 · 税前</small>
          <strong>{income.length ? fmt(income.reduce((a, b) => a + b, 0)) + ' 元' : '—'}</strong>
          <span>{income.length ? income.length + ' 个实施方案' : '暂无可试算方案'}</span>
        </button>
      </div>
      <div className="ac-filter">
        <div className="ranges">
          {(Object.keys(tabs) as View[]).map((k) => (
            <button
              key={k}
              onClick={() => {
                choose(k)
                more(40)
              }}
              className={view === k ? 'on' : ''}
              aria-pressed={view === k}
            >
              {tabs[k]} {count[k]}
            </button>
          ))}
        </div>
        <div className="line flex-wrap">
          {view === 'next' ? (
            <select
              className="field"
              aria-label="日程范围"
              value={when}
              onChange={(e) => {
                limitDays(+e.target.value)
                more(40)
              }}
            >
              <option value={0}>全部未来日程</option>
              {[30, 90, 180].map((d) => (
                <option key={d} value={d}>
                  未来 {d} 天
                </option>
              ))}
            </select>
          ) : view === 'plans' ? (
            <select
              className="field"
              aria-label="分红进度"
              value={stage}
              onChange={(e) => {
                change(e.target.value)
                more(40)
              }}
            >
              <option value="nonempty">有分配或送转</option>
              <option value="implemented">实施方案</option>
              <option value="pending">预案及其他</option>
              <option value="all">全部含不分配</option>
            </select>
          ) : (
            <select
              className="field"
              aria-label="披露进度"
              value={subset}
              onChange={(e) => {
                filter(e.target.value)
                more(40)
              }}
            >
              <option value="all">全部财报</option>
              <option value="booked">未披露</option>
              <option value="changed">曾经改期</option>
              <option value="reported">已披露</option>
            </select>
          )}
          <input
            type="search"
            className="field"
            aria-label="检索公司日程"
            placeholder="代码、名称或报告期"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              more(40)
            }}
          />
          {view === 'next' && (
            <button
              className="btn"
              disabled={!events.length || stale}
              title="下载所选未来日程文件，导入后不会自动更新"
              onClick={() =>
                download(
                  '公司日历-' + today + '.ics',
                  new Blob([calendarFile(events)], { type: 'text/calendar;charset=utf-8' }),
                )
              }
            >
              <CalendarDays size={14} />
              日历文件
            </button>
          )}
        </div>
      </div>

      {count[view] ? (
        <div className="table-scroll ac-table" key={view}>
          <table className="data-table">
            <thead>
              <tr>
                {headers[view].map((h, i) => (
                  <th className={i === 0 ? 'pin' : ''} key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view === 'next' &&
                events.slice(0, limit).map(({ row: r, date, label: event }, i) => (
                  <tr key={i}>
                    <Security r={r} />
                    <td className={date === today ? 'ac-today' : ''}>{todayLabel(date, today)}</td>
                    <td>
                      <button className="link" onClick={() => inspect(r)}>
                        {event}
                      </button>
                    </td>
                    <td>
                      {r.title}
                      {isPayment(r) && <small>{r.summary}</small>}
                    </td>
                    <td>
                      {r.status}
                      {isReport(r) && changed(r) && (
                        <small className="warning">已改期 · 首次 {r.first || '—'}</small>
                      )}
                      {r.warning && <small className="warning">请核对</small>}
                    </td>
                    <Reference row={r} show={() => inspect(r)} />
                  </tr>
                ))}
              {view === 'plans' &&
                plans.slice(0, limit).map((r, i) => {
                  const cash = cashEstimate(r, desk.positions[r.code], today, stale)
                  return (
                    <tr key={i}>
                      <Security r={r} />
                      <td>
                        {r.title}
                        <small>{r.notice || '—'}</small>
                      </td>
                      <td>
                        <button className="link" onClick={() => inspect(r)}>
                          {r.summary || '查看方案'}
                        </button>
                        <small className={pending(r) || r.warning ? 'warning' : ''}>
                          {r.status}
                          {r.warning && ' · 待核对'}
                        </small>
                      </td>
                      <td>{r.record || '—'}</td>
                      <td>{r.ex || '—'}</td>
                      <td>{r.pay || '—'}</td>
                      <td>
                        {fmt(cash)}
                        {number(cash) && <small>{precise(desk.positions[r.code].shares)} 股</small>}
                      </td>
                      <Reference row={r} show={() => inspect(r)} />
                    </tr>
                  )
                })}
              {view === 'reports' &&
                appointments.slice(0, limit).map((r, i) => (
                  <tr key={i}>
                    <Security r={r} />
                    <td>
                      <button className="link" onClick={() => inspect(r)}>
                        {r.title}
                      </button>
                    </td>
                    <td>{r.first || '—'}</td>
                    <td>
                      {r.scheduled || '—'}
                      {changed(r) && <small className="warning">曾改期</small>}
                    </td>
                    <td>{r.actual || '—'}</td>
                    <td>
                      {r.status}
                      {((!r.published && r.scheduled && r.scheduled < today) || r.warning) && (
                        <small className="warning">待核对</small>
                      )}
                    </td>
                    <Reference row={r} show={() => inspect(r)} />
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty flex-wrap">
          {view === 'next' ? '所选范围暂无未来日程。' : '所选条件没有记录。'}
          {query || when || stage !== 'nonempty' || subset !== 'all' ? (
            <button className="link" onClick={clear}>
              清除筛选
            </button>
          ) : (
            <button
              className="link"
              onClick={() => {
                choose('plans')
                change('all')
              }}
            >
              查看历史分配
            </button>
          )}
        </div>
      )}
      {limit < count[view] && (
        <div className="info-line">
          <span>
            已显示 {limit} / {count[view]}
          </span>
          <button className="btn small" onClick={() => more(limit + 60)}>
            查看更多
          </button>
        </div>
      )}
      <div className="ac-footer">
        <p>
          {data.source}　报告期自 {data.since} 起 ·{' '}
          {meta?.fetched ? '获取于 ' + meta.fetched.slice(0, 19).replace('T', ' ') + ' 北京时间' : ''}
        </p>
        <p>
          {calendarNote}
          {estimateNote}
        </p>
        <p>
          待核对的记录不列入日程。Excel
          包括已载入的全部记录。日历文件仅含筛选出的未来事项，导入后不会自动更新。
        </p>
      </div>
      {selected && <ShowItem r={selected} close={() => inspect(undefined)} stale={stale} today={today} />}
    </>
  )
}

export function Calendar({ code }: { code?: string }) {
  const { desk, group } = useDesk()
  const [holdings, showHoldings] = useState(false)
  const codes = code ? [code] : holdings ? Object.keys(desk.positions) : group.codes
  const path = calendarPath(codes)
  const resource = useData<CalendarData>(path, 3600000)
  const { data, meta } = resource
  const today = isoDay()
  const total = codes.filter(isCN).length
  return (
    <section className="panel ac-calendar">
      <div className="panel-head flex-wrap">
        <div className="line flex-wrap">
          <h2>分红与财报日历</h2>
          {!code && (
            <>
              <div className="switch">
                <button className={!holdings ? 'on' : ''} onClick={() => showHoldings(false)}>
                  自选
                </button>
                <button className={holdings ? 'on' : ''} onClick={() => showHoldings(true)}>
                  持仓
                </button>
              </div>
              {!holdings && <GroupMenu />}
              <small>{total} 只 A 股</small>
            </>
          )}
        </div>
        <div className="line">
          <Refresh r={resource} text="刷新" />
          <Export
            disabled={!data?.rows.length}
            run={() => exportBook('公司日历-' + today, exportData(data!, desk.positions, today, meta))}
          />
        </div>
      </div>
      {path ? (
        <>
          <Load r={resource} empty="正在读取公司日程…" />
          {data && <List key={path} data={data} meta={meta} today={today} />}
        </>
      ) : (
        <div className="empty">当前范围没有可查询的 A 股。日历支持沪深北 A 股。</div>
      )}
    </section>
  )
}
