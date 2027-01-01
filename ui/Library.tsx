import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FilePlus2,
  LibraryBig,
  NotebookPen,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { download, exportBook, json, message } from './api'
import { Dialog, Export } from './Common'
import { directSymbol, isoDay, label, ranked } from './model'
import { useDesk } from './workspace'
import './library.css'

type Book = {
  id: string
  title: string
  code: string
  date: string
  source: string
  url: string
  kind: 'text' | 'pdf'
  pageCount: number
  sha256: string
  limited: boolean
  created: string
  engine: string
  chars: number
}
type Hit = Book & { page: number; hitPages: number; snippet: string }
type Document = Book & { pages: string[] }
type Listing = { rows: Hit[]; total: number }
type Added = Book & { duplicate: boolean }
const fold = (s: string) => s.replace(/\s+/g, '').toUpperCase()
const unit = (b: Book) => (b.kind === 'pdf' ? '页' : '节')
const fingerprint = (b: Book) => b.sha256.slice(0, 12)

function exportText(book: Document) {
  const fields = [
    book.title,
    [label(book.code), book.date, book.source].filter(Boolean).join('　'),
    book.url,
    'SHA-256　' + book.sha256,
    book.kind === 'pdf' ? 'PDF 提取文字，表格、数字和页序请核对原件。' : '文字按章节排列。',
    book.limited ? '仅保存了部分文字，内容可能不完整。' : '',
  ].filter(Boolean)
  const sections = book.pages.map((text, i) => '【第 ' + (i + 1) + ' ' + unit(book) + '】\n' + text)
  download(
    'Marcus-' + label(book.code) + '-' + book.date + '-' + fingerprint(book) + '.txt',
    new Blob(['\ufeff', fields.join('\n'), '\n\n', sections.join('\n\n')], {
      type: 'text/plain;charset=utf-8',
    }),
  )
}

function exportIndex(rows: Hit[], query: string) {
  return exportBook('资料目录-' + isoDay(), [
    {
      name: '资料目录',
      rows: [
        [
          '证券',
          '报告日期',
          '标题',
          '机构或作者',
          '格式',
          '页或节数',
          '仅部分文字',
          '搜索词',
          '首个匹配页或节',
          '匹配页或节数',
          '摘录',
          '原文链接',
          '导入时间',
          'SHA-256',
        ],
        ...rows.map((b) => [
          label(b.code),
          b.date,
          b.title,
          b.source,
          b.kind.toUpperCase(),
          b.pageCount,
          b.limited ? '是' : '否',
          query,
          b.hitPages ? b.page : null,
          query ? b.hitPages : null,
          b.snippet,
          b.url,
          b.created,
          b.sha256,
        ]),
      ],
    },
  ])
}

// The library returns raw, private responses. Never put page text in the
// global cache used by quote and filings panels.
function useLocal<T>(path: string, revision: number): { data?: T; error?: string } {
  const key = revision + ' ' + path
  const [response, set] = useState<{ key: string; data?: T; error?: string }>()
  useEffect(() => {
    let active = true
    json<T>(path)
      .then((data) => {
        if (active) set({ key, data })
      })
      .catch((err) => {
        if (active) set({ key, error: message(err) })
      })
    return () => {
      active = false
    }
  }, [key, path])
  return response?.key === key ? response : {}
}

async function readFile(file: File) {
  if (!file.size || file.size > 16 * 1024 * 1024) throw Error('请选择非空文件，最大 16 MB。')
  if (/\.txt$/i.test(file.name)) {
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    } catch {
      throw Error('无法读取文本，请另存为 UTF-8，或改为粘贴文字。')
    }
    if (text.length > 1800000) {
      let count = 0
      for (const _ of text) if (++count > 1800000) throw Error('文本最多 180 万字符，请分成多份导入。')
    }
    return { text }
  }
  if (!/\.pdf$/i.test(file.name)) throw Error('请选择 PDF 或 UTF-8 文本文件。')
  const b64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(Error('文件读取失败，请重新选择文件。'))
    reader.readAsDataURL(file)
  })
  return { b64 }
}

