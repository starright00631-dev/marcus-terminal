import { useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, NotebookPen, RefreshCw, Search } from 'lucide-react'
import { exportBook, useData } from './api'
import { Export, GroupMenu } from './Common'
import { dayTime, isCN, isoDay, label } from './model'
import { useDesk } from './workspace'
import './watchfeed.css'

type Filing = { date: string; id: string; title: string; kind: string; url: string }
type Listing = { rows: Filing[]; source: string; more: boolean }
type Item = Filing & {
  code: string
  name: string
  source: string
  saved: boolean
  fetched: string
  stale: boolean
}

const batchSize = 8
function useIssuer(code?: string) {
  return useData<Listing>(code ? '/api/filings?code=' + encodeURIComponent(code) : null)
}

// Keep one shared cache subscription per active stock. Empty slots do no I/O.
// The fixed bound keeps hooks in a stable order even when a group is edited.
export function useBatch(codes: string[]) {
  const queries = [
    useIssuer(codes[0]),
    useIssuer(codes[1]),
    useIssuer(codes[2]),
    useIssuer(codes[3]),
    useIssuer(codes[4]),
    useIssuer(codes[5]),
    useIssuer(codes[6]),
    useIssuer(codes[7]),
  ]
  return queries.slice(0, codes.length)
}

export function WatchFeed() {
  const { group, page } = useDesk()
  const codes = group.codes.filter(isCN)
  return (
    <section className="panel wf-feed">
      <div className="panel-head">
        <h2>
          自选公告 <span>{codes.length} 家 A 股</span>
        </h2>
        <GroupMenu />
      </div>
      {codes.length ? (
        <FeedList key={group.id} codes={codes} />
      ) : (
        <div className="wf-empty">
          <p>当前分组还没有 A 股。加入自选后，这里会汇总每家公司的最新公告。</p>
          <button className="btn" onClick={() => page('screen')}>
            市场选股
          </button>
        </div>
      )}
    </section>
  )
}

