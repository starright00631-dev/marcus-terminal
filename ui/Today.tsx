import {useEffect,useMemo,useRef,useState} from 'react'
import {ArrowRight,BookOpen,ChevronDown,ExternalLink,NotebookPen,RefreshCw,CalendarDays,Activity} from 'lucide-react'
import {useDesk} from './workspace'
import {dayTime,fmt,isCN,isoDay,label,number,amount,pct,tone,evaluateRule,ruleFields,shortPeriod} from './model'
import type {Screen} from './model'
import {json,useData,message} from './api'
import {GroupMenu,Load,Follow} from './Common'
import {emptyScreen} from './Screen'
import {breadth,boundaries,discover,industryMoves} from './pulse'
import {capture,compareChanges,type Item} from './Changes'
import {useBatch} from './WatchFeed'
import {Signals} from './Signals'
import {ScreenTracking} from './ScreenTracking'
import {calendarEvents,calendarPath,type CalendarData} from './Calendar'
import './today.css'

type Apply={screen:(s:Screen)=>void}
type Daily={current:string|null;previous:{created:string;items:Item[]}|null}

function Pulse({screen}:Apply){
  const {market,factors}=useDesk()
  const stats=useMemo(()=>breadth(market.data),[market.data])
  const groups=useMemo(()=>industryMoves(market.data,factors.data?.rows),[market.data,factors.data])
  const ranks=groups.length<=6?groups:[...groups.slice(0,3),...groups.slice(-3)]
  const max=Math.max(...stats.counts,1)
  const bounds=boundaries
  const peak=Math.max(...ranks.map(g=>Math.abs(g.mean)),0.01)
  const priceBin=(i:number)=>{
    const title=i===0?'低于 −10%':i===bounds.length?'10% 及以上':(i===6?'大于 0':bounds[i-1])+'% 至 '+bounds[i]+'%（不含）'
    return title+' · '+stats.counts[i]+' 家'
  }
  return <section className="panel pulse-panel">
    <Load r={market} empty="正在同步沪深北交易快照…"/>
    {market.data&&<div className="pulse-content">
      <div className="pulse-stats">
        <div className="between"><h2>A 股涨跌</h2><small>{market.data.day} · {stats.total.toLocaleString()} 家</small></div>
        <div className="between pulse-count">
          <span className="up">上涨 <b>{stats.up.toLocaleString()}</b></span><small>平盘 {stats.flat.toLocaleString()}</small>
          <span className="down">下跌 <b>{stats.down.toLocaleString()}</b></span>
        </div>
        <div className="pulse-meter">{[stats.up,stats.flat,stats.down].map((n,i)=><span key={i} style={{flex:n}}/>)}</div>
        <div className="between"><span className="muted">中位数 <b className={tone(stats.median)}>{pct(stats.median)}</b></span>
          <span title={'有成交额数据 '+stats.amountCount+' 家'} className="muted">成交额 <b>{amount(stats.amount)}</b></span></div>
      </div>
      <div className="pulse-distribution">
        <div className="between"><b>涨跌幅分布</b><small>不含平盘 · 家</small></div>
        <div className="pulse-histogram">{stats.counts.map((n,i)=><div title={priceBin(i)} key={i}>
          <small>{n||''}</small><i style={{height:(n/max)*53+(n?1:0)+'px',background:i<6?'var(--down)':'var(--up)'}}/>
        </div>)}</div>
        <div className="pulse-axis">{bounds.map(n=><span key={n}>{n}%</span>)}</div>
      </div>
      <div className="pulse-industries"><div className="between"><h2>行业涨跌</h2><small>等权 · 至少 5 家</small></div>
        <Load r={factors} empty="读取行业分类…"/>
        {!!ranks.length&&<div className="pulse-ranks">{ranks.map(g=><button key={g.name} title={g.name+' · '+g.rising+' / '+g.count+' 家上涨'} onClick={()=>screen({...emptyScreen,sector:g.name})}>
          <i style={{width:Math.abs(g.mean)/peak*100+'%',background:g.mean>=0?'var(--up)':'var(--down)'}}/>
          <span>{g.name}</span><b className={tone(g.mean)}>{pct(g.mean)}</b>
        </button>)}</div>}
      </div>
    </div>}
  </section>
}

