import {useState,useEffect} from 'react'
import {BellPlus,Check,NotebookPen,Pencil,Trash2} from 'lucide-react'
import {useDesk} from './workspace'
import {Dialog,Export,Finder} from './Common'
import {WatchFeed} from './WatchFeed'
import {Changes} from './Changes'
import {Library} from './Library'
import {Review} from './Review'
import {Calendar} from './Calendar'
import {exportBook,download} from './api'
import {fmt,evaluateRule,isCN,isoDay,label,ruleFields,uid} from './model'
import type {Note,Rule} from './model'

export type Draft={code:string;text:string;note?:Note}
export function NoteEditor({draft,close}:{draft:Draft;close:()=>void}){
  const {desk,patch,notify,name,quotes}=useDesk()
  const [value,set]=useState(draft.text),[due,when]=useState(draft.note?.due||'')
  const quote=quotes.get(draft.code),existing=draft.note
  return <Dialog title={existing?'修改笔记':'写研究笔记'} close={close}>
    <form className="form-stack" onSubmit={e=>{
      e.preventDefault()
      if(!value.trim())return
      const n:Note=existing?{...existing,text:value.trim(),due}:{code:draft.code,id:uid(),text:value.trim(),due,done:false,
        at:new Date().toISOString(),price:quote?.price??null,day:quote?.day}
      patch({notes:existing?desk.notes.map(x=>x.id===n.id?n:x):[n,...desk.notes],
        names:{...desk.names,[n.code]:name(n.code)}});notify('笔记已保存到研究跟踪');close()
    }}>
      <div className="between"><b>{name(draft.code)}　{label(draft.code)}</b>{quote&&<span className="muted">{quote.day}　{fmt(quote.price)} {quote.currency}</span>}</div>
      <textarea rows={10} className="field" aria-label="笔记内容" autoFocus maxLength={20000} placeholder="记录证据、判断和什么情况会改变你的想法…" value={value} onChange={e=>set(e.target.value)}/>
      <label className="line">下次复核（可选）<input type="date" className="field" value={due} onChange={e=>when(e.target.value)}/></label>
      <div className="actions"><button type="button" className="btn" onClick={close}>取消</button><button className="btn primary" disabled={!value.trim()}>保存笔记</button></div>
    </form>
  </Dialog>
}
export function RuleEditor({close,initial}:{initial:string;close:()=>void}){
  const {desk,patch,name,notify}=useDesk()
  const [code,select]=useState(initial),[field,key]=useState<Rule['field']>('price'),[op,change]=useState<Rule['op']>('gte'),[limit,set]=useState('')
  return <Dialog title="添加跟踪条件" close={close}>
    <form className="form-stack" onSubmit={e=>{
      e.preventDefault()
      if(!limit||!Number.isFinite(+limit))return
      if(desk.rules.length>=100){notify('最多 100 个跟踪条件');return}
      const rule:Rule={id:uid(),code,field,op,value:+limit,created:isoDay()}
      patch({rules:[rule,...desk.rules],names:{...desk.names,[code]:name(code)}})
      notify('已添加到研究跟踪');close()
    }}>
      <b>{name(code)}　{label(code)}</b><Finder placeholder="切换证券" onSelect={s=>{select(s.code);key('price')}}/>
      <div className="line flex-wrap">
        <select className="field" aria-label="跟踪指标" value={field} onChange={e=>key(e.target.value as Rule['field'])}>{Object.entries(ruleFields).filter(([k])=>isCN(code)||['price','pct'].includes(k)).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select>
        <select className="field" aria-label="触发条件" value={op} onChange={e=>change(e.target.value as Rule['op'])}><option value="gte">≥</option><option value="lte">≤</option></select>
        <input className="field limit-value" type="number" step="any" required placeholder="阈值" value={limit} onChange={e=>set(e.target.value)}/>{field==='price'?'交易币种':'%'}
      </div>
      <p className="muted">终端打开并更新数据时检查当前值。财务指标按最新累计报表，提示仅在终端中显示。</p>
      <div className="actions"><button type="button" className="btn" onClick={close}>取消</button><button className="btn primary">保存条件</button></div>
    </form>
  </Dialog>
}
function linkedText(text:string){
  return text.split(/(https:\/\/[a-z0-9.-]+\/[^\s，。；）】>]+)/gi).map((part,i)=>i%2===1?<a key={i} target="_blank" rel="noreferrer" href={part}>{part}</a>:part)
}
function NoteList({code}:{code?:string}){
  const {desk,editNote,open,patch,name,nav}=useDesk()
  const [text,search]=useState(''),[mode,filter]=useState('all')
  const items=desk.notes.filter(n=>(!code||n.code===code)&&((mode==='all')||(mode==='due'&&n.due&&n.due<=isoDay()&&!n.done)||(mode==='todo'&&!n.done)||(mode==='done'&&n.done))&&(n.text+n.code+name(n.code)).toLowerCase().includes(text.toLowerCase().trim()))
  const md=()=>items.map(n=>'## '+name(n.code)+' · '+label(n.code)+'\n\n'+n.at+(n.day?'　记录时报价 '+n.day+' '+fmt(n.price):'')+(n.due?'　复核 '+n.due:'')+(n.done?'　已复核':'')+'\n\n'+n.text).join('\n\n---\n\n')
  return <section className="panel">
    <div className="panel-head flex-wrap"><h2>研究笔记　{items.length}</h2>
      <div className="line flex-wrap">
        <button className="btn" disabled={!items.length} onClick={()=>download('Marcus-'+(code||'笔记')+'-'+isoDay()+'.md',new Blob([md()],{type:'text/markdown'}))}>导出 Markdown</button>
        <button className="btn primary" onClick={()=>editNote(code||nav.code)}><NotebookPen size={15}/>写笔记</button>
      </div>
    </div>
    <div className="note-filter line flex-wrap">
      <input className="field grow" type="search" placeholder="按证券或笔记内容检索" value={text} onChange={e=>search(e.target.value)}/>
      <div className="switch">{Object.entries({all:'全部',due:'已到期',todo:'待复核',done:'已复核'}).map(([k,v])=><button key={k} className={mode===k?'on':''} onClick={()=>filter(k)}>{v}</button>)}</div>
    </div>
    {items.map(n=><article key={n.id} className="note-entry">
      <div className="between flex-wrap"><div className="line flex-wrap"><button className="link" onClick={()=>open(n.code)}>{name(n.code)}</button>
        <small>{new Date(n.at).toLocaleString('zh-CN',{hour12:false})}{n.day&&'　报价 '+n.day+' '+fmt(n.price)}</small>
        {n.due&&<span className={!n.done&&n.due<=isoDay()?'warning':'muted'}>复核日 {n.due}</span>}</div>
        <div className="line gap4">
          <button className="btn small" onClick={()=>patch({notes:desk.notes.map(x=>x===n?{...x,done:!x.done}:x)})}><Check size={14}/>{n.done?'已复核':'完成复核'}</button>
          <button className="icon" title="修改笔记" onClick={()=>editNote(n.code,n.text,n)}><Pencil size={14}/></button>
          <button className="icon" title="删除笔记" onClick={()=>{if(confirm('删除这条笔记？'))patch({notes:desk.notes.filter(x=>x!==n)})}}><Trash2 size={15}/></button>
        </div>
      </div><p>{linkedText(n.text)}</p>
    </article>)}
    {!items.length&&<div className="empty">暂无符合条件的笔记。可从公告原文、财务报表或估值页存入证据。</div>}
  </section>
}
function Rules({code}:{code?:string}){
  const {desk,patch,quotes,factorMap,name,open,nav,quoteResource,factors}=useDesk()
  const [show,toggle]=useState(false)
  const rows=desk.rules.filter(r=>!code||r.code===code).map(r=>{
    const result=evaluateRule(r,quotes.get(r.code),factorMap.get(r.code),quoteResource,factors)
    return {r,result,day:result.day,status:result.status}
  }).sort((a,b)=>Number(b.result.hit)-Number(a.result.hit))
  return <section className="panel">
    <div className="panel-head flex-wrap"><h2>跟踪条件　{rows.length}</h2><div className="line flex-wrap">
      <Export disabled={!rows.length} run={()=>exportBook('跟踪条件',[{name:'跟踪条件',rows:[['证券','指标','方向','阈值','当前值','行情日或报告期','状态','记录日'],...rows.map(x=>[label(x.r.code),ruleFields[x.r.field],x.r.op==='gte'?'≥':'≤',x.r.value,x.result.value??null,x.day||'',x.status,x.r.created])]}])}/>
      <button className="btn" onClick={()=>toggle(true)}><BellPlus size={15}/>添加条件</button></div></div>
    {rows.length?<div className="table-scroll"><table className="data-table">
      <thead><tr>{['证券','条件','当前值','行情日 / 报告期','状态','操作'].map(k=><th key={k}>{k}</th>)}</tr></thead>
      <tbody>{rows.map(({r,result,day,status})=><tr key={r.id}><td><button className="link" onClick={()=>open(r.code)}>{name(r.code)}</button></td>
        <td>{ruleFields[r.field]} {r.op==='gte'?'≥':'≤'} {r.value}{r.field==='price'?'':'%'}</td>
        <td>{fmt(result.value)}</td><td>{day||'—'}</td><td className={result.hit?'warning':''}>{status}</td><td><button className="icon" title="移除条件" onClick={()=>{if(confirm('移除跟踪条件？'))patch({rules:desk.rules.filter(x=>x.id!==r.id)})}}><Trash2 size={15}/></button></td>
      </tr>)}</tbody></table></div>:null}
    <div className="info-line">按最新可用行情和财报检查。过期缓存、缺数和备用行情暂停判断。命中条件与到期笔记计入顶部提示数。</div>
    {show&&<RuleEditor initial={code||nav.code} close={()=>toggle(false)}/>}
  </section>
}
export function Journal({code}:{code?:string}){
  const read=()=>{
    const route=location.hash.split('/')[2]||'notes'
    return !code&&['feed','changes','library','review','calendar'].includes(route)?route:'notes'
  }
  const [view,select]=useState(read)
  useEffect(()=>{
    const sync=()=>select(read())
    window.addEventListener('hashchange',sync)
    return()=>window.removeEventListener('hashchange',sync)
  },[code])
  const choose=(key:string)=>{
    select(key)
    if(!code)location.hash=location.hash.split('/').slice(0,2).join('/')+'/'+key
  }
  return <div className="stack">
    <div className="panel panel-head flex-wrap"><h1>{code?'公司研究记录':'研究跟踪'}</h1><div className="switch journal-views">
      <button className={view==='notes'?'on':''} onClick={()=>choose('notes')}>条件与笔记</button>
      <button className={view==='review'?'on':''} onClick={()=>choose('review')}>笔记复盘</button>
      {!code&&<button className={view==='feed'?'on':''} onClick={()=>choose('feed')}>自选公告</button>}
      {!code&&<button className={view==='changes'?'on':''} onClick={()=>choose('changes')}>自选变动</button>}
      {!code&&<button className={view==='calendar'?'on':''} onClick={()=>choose('calendar')}>分红日历</button>}
      <button className={view==='library'?'on':''} onClick={()=>choose('library')}>个人资料库</button>
    </div></div>
    {view==='calendar'?<Calendar/>:view==='review'?<Review key={code||'all'} code={code}/>:view==='library'?<Library code={code}/>:view==='feed'?<WatchFeed/>:view==='changes'?<Changes/>:<><Rules code={code}/><NoteList code={code}/></>}
  </div>
}
