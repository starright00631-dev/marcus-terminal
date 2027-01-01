import {createContext,useCallback,useContext,useEffect,useRef,useState} from 'react'
import type {ReactNode} from 'react'
import {json,message,download} from './api'
import type {Factor,Quote,Market,Factors,Resource,Security} from './api'
import {initial,isCode,isoDay,number,ruleFields} from './model'
import type {Desk,OpenStock,Patch,Page,WatchGroup,Note,Nav} from './model'

type Workspace={
  nav:Nav;desk:Desk;patch:Patch;group:WatchGroup
  open:OpenStock;page:(page:Page)=>void;toggle:(code:string)=>void
  compare:(codes:string[])=>void;editNote:(code:string,text?:string,note?:Note)=>void
  name:(c:string)=>string;inGroup:(code:string)=>boolean
  quotes:Map<string,Quote>;quoteResource:Resource<Quote[]>;market:Resource<Market>;factors:Resource<Factors>
  factorMap:Map<string,Factor>;directory:Security[];notify:(text:string)=>void
}
export const WorkspaceContext=createContext<Workspace|null>(null)
export function useDesk(){const value=useContext(WorkspaceContext);if(!value)throw Error('工作区尚未加载');return value}

export function checkDesk(d:Desk){
  const str=(s:unknown)=>typeof s==='string'
  const map=(x:unknown)=>x&&typeof x==='object'&&!Array.isArray(x)
  const date=(d:string)=>str(d)&&/^\d{4}-\d\d-\d\d/.test(d)
  const codes=(cs:string[])=>Array.isArray(cs)&&cs.length<=120&&new Set(cs).size===cs.length&&cs.every(isCode)
  try {
    return !!(d?.schema===1&&d.groups?.some(g=>g.id===d.active)&&d.groups.length<=25&&
    d.groups.every(g=>str(g.name)&&g.name.trim()&&str(g.id)&&codes(g.codes))&&
    codes(d.peer)&&d.peer.length<=8&&map(d.positions)&&Object.keys(d.positions).length<=100&&
    Object.entries(d.positions).every(([c,h])=>isCode(c)&&number(h.shares)&&number(h.cost)&&h.shares>0&&h.cost>=0&&/^[A-Z]{3}$/.test(h.currency))&&
    Array.isArray(d.rules)&&d.rules.every(r=>str(r.id)&&isCode(r.code)&&Object.hasOwn(ruleFields,r.field)&&['lte','gte'].includes(r.op)&&number(r.value))&&
    Array.isArray(d.notes)&&d.notes.every(n=>str(n.id)&&isCode(n.code)&&str(n.text)&&date(n.at)&&str(n.due)&&typeof n.done==='boolean')&&
    map(d.valuations)&&Object.entries(d.valuations).every(([c,v])=>isCode(c)&&map(v)&&Object.values(v).every(x=>str(x)||number(x)))&&
    (d.scenarios===undefined||(map(d.scenarios)&&Object.entries(d.scenarios).every(([c,slots])=>
      isCode(c)&&map(slots)&&Object.entries(slots).every(([name,v])=>
       ['low','base','high'].includes(name)&&map(v)&&Object.values(v).every(x=>str(x)||number(x))))))&&
    Array.isArray(d.screens)&&d.screens.every(s=>str(s.name)&&str(s.criteria.period)&&str(s.criteria.sector)&&str(s.criteria.board)&&str(s.criteria.sort)&&
      Array.isArray(s.criteria.filters)&&s.criteria.filters.every(f=>str(f.field)&&str(f.max)&&str(f.min)))&&
    map(d.names)&&Object.entries(d.names).every(([c,n])=>isCode(c)&&str(n)))
  }catch{return false}
}
export function backup(desk:Desk){
  download('Marcus-研究备份-'+isoDay()+'.json',new Blob([JSON.stringify(desk,null,2)],{type:'application/json'}))
}
export function useWorkspace(){
  const [desk,setDesk]=useState<Desk>(initial)
  const [state,change]=useState<'loading'|'ready'|'saving'|'error'|'blocked'>('loading')
  const [error,setError]=useState('')
  const version=useRef(0),latest=useRef(initial),dirty=useRef(false),writing=useRef(false)
  useEffect(()=>{
    let mounted=true
    json<{version:number;data:Desk|null}>('/api/workspace').then(r=>{
      if(!mounted)return
      if(r.data!==null&&!checkDesk(r.data))throw Error('本地工作区格式不兼容，已停止写入。')
      version.current=r.version;latest.current=r.data||initial
      setDesk(latest.current);change('ready')
    }).catch(e=>{if(mounted){change('blocked');setError(message(e))}})
    const warn=(e:BeforeUnloadEvent)=>{if(dirty.current||writing.current){e.preventDefault();e.returnValue=true}}
    window.addEventListener('beforeunload',warn)
    return ()=>{mounted=false;window.removeEventListener('beforeunload',warn)}
  },[])
  const flush=useCallback(async()=>{
    if(writing.current)return
    writing.current=true;change('saving')
    try{
      while(dirty.current){
        const data=latest.current;dirty.current=false
        const r=await json<{version:number}>('/api/workspace',{version:version.current,data})
        version.current=r.version
      }
      change('ready');setError('')
    }catch(e){dirty.current=true;change('error');setError(message(e))}
    finally{writing.current=false}
  },[])
  const patch=useCallback<Patch>(input=>{
    const d=latest.current, next={...d,...(typeof input==='function'?input(d):input)}
    if(!checkDesk(next))throw Error('无法保存无效的工作区')
    latest.current=next;dirty.current=true;setDesk(next);void flush()
  },[flush])
  return {desk,state,error,patch,flush}
}

export function Guard({blocked,retry,children}:{blocked:string;retry:()=>void;children:ReactNode}){
  return blocked?<div className="startup"><img src="/mark.svg" width="42" alt=""/><strong>Marcus 投研终端</strong>
    <p>{blocked}</p><button className="btn" onClick={retry}>重新连接</button></div>:children
}