function FeedList({ codes }: { codes: string[] }) {
  const { name, group, open, editNote, desk } = useDesk()
  const [batch, setBatch] = useState(0)
  const [keyword, find] = useState('')
  const [kind, setKind] = useState('')
  const [days, setDays] = useState(0)
  const [unrecorded, filterSaved] = useState(false)
  const [issuer, choose] = useState('')
  const [limit, setLimit] = useState(40)
  const idx = Math.min(batch, Math.floor((codes.length - 1) / batchSize))
  const current = codes.slice(idx * batchSize, (idx + 1) * batchSize)
  const resources = useBatch(current)
  const loading = resources.some((r) => r.loading)
  const errors = current.filter((_, i) => resources[i].error && !resources[i].data)
  const stale = current.filter(
    (_, i) => resources[i].data && (resources[i].meta?.stale || resources[i].error),
  )
  const oldest = resources.flatMap((r) => (r.meta?.fetched ? [r.meta.fetched] : [])).sort()[0]
  const active = issuer && current.includes(issuer) ? issuer : ''
  const all: Item[] = resources.flatMap(({ data, meta, error }, i) => {
    if (!data || !meta) return []
    const code = current[i]
    const notes = desk.notes.filter((n) => n.code === code)
    return data.rows.map((row) => ({
      ...row,
      code,
      name: name(code),
      source: data.source,
      saved: notes.some((n) => n.text.includes(row.url)),
      fetched: meta.fetched,
      stale: meta.stale || !!error,
    }))
  })
  const q = keyword.trim().toLowerCase()
  const from = days ? isoDay(1 - days) : ''
  const items = all
    .filter(
      (r) =>
        (!q || (r.title + ' ' + r.name + ' ' + r.code).toLowerCase().includes(q)) &&
        (!kind || kind === r.kind) &&
        (!active || active === r.code) &&
        r.date >= from &&
        (!unrecorded || !r.saved),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || a.code.localeCompare(b.code) || b.id.localeCompare(a.id))
  function move(n: number) {
    setBatch(n)
    setLimit(40)
    choose('')
    setKind('')
  }
  function clear() {
    setLimit(40)
    choose('')
    setKind('')
    find('')
    setDays(0)
    filterSaved(false)
  }
  function save() {
    return exportBook('自选公告-' + group.name + '-' + isoDay(), [
      {
        name: '自选公告',
        rows: [
          [
            '代码',
            '名称',
            '公告日',
            '标题分类',
            '标题',
            '来源',
            '原文链接',
            '已记笔记',
            '获取时间',
            '使用过期缓存',
          ],
          ...items.map((row) => [
            row.code,
            row.name,
            row.date,
            row.kind,
            row.title,
            row.source,
            row.url,
            row.saved ? '是' : '否',
            row.fetched,
            row.stale ? '是' : '否',
          ]),
        ],
      },
    ])
  }
  function clip(r: Item) {
    editNote(r.code, r.date + ' ' + r.name + ' 《' + r.title + '》\n' + r.source + ' ' + r.url)
  }
  return (
    <>
      <div className="wf-bar">
        <label className="wf-query">
          <Search size={15} />
          <input
            type="search"
            placeholder="查本批标题、公司或代码"
            aria-label="查自选公告"
            value={keyword}
            maxLength={100}
            onChange={(e) => find(e.target.value)}
          />
        </label>
        <select aria-label="自选公告公司" value={active} onChange={(e) => choose(e.target.value)}>
          <option value="">本批全部公司</option>
          {current.map((c) => (
            <option key={c} value={c}>
              {name(c)}
            </option>
          ))}
        </select>
        <select aria-label="自选公告类型" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">全部类型</option>
          {[...new Set([kind, ...all.map((r) => r.kind)])]
            .filter(Boolean)
            .sort((a, b) => a.localeCompare(b, 'zh-CN'))
            .map((k) => (
              <option key={k}>{k}</option>
            ))}
        </select>
        <select aria-label="公告日期范围" value={days} onChange={(e) => setDays(+e.target.value)}>
          <option value={0}>不限日期</option>
          {[7, 30, 90].map((d) => (
            <option key={d} value={d}>
              近 {d} 天
            </option>
          ))}
        </select>
        <label className="wf-check">
          <input type="checkbox" checked={unrecorded} onChange={(e) => filterSaved(e.target.checked)} />
          仅未记录
        </label>
        <div className="wf-actions">
          <button
            className="btn small"
            disabled={loading}
            aria-label="刷新本批公告"
            title="刷新本批公告"
            onClick={() => resources.forEach((r) => r.refresh())}
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
          <Export run={save} disabled={!items.length || loading} text="导出筛选结果" />
        </div>
      </div>
      <div className="wf-meta">
        <span role="status">
          {loading ? '正在加载… ' : ''}已取 {resources.filter((r) => r.data).length}/{current.length}{' '}
          家，每家最多 30 条。匹配 {items.length} 条
          {oldest ? <span className="wf-stamp">。最早获取于 {dayTime(oldest)}</span> : null}
        </span>
        {codes.length > batchSize && (
          <div className="wf-pager">
            <button
              className="btn small"
              aria-label="上一批公司"
              onClick={() => move(idx - 1)}
              disabled={idx === 0}
            >
              <ChevronLeft size={14} />
            </button>
            <span>
              公司 {idx * batchSize + 1}–{idx * batchSize + current.length} / {codes.length}
            </span>
            <button
              className="btn small"
              aria-label="下一批公司"
              onClick={() => move(idx + 1)}
              disabled={(idx + 1) * batchSize >= codes.length}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
      {(errors.length > 0 || stale.length > 0) && (
        <div className="wf-issue" role="status">
          {errors.length > 0 && (
            <span>未取得{errors.map((c) => name(c)).join('、')}的公告。请稍后刷新。</span>
          )}
          {stale.length > 0 && <span>{stale.map((c) => name(c)).join('、')}更新失败，暂用缓存。</span>}
        </div>
      )}
      {items.slice(0, limit).map((r) => (
        <div className="wf-item" key={r.code + ':' + r.id}>
          <time dateTime={r.date}>{r.date}</time>
          <button
            type="button"
            className="wf-stock"
            onClick={() => open(r.code, 'reports')}
            title={'打开' + r.name + '公告与研报'}
          >
            {r.name}
            <small>{label(r.code)}</small>
          </button>
          <span className="wf-type">{r.kind}</span>
          <a
            href={r.url}
            target="_blank"
            rel="noopener noreferrer"
            title={r.title + ' · ' + r.source}
            className="wf-title"
          >
            {r.title}
            <ArrowUpRight size={14} />
          </a>
          <span className="wf-source" title={r.fetched}>
            {r.source}
            {r.stale ? '（缓存）' : ''}
          </span>
          <button
            type="button"
            className="wf-clip"
            onClick={() => clip(r)}
            title={'为' + r.name + '记录这份公告'}
          >
            <NotebookPen size={14} />
            {r.saved ? '再记一条' : '记笔记'}
          </button>
        </div>
      ))}
      {!loading && !items.length && errors.length !== current.length && (
        <div className="wf-empty">
          <p>本批近期公告中没有匹配项。查更早的公告可打开公司页搜索。</p>
          {keyword || active || days || kind || unrecorded ? (
            <button className="btn" onClick={clear}>
              清除筛选
            </button>
          ) : null}
        </div>
      )}
      {items.length > limit && (
        <button type="button" className="wf-more" onClick={() => setLimit(limit + 40)}>
          再看 {Math.min(items.length - limit, 40)} 条
        </button>
      )}
    </>
  )
}