function Discoveries({screen}:Apply){
  const {market,factors,open}=useDesk()
  const scans=useMemo(()=>discover(market.data,factors.data?.rows),[market.data,factors.data])
  const [index,pick]=useState(0)
  const selected=scans[index]
  return <section className="panel daily-discover">
    <div className="panel-head flex-wrap"><h2>市场扫描</h2>
      <button className="link" disabled={!selected} onClick={()=>screen(selected.criteria)}>查看全部 {selected?.rows.length||0} 家 <ArrowRight size={13}/></button>
    </div>
    <Load r={market}/><Load r={factors}/>
    {selected&&<>
      <div className="daily-presets">{scans.map((s,i)=><button key={i} aria-pressed={i===index} onClick={()=>pick(i)}>{s.title} <b>{s.rows.length}</b></button>)}</div>
      <p className="daily-note">{selected.explanation}。剔除 ST 和退市标识，按成交额排序。取各公司最新累计值。</p>
      {!selected.rows.length?<div className="empty">本次可用数据没有符合条件的公司。</div>:<div className="table-scroll"><table className="data-table"><thead><tr>
        <th className="pin">证券</th><th>行业</th><th>财报期末</th>{index===1?<><th>每股收益</th><th>每股经营现金流</th></>:<><th>营收同比</th><th>归母同比</th></>}<th>成交额</th><th>研究</th>
      </tr></thead><tbody>{selected.rows.slice(0,5).map(m=>{
        const f=m.f!
        return <tr key={m.code}><td className="pin"><div className="line"><Follow code={m.code} compact/><button className="security" onClick={()=>open(m.code)}>{m.name}</button></div></td>
          <td>{f.sector}</td><td>{f.period}</td>{index===1?<><td>{fmt(f.eps,3)}</td><td>{fmt(f.cashPS,3)}</td></>:
          <><td className={tone(f.revenueYoY)}>{pct(f.revenueYoY)}</td><td className={tone(f.profitYoY)}>{pct(f.profitYoY)}</td></>}
          <td>{amount(m.q?.amount)}</td><td><button className="hover-link" onClick={()=>open(m.code,'brief')}>简报</button></td></tr>
      })}</tbody></table></div>}
      {index===1&&<p className="daily-note">经营现金流与利润口径不同。金融企业的存贷款、客户资金变化会显著影响这一指标。</p>}
    </>}
  </section>
}

