import {useCallback,useEffect,useMemo,useSyncExternalStore} from 'react'

export type Quote = {
  code:string; name:string; currency:string; day:string; time:string; source:string;
  price:number|null;change:number|null;pct:number|null;prev:number|null;
  open:number|null;high:number|null;low:number|null;volume:number|null;amount:number|null;
  cap:number|null;floatCap:number|null;pe:number|null;pb:number|null;turnover:number|null;
}
export type Security = {code:string; name:string; py?:string}
export type Factor = {
  code:string;name:string;period:string;filed:string;updated:string;sector:string;board:string
  roe:number|null;revenue:number|null;profit:number|null;revenueYoY:number|null;profitYoY:number|null
  gross:number|null;eps:number|null;bps:number|null;cashPS:number|null
}
export type Market = {rows:Quote[],day:string,total:number,received:number}
export type Factors = {rows:Factor[],period:string,total:number,source:string}
export type Bar = {date:string;open:number;high:number;low:number;close:number;volume:number|null;amount:number|null}
export type Bars = {rows:Bar[];adjustment:'raw'|'qfq';source:string}
export type Meta = {fetched:string;cached:boolean;stale:boolean;warning?:string}
export type Packet<T> = Meta & {data:T}
type Status<T> = {data:T|undefined;loading:boolean;error:string;meta?:Meta}
export type Resource<T> = Status<T> & {refresh:()=>void}

export async function json<T>(path:string,body?:unknown):Promise<T>{
  const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  let value
  try {value=await response.json()} catch {throw new Error('本地服务未响应，请检查终端是否已启动')}
  if(!response.ok) throw new Error(value.error||'请求失败，请重试')
  return value as T
}
export function message(e:unknown) {
  return e instanceof TypeError ? '无法连接本地服务' : e instanceof Error?e.message:'请求失败'
}
function entry(path:string|null){
  let state: Status<unknown>={data:undefined,loading:Boolean(path),error:''}
  let touched=0, pending:Promise<void>|null=null
  const watchers=new Set<()=>void>()
  const emit=(s:Status<unknown>)=>{state=s;watchers.forEach(fn=>fn())}
  const load=(force=false)=>{
    if(!path || pending || (!force && Date.now()-touched<15000)) return pending
    emit({...state,loading:true,error:''})
    const url=force?path+(path.includes('?')?'&':'?')+'refresh=1':path
    pending=json<Packet<unknown>>(url).then(({data,...meta})=>{
      touched=Date.now()
      emit({data,meta,loading:false,error:''})
    }).catch(e=>{
      emit({...state,loading:false,error:message(e),meta:state.meta?{...state.meta,stale:true}:undefined})
    }).finally(()=>{pending=null})
    return pending
  }
  return {subscribe:(fn:()=>void)=>{watchers.add(fn); return ()=>{watchers.delete(fn)}},
    active:()=>watchers.size>0||!!pending, read:()=>state,load}
}
const entries=new Map<string|null,ReturnType<typeof entry>>()
function resource(path:string|null) {
  let item=entries.get(path)
  if(!item) {
    item=entry(path);entries.set(path,item)
    if(entries.size>100) for(const [key,val] of entries){
      if(!val.active() && key!==path) entries.delete(key)
      if(entries.size<=75)break
    }
  }
  return item
}
export function useData<T>(path:string|null,checkEvery=0):Resource<T> {
  const item=useMemo(()=>resource(path),[path])
  const status=useSyncExternalStore(item.subscribe,item.read) as Status<T>
  useEffect(()=>{void item.load()},[item])
  useEffect(()=>{
    if(!path||!checkEvery)return
    let last=Date.now()
    const check=()=>{
      if(!document.hidden&&Date.now()-last>=checkEvery-100){
        last=Date.now()
        // Recheck the local service. It applies the provider's per-dataset TTL.
        void item.load()
      }
    }
    const timer=setInterval(check,checkEvery)
    document.addEventListener('visibilitychange',check)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',check)}
  },[path,item,checkEvery])
  const refresh=useCallback(()=>{void item.load(true)},[item])
  return {...status,refresh}
}
export function download(name:string,blob:Blob) {
  const href=URL.createObjectURL(blob)
  const a=document.createElement('a')
  a.href=href;a.download=name;a.click()
  setTimeout(()=>URL.revokeObjectURL(href),30000)
}
export type Sheet = {name:string;rows:(string|number|null)[][]}
export async function exportBook(name:string,sheets:Sheet[]):Promise<void> {
  const res=await fetch('/api/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sheets})})
  if(!res.ok)throw new Error((await res.json()).error||'导出失败')
  download(name.replace(/\.xlsx$/i,'')+'.xlsx',await res.blob())
}
