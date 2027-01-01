import {memo,useCallback,useEffect,useMemo,useState} from 'react'
import {ArrowUpRight,ChevronDown,ChevronLeft,ChevronRight,NotebookPen,RefreshCw} from 'lucide-react'
import {useData} from './api'
import type {Factor} from './api'
import type {Financials} from './Finance'
import type {Overview} from './GlobalFinance'
import type {Reports} from './Research'
import {fmt,isoDay,label,number,pct} from './model'
import {useDesk} from './workspace'
import {batchSize,coverage,financialFindings,forecastFindings,globalFindings,prioritize,tasks} from './signalRules'
import type {Finding,Signal,SignalTask} from './signalRules'
import './signals.css'

type Reading={task:SignalTask;items:Finding[];fetched:string;stale:boolean;error:string;warning:string;issuer?:string}
const key=(job:SignalTask)=>job.kind+':'+job.code
const when=(s:string)=>s.slice(0,16).replace('T',' ')
const verified=(s?:string)=>s&&/^https:\/\/[a-z0-9.-]+\//i.test(s)?s:undefined
const oldFetch=(s:string)=>s&&s<isoDay(-2)
// The shared API hook deliberately retries errors on remount. Home-page
// navigation should not retry an entire offline group on every return.
// Cache only public findings, never positions, actions or note text.
const recent=new Map<string,{reading:Reading;until:number}>()
function remember(entry:Reading){
  const id=key(entry.task)
  recent.delete(id)
  recent.set(id,{reading:entry,until:Date.now()+(entry.error?30000:90000)})
  if(recent.size>96)recent.delete(recent.keys().next().value!)
}
function restore(jobs:SignalTask[]){
  const found:Record<string,Reading>={}
  for(const job of jobs){
    const record=recent.get(key(job))
    if(record&&record.until>Date.now())found[key(job)]=record.reading
  }
  return found
}

function analyze(job:SignalTask,data:Financials|Overview|Reports){
  if(job.kind==='reports')return forecastFindings(job.code,data as Reports,isoDay())
  if(!('code' in data)||data.code!==job.code)throw Error('证券代码不匹配')
  if(job.kind==='global')return globalFindings(data as Overview,isoDay())
  return financialFindings(data as Financials,isoDay())
}

// Each child reuses the same resource as the full company panel. Only two
// unresolved probes can be mounted at once; no request per rendered finding.
const Probe=memo(function Probe({job,reload,done}:{job:SignalTask;reload:boolean;done:(entry:Reading)=>void}){
  const path='/api/'+job.kind+'?code='+job.code+(reload?'&refresh=1':'')
  const {data,meta,error,loading}=useData<Financials|Overview|Reports>(path)
  useEffect(()=>{
    if(loading||(!data&&!error))return
    // A cached resource may enter revalidation in the hook's first effect.
    // Let that update cancel this callback before freeing a worker slot.
    const timer=setTimeout(()=>{
      let items:Finding[]=[]
      let failure=error
      if(data){
        try{items=analyze(job,data)}
        catch{failure='数据字段不完整或证券代码不匹配'}
      }
      const issuer=data&&'code' in data&&data.code===job.code?('name' in data?data.name:data.profile?.name):undefined
      done({task:job,items,error:failure,issuer,fetched:meta?.fetched||'',stale:!!meta?.stale||!!error,
        warning:meta?.warning||''})
    },0)
    return ()=>clearTimeout(timer)
  },[job,loading,data,error,meta,done])
  return null
})

function fallback(f:Factor|undefined):Finding|undefined{
  if(!f||!f.filed||f.filed>isoDay()||!number(f.profitYoY)||!number(f.revenueYoY))return
  const gap=f.profitYoY-f.revenueYoY
  if(Math.abs(gap)<10)return
  return {code:f.code,kind:'results',rank:12,period:f.period+' 累计 · 公告 '+f.filed,
    source:'市场财务表',url:'',warning:'完整财报暂不可用，仅列累计口径',
    title:'累计归母净利润增速'+(gap>0?'高于':'低于')+'收入增速',
    detail:'累计收入同比 '+pct(f.revenueYoY)+'，归母净利润同比 '+pct(f.profitYoY)+'。',
    metric:'增速差',figure:fmt(gap,2,true)+' 个百分点',evidence:['增速差为累计归母净利润同比减累计收入同比。']}
}

