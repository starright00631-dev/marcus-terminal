import {useEffect,useRef,useState,useId} from 'react'
import type {ReactNode} from 'react'
import {AlertCircle,Check,ChevronDown,Download,LoaderCircle,Plus,RefreshCw,Search,Star,X} from 'lucide-react'
import {useData,message} from './api'
import type {Resource,Security} from './api'
import {useDesk} from './workspace'
import {directSymbol,isCN,label,ranked,dayTime} from './model'

export function Dialog({title,close,children,wide=false}:{title:string;close:()=>void;children:ReactNode;wide?:boolean}){
  const ref=useRef<HTMLDialogElement>(null),id=useId()
  useEffect(()=>{const el=ref.current;el?.showModal();return()=>el?.close()},[])
  return <dialog ref={ref} className={'dialog'+(wide?' wide':'')} aria-labelledby={id} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===ref.current){const r=ref.current.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close()}}}>
    <header><h2 id={id}>{title}</h2><button className="icon" aria-label="关闭" onClick={close}><X size={18}/></button></header>
    <div className="dialog-body">{children}</div>
  </dialog>
}

export function Finder({onSelect,placeholder='代码 / 名称 / 拼音',main=false,auto=false}:{onSelect:(s:Security)=>void;placeholder?:string;main?:boolean;auto?:boolean}){
  const {directory,desk}=useDesk()
  const [input,set]=useState(''),[active,focus]=useState(false),[idx,select]=useState(0),[term,search]=useState('')
  const ref=useRef<HTMLInputElement>(null),list=useRef<HTMLDivElement>(null),id=useId()
  const query=input.trim()
  const remote=useData<Security[]>(term&&query===term?'/api/search?q='+encodeURIComponent(term):null)
  const options=active?ranked(query,[...(remote.data||[]),...directory],['600519','000333','300750','hk00700','usAAPL']):[]
  if(remote.data)for(const r of remote.data)if(!options.some(o=>o.code===r.code)&&options.length<18)options.push(r)
  const direct=directSymbol(query)
  if(direct&&query.length>1&&!options.some(o=>o.code===direct)&&(!isCN(direct)||query.length>=6))
    options.push({code:direct,name:'按代码查询'})
  const selected=Math.min(idx,options.length-1)
  function choose(s?:Security) {
    if(!s)return
    set('');select(0);focus(false);ref.current?.blur();onSelect(s)
  }
  useEffect(()=>{
    if(!main)return
    const key=(e:KeyboardEvent)=>{
      const editing=e.target instanceof HTMLElement&&e.target.matches('input,textarea,select,[contenteditable]')
      if(document.querySelector('dialog[open]'))return
      if((e.key==='/'&&!editing)||((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k')){
        e.preventDefault();ref.current?.focus();ref.current?.select()
      }
    }
    window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)
  },[main])
  useEffect(()=>{
    if(!active||query.length<2||/^\d{6}$/.test(query)||!(/^[\w. \-\u3400-\u9fff]+$/.test(query))){search('');return}
    const t=setTimeout(()=>search(query),350)
    return()=>clearTimeout(t)
  },[active,query])
  useEffect(()=>{list.current?.children[selected]?.scrollIntoView({block:'nearest'})},[selected])
  return <div className={'finder '+(main?'main-finder':'')}>
    <Search size={17}/><input autoFocus={auto} maxLength={46} ref={ref} value={input} onFocus={()=>focus(true)}
      aria-label={main?'搜索证券':placeholder} role="combobox" aria-expanded={active} aria-controls={id} aria-autocomplete="list" autoComplete="off"
      aria-activedescendant={active&&selected>=0?id+selected:undefined} onBlur={()=>focus(false)}
      onChange={e=>{set(e.target.value);select(0);focus(true)}} placeholder={placeholder} onKeyDown={e=>{
        if(e.nativeEvent.isComposing)return
        if(e.key==='Escape'){e.preventDefault();ref.current?.blur()}
        if(e.key==='Enter'){e.preventDefault();choose(options[selected])}
        if(['ArrowDown','ArrowUp'].includes(e.key)&&options.length){e.preventDefault();select((selected+(e.key==='ArrowDown'?1:-1)+options.length)%options.length)}
      }}/>
    {main&&!active&&<kbd>Ctrl K</kbd>}
    {active&&<div id={id} className="results" role="listbox" onMouseDown={e=>e.preventDefault()}>
      <div className="result-caption">{query?'匹配证券':'常用证券'}{remote.loading&&<LoaderCircle className="spin" size={13}/>}</div>
      <div ref={list}>{options.map((s,i)=><button type="button" role="option" aria-selected={selected===i} id={id+i} key={s.code} className={selected===i?'chosen':''}
        onClick={()=>choose(s)}><span>{s.name}</span><small>{label(s.code)}</small>{desk.groups.some(g=>g.codes.includes(s.code))&&<Star size={13} className="gold" fill="currentColor"/>}</button>)}</div>
      {!options.length&&<div className="result-caption">{remote.loading?'正在查找…':'没有匹配项，请尝试证券代码'}</div>}
    </div>}
  </div>
}
export function Follow({code,compact=false}:{code:string;compact?:boolean}){
  const {inGroup,toggle,name}=useDesk()
  const watched=inGroup(code),title=(watched?'移出自选 ':'加入自选 ')+name(code)
  return <button type="button" className={compact?'star':'btn'} aria-label={title} title={title} onClick={e=>{e.stopPropagation();toggle(code)}}>
    <Star size={compact?15:16} fill={watched?'currentColor':'none'} className={watched?'gold':''}/>{!compact&&(watched?'已自选':'加自选')}</button>
}
export function Load<T>({r,empty='加载数据中…'}:{r:Resource<T>;empty?:string}){
  if(!r.data)return <div className="loading" role="status">{r.error?<><AlertCircle size={16}/>{r.error}<Refresh r={r}/></>:<><LoaderCircle size={17} className="spin"/>{empty}</>}</div>
  return r.meta?.stale||r.error||r.meta?.warning?<div className="caution" role="status">{r.meta?.stale?'使用 '+dayTime(r.meta.fetched)+' 缓存。':''}{r.error||r.meta?.warning}<Refresh r={r}/></div>:null
}
export function Refresh<T>({r,text=''}:{r:Resource<T>;text?:string}){return <button className={text?'btn':'icon'} disabled={r.loading} title="刷新" aria-label={text||'刷新'} onClick={r.refresh}><RefreshCw size={15} className={r.loading?'spin':''}/>{text}</button>}
export function Export({run,text='导出 Excel',compact=false,disabled=false}:{run:()=>Promise<void>;text?:string;compact?:boolean;disabled?:boolean}){
  const [loading,set]=useState(false)
  const {notify}=useDesk()
  return <button disabled={loading||disabled} className={compact?'icon':'btn'} title={text} aria-label={text} onClick={async()=>{
    set(true);try{await run()}catch(e){notify(message(e))}finally{set(false)}
  }}>{loading?<LoaderCircle size={15} className="spin"/>:<Download size={15}/>}{!compact&&text}</button>
}
export function GroupMenu(){
  const {desk,group,patch,notify}=useDesk()
  const [show,toggle]=useState(false),[title,set]=useState('')
  const [edit,rename]=useState(false)
  const submit=()=>{
    const name=title.trim()
    if(!name||desk.groups.some(g=>g.name===name)){notify('请输入不同的分组名称');return}
    const id=crypto.randomUUID()
    if(edit)patch({groups:desk.groups.map(g=>g.id===desk.active?{...g,name}:g)})
    else patch({groups:[...desk.groups,{id,name,codes:[]}],active:id})
    set('');rename(false);toggle(false)
  }
  return <><button className="group-trigger" onClick={()=>toggle(true)}>{group.name}<ChevronDown size={15}/></button>
    {show&&<Dialog title="管理自选分组" close={()=>{toggle(false);rename(false);set('')}}>
      <div className="group-manage">{desk.groups.map(g=><button key={g.id} onClick={()=>{patch({active:g.id});toggle(false);rename(false);set('')}}>
        <span>{g.name}　{g.codes.length}</span>{g.id===desk.active&&<Check size={16}/>}</button>)}</div>
      <form className="line" onSubmit={e=>{e.preventDefault();submit()}}>
        <input className="field grow" maxLength={14} value={title} onChange={e=>set(e.target.value)} placeholder={edit?'修改当前分组名':'新分组名称'}/>
        <button className="btn primary" disabled={!title.trim()||(!edit&&desk.groups.length>=25)}><Plus size={14}/>{edit?'保存':'新建'}</button>
      </form>
      <div className="actions"><button className="btn" onClick={()=>{rename(!edit);set(edit?'':group.name)}}>{edit?'取消重命名':'重命名当前分组'}</button>
      {desk.groups.length>1&&<button className="btn" onClick={()=>{
        if(confirm('删除分组「'+group.name+'」及其中的自选记录？持仓和笔记仍会保留。')){
          const groups=desk.groups.filter(g=>g.id!==group.id);patch({groups,active:groups[0].id});toggle(false);set('');rename(false)
        }}}>删除当前分组</button>}</div>
    </Dialog>}
  </>
}
