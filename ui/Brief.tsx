import {useState} from 'react'
import {Copy,Download,NotebookPen,Printer,RefreshCw} from 'lucide-react'
import type {Bars, Resource} from './api'
import {download,exportBook,useData} from './api'
import {Export} from './Common'
import {barsPath,isCN,label} from './model'
import {useDesk} from './workspace'
import type {Financials} from './Finance'
import type {Overview} from './GlobalFinance'
import type {Filings,Reports} from './Research'
import {makeBrief,markdown,sheetsFor,type Source} from './briefData'
import './brief.css'

type Feed=[string,Resource<unknown>,string,string?]
function stateOf([label,r,name,url]:Feed):Source{
  const problem=!!(r.meta?.stale||r.error||r.meta?.warning||!r.data)
  const state=r.error||r.meta?.warning||(r.meta?.stale?'过期缓存':r.loading?'取数中':r.meta?.cached?'本机缓存':'已获取')
  return {label,problem,source:name||'—',state,stamp:r.meta?.fetched?.slice(0,19).replace('T',' ')||'—',url}
}

export function Brief({code}:{code:string}){
  const {name,desk,quotes,quoteResource,market,factors,editNote,notify,open}=useDesk()
  const cn=isCN(code),q=quotes.get(code)
  const bars=useData<Bars>(barsPath(code))
  const finance=useData<Financials>(cn?'/api/financials?code='+code:null)
  const foreign=useData<Overview>(cn?null:'/api/global?code='+code)
  const filings=useData<Filings>(cn?'/api/filings?code='+code:null)
  const reports=useData<Reports>(cn?'/api/reports?code='+code:null)
  const [personal,include]=useState(false)
  const feeds:Feed[]=[['报价',quoteResource.data?.find(x=>x.code===code)?quoteResource:market,q?.source||'行情源'],['日线',bars,bars.data?.source||'行情源']]
  if(cn)feeds.push(['财务',finance,finance.data?.source||'东方财富',finance.data?.url],
    ['市场行情',market,'腾讯 / 东方财富'],['同行财务',factors,factors.data?.source||'东方财富'],
    ['披露',filings,filings.data?.source||'巨潮资讯',filings.data?.url],['盈利预期',reports,reports.data?.source||'东方财富',reports.data?.url])
  else feeds.push(['财务',foreign,foreign.data?.source||'东方财富',foreign.data?.profile.url],['披露',foreign,foreign.data?.filingSource||'披露源',foreign.data?.filingLink])
  const sources=feeds.map(stateOf)
  if(!q||!q.price)sources[0]={...sources[0],problem:true,state:'缺少该证券有效报价'}
  const warnings=[...new Set([...(finance.data?.issues??[]),...(foreign.data?.warnings??[]),reports.data?.note].filter(Boolean))]
  for(const warning of warnings)sources.push({label:'数据提示',source:'来源说明',stamp:'',state:warning!,problem:true})
  const notes=desk.notes.filter(n=>n.code===code).slice(0,3)
  const brief=makeBrief({code,q,name:name(code),bars:bars.data,cn:finance.data,global:foreign.data,filings:filings.data,
    reports:reports.data,market:market.data,factors:factors.data,sources,notes:personal?notes:[],saved:personal?desk.valuations[code]:undefined})
  const text=markdown(brief),file='Marcus-'+label(code)+'-'+brief.day
  const active=feeds.filter(([,r])=>r.loading)
  const problems=sources.filter(s=>s.problem)
  const unavailable=!brief.sections.length
  function toNote(){
    if(text.length>20000){notify('含个人记录的简报过长，请取消勾选或下载文件');return}
    editNote(code,text)
  }
  return <article className="panel brief-page">
    <header className="brief-heading">
      <div><h2>{brief.title}</h2><p>{brief.day} · {brief.foot}</p></div>
      <div className="line flex-wrap brief-actions">
        <button className="icon" title="更新资料" disabled={!!active.length} onClick={()=>{for(const r of new Set(feeds.map(f=>f[1])))r.refresh()}}><RefreshCw size={15}/></button>
        <button className="btn" disabled={unavailable} onClick={()=>navigator.clipboard.writeText(text).then(()=>notify('已复制简报和来源')).catch(()=>notify('无法访问剪贴板，可下载 Markdown 文件'))}><Copy size={14}/>复制</button>
        <button className="btn" disabled={unavailable} onClick={()=>download(file+'.md',new Blob([text],{type:'text/markdown;charset=utf-8'}))}><Download size={14}/>Markdown</button>
        <Export disabled={unavailable} run={()=>exportBook(file,sheetsFor(brief))}/>
        <button className="btn" disabled={unavailable} onClick={()=>window.print()}><Printer size={14}/>打印 / PDF</button>
        <button className="btn primary" disabled={unavailable} onClick={toNote}><NotebookPen size={14}/>存到笔记</button>
      </div>
    </header>
    {(notes.length>0||desk.valuations[code])&&<label className="brief-toggle line"><input type="checkbox" checked={personal} onChange={e=>include(e.target.checked)}/>在简报与导出中加入{notes.length?'最近 '+notes.length+' 条个人笔记':''}{notes.length&&desk.valuations[code]?'和':''}{desk.valuations[code]?'个人估值假设':''}</label>}
    {active.length>0?<div className="info-line" role="status">正在更新 {active.map(([k])=>k).join('、')}，当前可导出已取得的部分。</div>:
     problems.length>0&&<p className="caution">部分资料缺失或需要核对。详见文末来源记录。</p>}
    <div className="brief-columns">{brief.sections.map(s=><section key={s.heading} className="brief-item">
      <h3>{s.heading}</h3>
      {s.facts.length>0&&<dl>{s.facts.map(d=><div key={d.field}><dt>{d.field}</dt><dd>{d.shown}</dd><small>{d.context}</small></div>)}</dl>}
      {s.lines.map((line,i)=><p key={i}>{line}</p>)}
      {s.references.map((r,i)=><a key={i} href={r.url} target="_blank" rel="noreferrer"><time>{r.day}</time>{r.title}</a>)}
    </section>)}</div>
    <section className="brief-sources"><div className="between flex-wrap"><h3>来源及缺项</h3>
      <div className="line brief-actions">
        <button className="link" onClick={()=>open(code,'finance')}>查财务原值</button>
        {cn&&<button className="link" onClick={()=>open(code,'reports')}>核对原始公告</button>}
      </div></div>
      <div className="table-scroll"><table className="data-table"><thead><tr><th>项目</th><th>来源</th><th>本机取数时间（北京时间）</th><th>状态</th></tr></thead>
        <tbody>{sources.map((s,i)=><tr key={i}><td>{s.label}</td><td>{s.url?<a href={s.url} target="_blank" rel="noreferrer">{s.source}</a>:s.source}</td>
          <td>{s.stamp}</td><td className={s.problem?'warning':''}>{s.state}</td></tr>)}</tbody></table></div>
    </section>
  </article>
}