function WatchList(){
  const desk=useDesk()
  const {quoteResource,name,group,quotes,factors,open,nav}=desk
  const [expanded,show]=useState(false),[report,setReport]=useState<Daily>(),[error,fail]=useState('')
  const stamp=isoDay()
  const [sort,change]=useState<'member'|'price'|'change'>('change')
  const sampled=useRef('')
  const rows=capture(desk)
  const reference=report?.previous
  const ready=!!quotes.size&&!quoteResource.loading&&(!group.codes.some(isCN)||!factors.loading)
  useEffect(()=>{
    if(!ready||sampled.current===stamp||!group.codes.length)return
    if(rows.every(r=>r.quoteStale||!r.price))return
    sampled.current=stamp
    json<Daily>('/api/daily',{group:group.id,items:rows}).then(r=>{setReport(r);fail('')})
      .catch(e=>{fail(message(e));sampled.current=''})
  },[ready,stamp,group.id,group.codes,quoteResource.meta?.fetched])
  const review=compareChanges(reference?.items,rows,3).filter(r=>r.b)
  const changed=review.filter(x=>x.report)
  const displayed=[...review].sort((a,b)=>{
    if(sort==='member')return 0
    const value=(r:typeof a)=>sort==='price'?r.move:quotes.get(r.code)?.pct
    const x=value(a),y=value(b)
    return (number(y)?Math.abs(y):-1)-(number(x)?Math.abs(x):-1)
  })
  const baseline=reference?.created.slice(0,10)
  return <section className="panel daily-watch">
    <div className="panel-head"><div className="line"><GroupMenu/><small>{group.codes.length}</small></div>
      <button className="link" onClick={()=>location.hash='journal/'+nav.code+'/changes'}>自选变动 <ArrowRight size={13}/></button></div>
    {changed.map(r=><button key={r.code} className="daily-flag" onClick={()=>open(r.code,'finance')}>
      <b>{name(r.code)} · {r.report}</b> {r.report==='新报告期'?shortPeriod(r.b?.period):r.revisions.join('、')}</button>)}
    <div className="daily-quotes">
      <div><button onClick={()=>change('member')}>证券</button><span>最新价</span>
        <button title="按涨跌幅绝对值排序" className={sort==='change'?'selected':''} onClick={()=>change('change')}>涨跌幅 {sort==='change'?'↓':''}</button>
        <button title={baseline?'相对 '+baseline+' 本机记录的未复权价格变化，按幅度排序':'下次打开时，将自动与前一个有记录的日期比较'} disabled={!baseline} className={sort==='price'?'selected':''} onClick={()=>change('price')}>较上次 {sort==='price'?'↓':''}</button></div>
      {displayed.slice(0,expanded?120:7).map(r=>{
        const q=quotes.get(r.code)
        return <button key={r.code} onClick={()=>open(r.code)} title={[q?.day,q?.time,q?.currency,q?.source,...r.warnings].filter(Boolean).join(' ')}>
          <span>{r.name}<small>{label(r.code)}</small></span>
          <strong>{fmt(q?.price)}<small className={r.b?.quoteStale?'warning':''}>{q?[r.b?.quoteStale?'缓存':'',q.currency,q.day?.slice(5)].filter(Boolean).join(' '):''}</small></strong><b className={tone(q?.pct)}>{pct(q?.pct)}</b><span className={tone(r.move)}>{pct(r.move)}</span>
        </button>})}
    </div>
    {!group.codes.length&&<p className="empty">在证券页点「加自选」，把公司加入当前分组。</p>}
    <div className="daily-note between flex-wrap"><span>{sort!=='member'?'按绝对值排序。':''}{error?'自动参照未保存 · '+error:baseline?'相对 '+baseline+' 的未复权报价。相同报价或缺数留空。':report?.current?'已保存今日参照，下次有记录的日期显示变化。':'行情按交易所日期。仅以有效报价建立每日参照。'}</span>
      {displayed.length>7&&<button className="link" onClick={()=>show(!expanded)}>{expanded?'收起':'全部 '+displayed.length+' 家'} <ChevronDown size={12}/></button>}
    </div>
  </section>
}

function Alerts(){
  const {desk,name,quotes,factorMap,editNote,open,nav,quoteResource,factors}=useDesk()
  const due=desk.notes.filter(n=>!n.done&&n.due&&n.due<=isoDay()).sort((a,b)=>a.due.localeCompare(b.due))
  const rules=desk.rules.map(r=>evaluateRule(r,quotes.get(r.code),factorMap.get(r.code),quoteResource,factors)).filter(x=>x.hit)
  if(!due.length&&!rules.length)return null
  return <section className="panel daily-alerts">
    <div className="panel-head"><h2>待复核 · {due.length+rules.length}</h2><button className="link" onClick={()=>location.hash='journal/'+nav.code+'/notes'}>研究跟踪 <ArrowRight size={13}/></button></div>
    {due.slice(0,3).map(n=><button className="due-action" onClick={()=>editNote(n.code,n.text,n)} key={n.id}><NotebookPen size={15}/><b>{name(n.code)}</b><small>{n.text.slice(0,80)}</small><span>{n.due} 到期</span></button>)}
    {rules.slice(0,4).map(({r,cash,day,value})=><button className="due-action" key={r.id} onClick={()=>open(r.code,cash?'overview':'finance')}><Activity size={14}/><b>{name(r.code)}</b>
      <span>{day}　{ruleFields[r.field]} {fmt(value)} {r.op==='gte'?'≥':'≤'} {r.value}{r.field==='price'?'':'%'}</span></button>)}
  </section>
}