function noteText(n:string,f:Signal){
  return ['【公司研究】'+n+'　'+label(f.code),f.period,f.title,f.detail,f.metric+'　'+f.figure,...f.evidence,
    [f.source,when(f.fetched)+' 取数（北京时间）',f.stale?'过期缓存':''].filter(Boolean).join('　'),
    f.warning,verified(f.url),...f.references?.map(r=>verified(r.url)?r.title+'　'+r.url:'')||[]]
    .filter(Boolean).join('\n')
}

function Insight({item:f,company}:{item:Signal;company:string}){
  const {open,editNote}=useDesk()
  const forecast=f.kind==='forecast'
  const source=verified(f.url)
  return <article className="sig-row" data-company={f.code} data-kind={f.kind}>
    <div className="sig-issuer">
      <button onClick={()=>open(f.code)}>{company}</button>
      <small>{label(f.code)}</small>
      {f.held&&<span>持仓</span>}
    </div>
    <div className="sig-text">
      <h3>{f.title}</h3>
      <p>{f.detail}</p>
      <div className="sig-foot">
        <span>{f.period}</span>
        {f.stale&&<span className="warning">过期缓存</span>}
        {f.warning&&<span className="warning" title={f.warning}>有口径提示</span>}
        {forecast?<a href={'#stock/'+f.code+'/reports/research-reports'}>查看研报</a>:
          <button onClick={()=>open(f.code,'finance')}>查看财报</button>}
        <button title="将这条发现连同数据和来源写入笔记" aria-label={'摘录'+company+'研究发现'}
          onClick={()=>editNote(f.code,noteText(company,f))}><NotebookPen size={13}/>摘录</button>
      </div>
    </div>
    <div className="sig-metric">
      <strong>{f.figure}</strong>
      <small>{f.metric}</small>
    </div>
    <details className="sig-proof">
      <summary>核对依据<ChevronDown size={12}/></summary>
      <div>
        {f.evidence.map((line,i)=><p key={i}>{line}</p>)}
        {f.references?.map(r=>verified(r.url)&&<a key={r.url} href={r.url} target="_blank" rel="noreferrer">{r.title}<ArrowUpRight size={12}/></a>)}
        {f.warning&&<p className="warning">{f.warning}</p>}
        <p>{source?<a href={source} rel="noreferrer" target="_blank">{f.source}<ArrowUpRight size={13}/></a>:f.source}　{when(f.fetched)} 取数（北京时间）{f.stale?' · 过期缓存':''}</p>
      </div>
    </details>
  </article>
}