function ImportDialog({
  code,
  initial,
  close,
  done,
}: {
  code?: string
  initial: string
  close: () => void
  done: (book: Added) => void
}) {
  const { name, desk, directory } = useDesk()
  const [security, setSecurity] = useState(label(initial))
  const [date, day] = useState(''),
    [title, setTitle] = useState(''),
    [source, setSource] = useState(''),
    [url, setUrl] = useState('')
  const [text, setText] = useState(''),
    [file, setFile] = useState<File>()
  const [mode, choose] = useState<'file' | 'paste'>('file')
  const [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  const stock = code || directSymbol(security)
  const choices = useMemo(
    () =>
      code
        ? []
        : ranked(
            security,
            [...Object.entries(desk.names).map(([code, name]) => ({ code, name })), ...directory],
            Array.from(new Set([initial, ...Object.keys(desk.names)])).slice(0, 10),
            8,
          ),
    [code, security, initial, directory, desk.names],
  )
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!stock || busy) return
    setBusy(true)
    fail('')
    try {
      if (mode === 'file' && !file) throw Error('请选择一份文件。')
      const data = mode === 'file' && file ? await readFile(file) : { text }
      const result = await json<Added>('/api/library', { code: stock, title, date, source, url, ...data })
      done(result)
    } catch (err) {
      fail(message(err))
      setBusy(false)
    }
  }
  return (
    <Dialog
      wide
      title="导入本机资料"
      close={() => {
        if (!busy) close()
      }}
    >
      <form className="form-stack lib-import" onSubmit={save}>
        <fieldset disabled={busy}>
          <div className="lib-fields">
            <label>
              证券代码
              {code ? (
                <b>
                  {name(code)}　{label(code)}
                </b>
              ) : (
                <>
                  <input
                    className="field"
                    list="lib-choices"
                    aria-label="证券代码"
                    required
                    value={security}
                    placeholder="600519、00700.HK 或 AAPL"
                    onChange={(e) => setSecurity(e.target.value)}
                  />
                  <datalist id="lib-choices">
                    {choices.map((s) => (
                      <option key={s.code} value={label(s.code)}>
                        {s.name}
                      </option>
                    ))}
                  </datalist>
                  <small className={stock ? '' : 'warning'}>
                    {stock ? name(stock) + '　' + label(stock) : '请输入代码，或从本机列表选择证券'}
                  </small>
                </>
              )}
            </label>
            <label>
              报告日期
              <span className="line">
                <input
                  className="field grow"
                  aria-label="报告日期"
                  type="date"
                  max="9999-12-31"
                  value={date}
                  onChange={(e) => day(e.target.value)}
                  required
                />
                <button type="button" className="link" onClick={() => day(isoDay())}>
                  今天
                </button>
              </span>
            </label>
          </div>
          <label>
            标题
            <input
              className="field"
              placeholder="例如，一季度渠道调研纪要"
              required
              maxLength={160}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <div className="lib-fields">
            <label>
              机构或作者（可选）
              <input
                className="field"
                maxLength={80}
                value={source}
                onChange={(e) => setSource(e.target.value)}
              />
            </label>
            <label>
              原文链接（可选）
              <input
                className="field"
                placeholder="https://…"
                type="url"
                maxLength={1024}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          </div>
          <div className="line flex-wrap">
            <div className="switch">
              <button type="button" className={mode === 'file' ? 'on' : ''} onClick={() => choose('file')}>
                选取文件
              </button>
              <button type="button" className={mode === 'paste' ? 'on' : ''} onClick={() => choose('paste')}>
                粘贴文字
              </button>
            </div>
            <small>{mode === 'file' ? '可选中文字的 PDF 或 UTF-8 TXT，最大 16 MB' : '最多 180 万字符'}</small>
          </div>
          <input
            hidden={mode !== 'file'}
            className="field lib-file"
            type="file"
            aria-label="选择资料文件"
            accept=".pdf,.txt"
            onChange={(e) => setFile(e.target.files?.[0])}
          />
          {mode === 'paste' && (
            <textarea
              className="field"
              rows={6}
              aria-label="资料正文"
              maxLength={1800000}
              placeholder="粘贴已有研报或调研纪要原文…"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
        </fieldset>
        <p className="dialog-hint">
          只在本机提取和保存文字、指纹与登记信息，不保留
          PDF。请自行保管原件。请勿填写带账号或临时访问密钥的链接。
        </p>
        {error && (
          <p className="caution" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="btn" type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={busy || !stock || !date || !title.trim() || (mode === 'file' ? !file : !text.trim())}
          >
            {busy ? '正在本机处理…' : '存入资料库'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

// Match through whitespace inserted by PDF extraction. Keep offsets in the
// original string so that quoted excerpts preserve its words and line breaks.
function occurrences(text: string, needle: string) {
  if (!needle) return 0
  const normalized = fold(text)
  let count = 0,
    from = 0
  while ((from = normalized.indexOf(needle, from)) !== -1) {
    count++
    from += needle.length
  }
  return count
}
function range(text: string, needle: string, which = 0) {
  if (!needle) return null
  const normalized = fold(text)
  let index = -needle.length
  for (let i = 0; i <= which; i++) {
    index = normalized.indexOf(needle, index + needle.length)
    if (index < 0) return null
  }
  let offset = 0,
    cursor = 0,
    start = -1
  for (const char of text) {
    if (!/\s/.test(char)) {
      const next = cursor + char.toUpperCase().length
      if (start < 0 && next > index) start = offset
      cursor = next
    }
    offset += char.length
    if (cursor >= index + needle.length) return { start, end: offset }
  }
  return null
}
function Marked({ text, query }: { text: string; query: string }) {
  const r = range(text, fold(query))
  return r ? (
    <>
      {text.slice(0, r.start)}
      <mark>{text.slice(r.start, r.end)}</mark>
      {text.slice(r.end)}
    </>
  ) : (
    <>{text}</>
  )
}
function link(book: Book, page: number) {
  return book.kind === 'pdf' && /\.pdf(?:\?[^#]*)?$/i.test(book.url) ? book.url + '#page=' + page : book.url
}
function passage(text: string, hit: ReturnType<typeof range>) {
  if (!text.trim()) return ''
  let start = hit ? Math.max(0, hit.start - 150) : text.search(/\S/)
  let end = Math.min(text.length, hit ? hit.end + 220 : start + 420)
  // Keep UTF-16 surrogate pairs intact for JSON and workspace validation.
  if (/[\udc00-\udfff]/.test(text.charAt(start))) start--
  if (/[\udc00-\udfff]/.test(text.charAt(end))) end++
  return (start ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '')
}

function Reader({
  book,
  first,
  query,
  remove,
}: {
  book: Document
  first: number
  query: string
  remove: () => void
}) {
  const { editNote, desk, open, name, notify } = useDesk()
  const [page, setPage] = useState(first),
    [which, at] = useState(0)
  const [term, search] = useState(query),
    [input, type] = useState(query)
  const [selection, select] = useState(''),
    [busy, setBusy] = useState(false)
  const body = useRef<HTMLDivElement>(null),
    active = useRef<HTMLElement>(null)
  const needle = fold(term),
    text = book.pages[page - 1]
  const counts = useMemo(() => book.pages.map((p) => occurrences(p, needle)), [book.pages, needle])
  const total = counts.reduce((a, b) => a + b, 0)
  const number = counts.slice(0, page - 1).reduce((a, b) => a + b, 0) + which + 1
  const hit = useMemo(() => range(text, needle, which), [text, needle, which])
  const tag = '资料库 ' + fingerprint(book)
  const notes = desk.notes.filter((n) => n.code === book.code && n.text.includes(tag))
  const origin = link(book, page)
  const section = '第 ' + page + ' ' + unit(book)
  const excerpt = selection || passage(text, hit)
  function turn(p: number, index = 0) {
    select('')
    setPage(p)
    at(index)
  }
  function move(direction: 1 | -1) {
    for (let shift = 0; shift <= counts.length; shift++) {
      const pos = (page - 1 + shift * direction + counts.length) % counts.length
      const candidate = shift === 0 ? which + direction : direction === 1 ? 0 : counts[pos] - 1
      if (candidate >= 0 && candidate < counts[pos]) {
        turn(pos + 1, candidate)
        return
      }
    }
  }
  useEffect(() => {
    if (!body.current) return
    body.current.scrollTop = active.current
      ? Math.max(0, active.current.offsetTop - body.current.clientHeight / 3)
      : 0
  }, [which, page, needle])
  useEffect(() => {
    const capture = () => {
      const selection = window.getSelection()
      if (
        selection &&
        body.current?.contains(selection.anchorNode) &&
        body.current.contains(selection.focusNode)
      ) {
        select(selection.toString().trim())
      }
    }
    document.addEventListener('selectionchange', capture)
    return () => document.removeEventListener('selectionchange', capture)
  }, [])
  function clip() {
    if (excerpt.length > 16000) {
      notify('摘录最多 16,000 字，请缩小选区')
      return
    }
    const credit = [label(book.code), book.date, book.source, section].filter(Boolean).join('　')
    editNote(
      book.code,
      ['【资料摘录】' + book.title, credit, '', excerpt, '', '[' + tag + ']', origin].join('\n').trim(),
    )
  }
  async function drop() {
    if (
      !confirm(
        '确定从本机资料库删除《' +
          book.title +
          '》及提取文字？\n删除后无法在资料库恢复。原件和已保存的笔记会保留。',
      )
    )
      return
    setBusy(true)
    try {
      await json('/api/library/delete', { id: book.id })
      remove()
    } catch (e) {
      setBusy(false)
      notify(message(e))
    }
  }
  return (
    <article className="lib-article">
      <div className="between flex-wrap">
        <div className="line flex-wrap">
          <button className="link lib-stock" onClick={() => open(book.code)}>
            {name(book.code)}　{label(book.code)}
          </button>
          <small>
            {book.date}　{book.source}
          </small>
        </div>
        <div className="line">
          {origin && (
            <a className="link" href={origin} target="_blank" rel="noopener noreferrer">
              原文
              <ExternalLink size={13} />
            </a>
          )}
          <button className="link" title="下载本篇提取的文字与出处" onClick={() => exportText(book)}>
            <Download size={14} />
            导出 TXT
          </button>
          <button className="icon" title="删除资料" aria-label="删除资料" disabled={busy} onClick={drop}>
            <Trash2 size={15} />
          </button>
        </div>
      </div>
      <h3>{book.title}</h3>
      {book.limited && <div className="caution">仅保存了部分文字，搜索不覆盖全文。请核对原件。</div>}
      <div className="lib-tools">
        <div className="line gap4">
          <button className="icon" aria-label="上一页" disabled={page === 1} onClick={() => turn(page - 1)}>
            <ChevronLeft size={16} />
          </button>
          <select
            className="field"
            aria-label="跳转页码"
            value={page}
            onChange={(e) => turn(+e.target.value)}
          >
            {counts.map((n, i) => (
              <option key={i} value={i + 1}>
                {i + 1} / {counts.length} {unit(book)}
                {n ? ' · ' + n + ' 处' : ''}
              </option>
            ))}
          </select>
          <button
            className="icon"
            aria-label="下一页"
            disabled={page === counts.length}
            onClick={() => turn(page + 1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <form
          className="line gap4 lib-find"
          onSubmit={(e) => {
            e.preventDefault()
            const s = input.trim(),
              word = fold(s)
            const start = word ? book.pages.findIndex((p) => fold(p).includes(word)) : -1
            search(s)
            turn(start < 0 ? page : start + 1)
          }}
        >
          <input
            className="field grow"
            value={input}
            aria-label="在本篇查找"
            maxLength={96}
            type="search"
            placeholder="在本篇查找"
            onChange={(e) => type(e.target.value)}
          />
          <button className="btn small">定位</button>
          {needle && (
            <>
              <small aria-live="polite">{total ? (hit ? number : '–') + ' / ' + total : '无匹配'}</small>
              <button
                type="button"
                className="icon"
                aria-label="上一处"
                disabled={!total}
                onClick={() => move(-1)}
              >
                <ChevronLeft size={15} />
              </button>
              <button
                type="button"
                className="icon"
                aria-label="下一处"
                disabled={!total}
                onClick={() => move(1)}
              >
                <ChevronRight size={15} />
              </button>
            </>
          )}
        </form>
      </div>
      <div className="lib-paper" ref={body} role="region" aria-label="本页文字" tabIndex={0}>
        {!text.trim() ? (
          <p className="muted">这一{unit(book)}没有提取到文字，可能为空白或图片。</p>
        ) : hit ? (
          <>
            {text.slice(0, hit.start)}
            <mark ref={active}>{text.slice(hit.start, hit.end)}</mark>
            {text.slice(hit.end)}
          </>
        ) : (
          text
        )}
      </div>
      <div className="between flex-wrap lib-clip">
        <small>{selection ? '已选 ' + selection.length + ' 字' : '可选中一段文字，连同出处存入笔记'}</small>
        <button
          className="btn small primary"
          onClick={clip}
          disabled={!excerpt}
          onMouseDown={(e) => e.preventDefault()}
        >
          <NotebookPen size={14} />
          {selection ? '摘录选中内容' : hit ? '摘录匹配段落' : '摘录开头'}
        </button>
      </div>
      {notes.length > 0 && (
        <details className="lib-notes">
          <summary>从本篇保存的笔记　{notes.length}</summary>
          {notes.map((n) => (
            <button key={n.id} onClick={() => editNote(n.code, n.text, n)}>
              <small>
                {n.at.slice(0, 10)}　{n.done ? '已复核' : n.due ? '复核日 ' + n.due : '编辑笔记'}
              </small>
              <span>{n.text.split('\n').slice(1).join(' ').slice(0, 145) || n.text.slice(0, 145)}</span>
            </button>
          ))}
        </details>
      )}
      <small className="lib-proof">
        本机指纹　<code title={book.sha256}>{fingerprint(book)}</code>　{book.created.slice(0, 10)} 导入　
        {book.engine === 'text' ? '纯文本分节' : book.engine + ' 提取'}　{book.chars.toLocaleString()} 字
      </small>
    </article>
  )
}

function Viewer({ row, query, remove }: { row: Hit; query: string; remove: () => void }) {
  const [revision, retry] = useState(0)
  const { data, error } = useLocal<Document>('/api/library?id=' + row.id, revision)
  if (error)
    return (
      <div className="empty">
        {error}
        <button className="btn small" onClick={() => retry((n) => n + 1)}>
          重试
        </button>
      </div>
    )
  if (!data) return <p className="loading">正在读取本机文字…</p>
  return <Reader book={data} first={row.page} query={query} remove={remove} />
}

function Shelf({ code }: { code?: string }) {
  const { name, nav, notify } = useDesk()
  const [entry, type] = useState(''),
    [query, search] = useState(''),
    [stock, filter] = useState('')
  const [start, from] = useState(''),
    [end, to] = useState('')
  const [revision, refresh] = useState(0),
    [selected, pick] = useState(''),
    [adding, add] = useState(false)
  const [showPaper, show] = useState(false)
  const { data, error } = useLocal<Listing>(
    '/api/library?code=' + (code || '') + '&q=' + encodeURIComponent(query),
    revision,
  )
  const all = data?.rows || []
  const options = new Set(all.map((r) => r.code))
  if (stock) options.add(stock)
  const rows = all.filter(
    (r) => (!stock || r.code === stock) && (!start || start <= r.date) && (!end || end >= r.date),
  )
  const active = rows.find((r) => r.id === selected) || rows[0]
  const constrained = !!(stock || start || end || query)
  function reset() {
    type('')
    search('')
    filter('')
    from('')
    to('')
    pick('')
    show(false)
  }
  function imported(book: Added) {
    add(false)
    reset()
    pick(book.id)
    refresh((n) => n + 1)
    show(true)
    notify(
      book.duplicate
        ? '这份资料已在该证券下保存，已打开原记录'
        : book.limited
          ? '已保存部分文字，请核对原件'
          : '已存入本机资料库',
    )
  }
  return (
    <section className="panel lib">
      <div className="panel-head flex-wrap">
        <div className="line">
          <LibraryBig size={17} />
          <h2>本机资料库{code ? '　' + label(code) : ''}</h2>
          {data && (
            <small>
              {rows.length === data.total ? data.total + ' 份' : rows.length + ' / ' + data.total + ' 份'}
            </small>
          )}
        </div>
        <div className="line">
          <button
            className="icon"
            aria-label="刷新资料库"
            title="刷新资料库"
            onClick={() => refresh((n) => n + 1)}
          >
            <RefreshCw size={15} />
          </button>
          {rows.length > 0 && <Export run={() => exportIndex(rows, query)} text="导出目录" />}
          <button className="btn primary" onClick={() => add(true)}>
            <FilePlus2 size={15} />
            导入资料
          </button>
        </div>
      </div>
      <form
        className="lib-filter"
        onSubmit={(e) => {
          e.preventDefault()
          search(entry.trim())
          pick('')
          show(false)
        }}
      >
        <div className="line gap4 lib-query">
          <input
            className="field grow"
            aria-label="搜索资料库"
            type="search"
            maxLength={96}
            value={entry}
            placeholder="搜标题、机构、正文、代码或指纹"
            onChange={(e) => type(e.target.value)}
          />
          <button className="btn">
            <Search size={14} />
            搜索
          </button>
        </div>
        {!code && (
          <select
            className="field"
            aria-label="按证券筛选"
            value={stock}
            onChange={(e) => {
              filter(e.target.value)
              show(false)
            }}
          >
            <option value="">全部证券</option>
            {Array.from(options).map((c) => (
              <option key={c} value={c}>
                {name(c)}　{label(c)}
              </option>
            ))}
          </select>
        )}
        <div className="line gap4 lib-dates">
          <input
            className="field"
            type="date"
            aria-label="起始日期"
            value={start}
            onChange={(e) => {
              from(e.target.value)
              show(false)
            }}
          />
          <small>至</small>
          <input
            className="field"
            type="date"
            aria-label="结束日期"
            value={end}
            onChange={(e) => {
              to(e.target.value)
              show(false)
            }}
          />
        </div>
        {(constrained || entry) && (
          <button className="link" type="button" onClick={reset}>
            重置
          </button>
        )}
      </form>
      {error ? (
        <p className="empty" role="alert">
          {error}
          <button className="btn small" onClick={() => refresh((n) => n + 1)}>
            重试
          </button>
        </p>
      ) : !data ? (
        <p className="loading">正在查找本机资料…</p>
      ) : !active ? (
        <div className="lib-empty">
          {start && end && start > end ? (
            <p className="warning">起始日期应早于或等于结束日期。</p>
          ) : constrained ? (
            <>
              <b>没有符合条件的资料</b>
              <button className="link" onClick={reset}>
                查看全部
              </button>
            </>
          ) : (
            <>
              <b>把手里的研报和访谈纪要放在一起查</b>
              <p>导入 PDF、TXT 或粘贴原文。搜索关键词即可跳到对应页，选中文字后可保存为研究笔记。</p>
              <button className="btn" onClick={() => add(true)}>
                导入第一份资料
              </button>
            </>
          )}
        </div>
      ) : (
        <div className={'lib-shelf' + (showPaper ? ' lib-reading' : '')}>
          <div className="lib-list">
            <div className="lib-row-header">{query ? '搜索 “' + query + '”' : '按报告日期从新到旧'}</div>
            {rows.map((r) => (
              <button
                className="lib-row"
                key={r.id}
                aria-current={r.id === active.id}
                onClick={() => {
                  pick(r.id)
                  show(true)
                }}
              >
                <small>
                  {r.date}　{!code && label(r.code) + '　'}
                  {r.source}
                </small>
                <b>
                  <Marked text={r.title} query={query} />
                </b>
                <span>
                  <Marked text={r.snippet} query={query} />
                </span>
                <small>
                  {r.kind === 'pdf' ? 'PDF' : '文字'}　{r.pageCount} {unit(r)}
                  {r.limited ? ' · 部分文字' : ''}
                  {query && (
                    <strong>{r.hitPages ? '匹配 ' + r.hitPages + ' ' + unit(r) : '登记信息匹配'}</strong>
                  )}
                </small>
              </button>
            ))}
          </div>
          <div className="lib-view">
            <button className="link lib-back" onClick={() => show(false)}>
              <ChevronLeft size={15} />
              返回资料列表
            </button>
            <Viewer
              key={active.id + ':' + query}
              row={active}
              query={query}
              remove={() => {
                pick('')
                show(false)
                refresh((n) => n + 1)
                notify('资料已从本机删除，已存笔记会保留')
              }}
            />
          </div>
        </div>
      )}
      <div className="info-line">
        仅在本机保存提取文字、指纹和登记信息。请在终端退出后单独备份
        library.sqlite。工作区备份不含资料库，表格和数字请核对原件。
      </div>
      {adding && (
        <ImportDialog
          code={code}
          initial={code || stock || nav.code}
          close={() => add(false)}
          done={imported}
        />
      )}
    </section>
  )
}

export function Library({ code }: { code?: string }) {
  return <Shelf key={code || 'all'} code={code} />
}