function DisclosureList(){
  const {group,desk,nav,name,open,editNote}=useDesk()
  const ids=[...new Set([...Object.keys(desk.positions),...group.codes])].filter(isCN)
  const codes=ids.slice(0,8)
  const feeds=useBatch(codes)
  const items=feeds.flatMap((r,i)=>(r.data?.rows||[]).slice(0,5).map(x=>({...x,code:codes[i],stale:r.meta?.stale||r.error})))
    .sort((a,b)=>b.date.localeCompare(a.date)).slice(0,6)
  const failed=feeds.filter(r=>r.error||r.meta?.stale)
  if(!ids.length)return null
  return <section className="panel daily-filings">
    <div className="panel-head flex-wrap"><div className="line"><h2>最近公告</h2><small>持仓优先 · {codes.length} / {ids.length} 家 A 股</small></div>
      <button className="link" onClick={()=>location.hash='journal/'+nav.code+'/feed'}>自选公告 <ArrowRight size={13}/></button></div>
    {failed.length>0&&<div className="caution">{failed.length} 家未能取得最新公告，来源可能不完整。</div>}
    {items.length?items.map(r=><div className="daily-filing" key={r.code+r.id}>
      <time>{r.date}</time><button className="security" onClick={()=>open(r.code,'reports')}>{name(r.code)}</button>
      <a href={r.url} rel="noreferrer" target="_blank">{r.stale?'[缓存] ':''}{r.title} <ExternalLink size={12}/></a>
      <button className="icon" title="摘到笔记" onClick={()=>editNote(r.code,r.date+' · '+r.title+'\n'+r.url)}><NotebookPen size={15}/></button>
    </div>):<div className="empty">{feeds.some(r=>r.loading)?'正在同步公告…':'当前没有可显示的公告'}</div>}
  </section>
}

function Upcoming(){
  const {group,nav,open}=useDesk()
  const path=calendarPath(group.codes)
  const feed=useData<CalendarData>(path,3600000)
  if(!path)return null
  const events=calendarEvents(feed.data?.rows||[])
  return <section className="panel daily-calendar">
    <div className="panel-head"><h2 className="line"><CalendarDays size={15}/>自选日程</h2><button className="link" onClick={()=>location.hash='journal/'+nav.code+'/calendar'}>完整日历 <ArrowRight size={13}/></button></div>
    <Load r={feed} empty="加载预约披露与分红日期…"/>
    {feed.data&&!events.length&&<p className="daily-note">当前分组暂无已查到的 A 股未来日程。</p>}
    {events.slice(0,5).map((e,i)=><button key={i} onClick={()=>open(e.code,'calendar')}>
      <time>{e.date}</time><span>{e.name}</span><span>{e.label}</span></button>)}
    {!!feed.data?.warnings.length&&<p className="daily-note warning">部分数据待核对，详见日历。</p>}
  </section>
}

export function Today({screen}:Apply){
  const {group,market,factors,quoteResource,nav}=useDesk()
  const busy=market.loading||factors.loading||quoteResource.loading
  return <div className="stack day">
    <div className="between flex-wrap day-head"><div className="line"><h1>今日工作台</h1><span>{isoDay()} · 北京时间</span></div>
      <div className="line">
        {market.meta&&<small>市场快照 {dayTime(market.meta.fetched)} 获取</small>}
        <button className="btn small" disabled={busy} onClick={()=>{quoteResource.refresh();market.refresh();factors.refresh()}}><RefreshCw size={13} className={busy?'spin':''}/>更新行情</button>
      </div>
    </div>
    <Pulse screen={screen}/>
    <div className="today-columns">
      <div className="stack today-focus">
        <Alerts/>
        <Signals/>
        <ScreenTracking apply={screen}/>
        <Discoveries screen={screen}/>
        <DisclosureList/>
      </div>
      <div className="stack today-aside">
        <WatchList key={group.id}/>
        <Upcoming/>
        <button className="panel day-link" onClick={()=>location.hash='journal/'+nav.code+'/library'}><BookOpen size={16}/>个人资料库 <ArrowRight size={14}/></button>
      </div>
    </div>
  </div>
}