function Batch({codes,start,end,total,pager}:{codes:string[];start:number;end:number;total:number;pager:(step:number)=>void}){
  const {desk,group,name,factors,factorMap}=useDesk()
  const [revision,refresh]=useState(0),[more,expand]=useState(false)
  const joined=codes.join(',')
  const jobs=useMemo(()=>tasks(joined?joined.split(','):[]),[joined])
  const [results,collect]=useState(()=>restore(jobs))
  const done=useCallback((r:Reading)=>{
    remember(r)
    collect(prev=>({...prev,[key(r.task)]:r}))
  },[])
  const current=jobs.flatMap(job=>results[key(job)]||[])
  function issuer(code:string){
    const text=name(code)
    return text===code||text===label(code)?current.find(x=>x.task.code===code&&x.issuer)?.issuer||text:text
  }
  const completed=current.length,loading=completed<jobs.length
  const freshRows=current.filter(x=>x.task.kind!=='reports'&&!x.error)
  const unavailable=current.filter(x=>x.error)
  const delayed=current.filter(x=>x.stale&&!x.error)
  const forecastCount=jobs.length-codes.length
  const findings=current.flatMap(reading=>{
    const {task}=reading
    const cached=reading.error&&!reading.items.length&&task.kind==='financials'?fallback(factorMap.get(task.code)):undefined
    const fetched=cached?factors.meta?.fetched||'':reading.fetched
    const stale=cached?!!factors.meta?.stale||!!factors.error:reading.stale
    return (cached?[cached]:reading.items).map(f=>({
      ...f,held:Object.hasOwn(desk.positions,f.code),stale,fetched,
      warning:[f.warning,reading.warning,oldFetch(fetched)?'取数已超过两天':''].filter(Boolean).join('。'),
    }))
  })
  const all=prioritize(findings,findings.length)
  const visible=more?all:all.slice(0,5)
  function retry(){
    collect({});expand(false);refresh(i=>i+1)
  }
  return <section className="panel sig-panel" aria-label="公司研究发现">
    {jobs.filter(job=>!results[key(job)]).slice(0,2).map(job=><Probe key={revision+key(job)} job={job} reload={revision>0} done={done}/>)}
    <div className="panel-head flex-wrap">
      <div className="line flex-wrap"><h2>公司研究发现</h2><small>{group.name}与持仓</small></div>
      <div className="line gap4">
        {total>batchSize&&<><button className="icon" aria-label="上一批公司" disabled={!start} onClick={()=>pager(-1)}><ChevronLeft size={15}/></button>
          <small>{start+1}–{end} / {total} 家</small>
          <button className="icon" aria-label="下一批公司" disabled={end>=total} onClick={()=>pager(1)}><ChevronRight size={15}/></button></>}
        <button className="icon" aria-label="刷新公司研究" title="刷新本批财报与研报" disabled={loading||!jobs.length} onClick={retry}>
          <RefreshCw size={15} className={loading?'spin':''}/>
        </button>
      </div>
    </div>
    {visible.map(item=><Insight key={item.code+':'+item.kind} item={item} company={issuer(item.code)}/>)}
    {!visible.length&&<div role="status" className="sig-empty">{loading?'正在核对 '+codes.length+' 家公司的财报与同期数据…':
      !codes.length?'当前分组和持仓没有可分析的公司，指数不纳入财报比较。':
      unavailable.length?'本批数据不足，暂时无法进行可靠的同期比较。':'本批没有满足条件的可比财报或预测修订。'}</div>}
    {!!jobs.length&&<div className="sig-status">
      <details>
        <summary>
          <span role="status">{loading?'正在核对 '+completed+' / '+jobs.length+' 项':'财报 '+freshRows.length+' / '+codes.length+' 家'}
            {!!forecastCount&&!loading&&'　研报 '+current.filter(x=>x.task.kind==='reports'&&!x.error).length+' / '+forecastCount+' 家'}
          </span>
          {!!unavailable.length&&<span className="warning">{unavailable.length} 项不可用</span>}
          {!!delayed.length&&<span className="warning">{delayed.length} 项过期</span>}
          <span>范围与来源</span><ChevronDown size={12}/>
        </summary>
        <p>本批按持仓与当前自选顺序交替取公司，排除指数并去重。财报优先展示最新可比期间。研报取本批前 3 家 A 股，按同机构同财年的每股收益预测比较。</p>
        <p>优先列出归母与扣非方向相反、机构集中修订、银行指标和现金流差异。每家公司及每类变化优先展示一条，默认最多 5 条。历史财报可能重述。</p>
        <ul>{jobs.map(job=>{
          const r=results[key(job)]
          return <li key={key(job)}><b>{issuer(job.code)}　{job.kind==='reports'?'研报':'财报'}</b>
            <span className={r?.error||r?.stale?'warning':''}>{!r?'等待数据':r.error||
              [r.items[0]?.source||'未触发规则',when(r.fetched),r.stale?'过期缓存':'',r.warning].filter(Boolean).join('　')}</span>
          </li>
        })}</ul>
      </details>
      {all.length>5&&<button className="link" onClick={()=>expand(!more)}>{more?'收起':'全部 '+all.length+' 条'}</button>}
    </div>}
  </section>
}

export function Signals(){
  const {group,desk}=useDesk()
  const [pos,move]=useState({group:'',page:0})
  const all=coverage(group.codes,Object.keys(desk.positions))
  const page=pos.group===group.id?Math.min(pos.page,Math.max(0,Math.ceil(all.length/batchSize)-1)):0
  const start=page*batchSize,end=Math.min(all.length,start+batchSize)
  const codes=all.slice(start,end)
  return <Batch key={codes.join(',')} codes={codes} start={start} end={end} total={all.length}
    pager={step=>move({group:group.id,page:page+step})}/>
}
