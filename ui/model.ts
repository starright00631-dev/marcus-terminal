import type {Factor, Quote, Security, Bar, Resource, Factors} from './api'

export const indices:Record<string,string>={sh000001:'上证指数',sz399001:'深证成指',sz399006:'创业板指',sh000300:'沪深300',sh000688:'科创50',sh000905:'中证500',sz899050:'北证50',hkHSI:'恒生指数',hkHSTECH:'恒生科技指数',hkHSCEI:'恒生国企', 'us.INX':'标普500','us.IXIC':'纳斯达克','us.DJI':'道琼斯'}
export const presets:Security[]=[
  {code:'600519',name:'贵州茅台',py:'gzmt'},{code:'000333',name:'美的集团',py:'mdjt'},
  {code:'300750',name:'宁德时代',py:'ndsd'},{code:'002594',name:'比亚迪',py:'byd'},
  {code:'600036',name:'招商银行',py:'zsyh'},{code:'hk00700',name:'腾讯控股',py:'txkg'},
  {code:'usAAPL',name:'苹果',py:'pg'},{code:'usNVDA',name:'英伟达',py:'ywd'}]
export const isIndex=(code:string)=>Object.hasOwn(indices,code)
export const isCN=(code:string)=>/^\d{6}$/.test(code)
export const isGlobal=(code:string)=>code.startsWith('us')||code.startsWith('hk')
export const isCode=(c:unknown):c is string=>typeof c==='string'&&(isIndex(c)||/^(?:[036]\d{5}|92\d{4}|hk\d{5}|us[A-Z]{1,6}(?:\.[A-Z]{1,2})?)$/.test(c))
export const venue=(c:string)=>c.startsWith('hk')?'HK':c.startsWith('us')?'US':c.startsWith('6')||c.startsWith('sh')?'SH':c.startsWith('92')?'BJ':'SZ'
export const ticker=(c:string)=>isCN(c)?c:c.slice(2)
export const label=(code:string)=>ticker(code)+'.'+venue(code)
export const number=(x:unknown): x is number=>typeof x==='number'&&Number.isFinite(x)
export const fmt=(x:number|null|undefined,d=2,signed=false)=>number(x)?(signed&&x>0?'+':'')+x.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—'
export const pct=(x:number|null|undefined,signed=true)=>number(x)?fmt(x,2,signed)+'%':'—'
export const tone=(x:number|null|undefined)=>!number(x)||x===0?'':x>0?'up':'down'
export function amount(x:number|null|undefined,signed=false) {
  if(!number(x))return '—'
  const unit=Math.abs(x)>=1e12?1e12:Math.abs(x)>=1e8?1e8:Math.abs(x)>=1e4?1e4:1
  return fmt(x/unit,2,signed)+({1:'',10000:'万',100000000:'亿',1000000000000:'万亿'}[unit]||'')
}
export function median(vals:(number|null|undefined)[]) {
  const s=vals.filter(number).sort((a,b)=>a-b),i=s.length>>1
  return s.length?s.length%2?s[i]:(s[i-1]+s[i])/2:null
}
export function isoDay(offset=0){
  return new Date(Date.now()+8*3600000+offset*86400000).toISOString().slice(0,10)
}
export const dayTime=(s:string)=>s.slice(5,16).replace('T',' ')
export function shortPeriod(d?:string) {
  return d?d.slice(0,4)+({'03':'Q1','06':'H1','09':'Q1–3','12':'年报'}[d.slice(5,7)]||''):'—'
}
export const segment=(c:string)=>c.startsWith('92')?'北交所':c.startsWith('68')?'科创板':c.startsWith('30')?'创业板':c.startsWith('6')?'沪市主板':'深市主板'
export function quotesPath(codes:string[]) {
  return codes.length?'/api/quotes?codes='+Array.from(new Set(codes)).join(','):null
}
export function barsPath(c:string,adj='qfq'){return '/api/bars?code='+c+'&adjustment='+adj}

export const pages={today:'今日工作台',stock:'个股研究',screen:'市场选股',compare:'对比分析',macro:'宏观利率',portfolio:'我的组合',journal:'研究跟踪'}
export const panels={overview:'行情概览',finance:'财务分析',reports:'公告与研报',valuation:'估值推演',brief:'研究简报',calendar:'分红日历',notes:'研究笔记'}
export type Page=keyof typeof pages
export type Tab=keyof typeof panels
export type Nav={page:Page;tab:Tab;code:string}
export function readNav():Nav{
  const [p,c,t]=location.hash.slice(1).split('/')
  return {page:Object.hasOwn(pages,p)?p as Page:'today',code:isCode(c)?c:'600519',tab:Object.hasOwn(panels,t)?t as Tab:'overview'}
}
export type Holding={shares:number;cost:number;currency:string}
export type Note={id:string;code:string;text:string;at:string;due:string;done:boolean;price?:number|null;day?:string}
export type Rule={id:string;code:string;field:'price'|'pct'|'profitYoY'|'revenueYoY'|'roe';op:'gte'|'lte';value:number;created:string}
export type WatchGroup={id:string;name:string;codes:string[]}
export type Filter={field:string;min:string;max:string}
export type Screen={sector:string;board:string;noST:boolean;watch:boolean;filters:Filter[];sort:string;desc:boolean;period:string}
export type SavedScreen={name:string;criteria:Screen}
export type Scenarios=Partial<Record<'low'|'base'|'high',Record<string,string|number>>>
export type Desk={
  schema:1;groups:WatchGroup[];active:string;peer:string[];positions:Record<string,Holding>
  notes:Note[];rules:Rule[];valuations:Record<string,Record<string,number|string>>;screens:SavedScreen[]
  names:Record<string,string>;scenarios?:Record<string,Scenarios>
}
export const initial:Desk={schema:1,groups:[{id:'home',name:'我的自选',codes:presets.map(s=>s.code)}],active:'home',
  peer:['600519','000858','000568'],positions:{},notes:[],rules:[],valuations:{},screens:[],
  names:Object.fromEntries(presets.map(s=>[s.code,s.name]))}
export const uid=()=>crypto.randomUUID()
export type Patch=(change:Partial<Desk>|((old:Desk)=>Partial<Desk>))=>void
export type OpenStock=(code:string,tab?:Tab)=>void
export type Merged={code:string;name:string;q?:Quote;f?:Factor}
export const hitRule=(r:Rule,s:Merged)=>{
  const v=r.field==='price'||r.field==='pct'?s.q?.[r.field]:s.f?.[r.field]
  return {value:v,hit:number(v)?(r.op==='gte'?v>=r.value:v<=r.value):null}
}
export function evaluateRule(r:Rule,q:Quote|undefined,f:Factor|undefined,prices:Resource<Quote[]>,fundamentals:Resource<Factors>){
  const cash=r.field==='price'||r.field==='pct'
  const source=cash?prices:fundamentals
  const stale=!!(source.meta?.stale||source.error||(cash&&q&&!prices.data?.some(x=>x.code===r.code)))
  const {value,hit}=hitRule(r,{code:r.code,name:r.code,q,f})
  const day=cash?q?.day:f?.period
  const status=hit===null?'缺少数据':stale?'缓存 · 暂停判断':!day?'日期缺失':hit?'已触发':'未触发'
  return {r,value,hit:stale||!day?null:hit,day,status,cash}
}
export function priceMove(rows:Bar[],n:number){
  const then=rows.at(-n-1)?.close,last=rows.at(-1)?.close
  return number(then)&&then>0&&number(last)&&last>0&&rows.slice(-n-1).every(b=>number(b.close)&&b.close>0)?(last/then-1)*100:null
}
export function position(h:Holding,q?:Quote) {
  const priced=q?.currency===h.currency&&number(q.price)&&q.price>0
  const value=priced?h.shares*q.price!:null,cost=h.shares*h.cost
  const pnl=number(value)?value-cost:null
  return {value,cost,pnl,ret:number(pnl)&&cost>0?pnl/cost*100:null,
    today:priced&&number(q.change)?h.shares*q.change:null}
}
export const ruleFields={price:'最新价',pct:'涨跌幅',profitYoY:'归母同比',revenueYoY:'营收同比',roe:'加权 ROE'}
export function directSymbol(input:string){
  const term=input.trim()
  const exactIndex=Object.keys(indices).find(c=>[c,label(c)].some(x=>x.toLowerCase()===term.toLowerCase()))
  if(exactIndex)return exactIndex
  const m=term.match(/^(?:sh|sz|bj)?(\d{6})(?:\.(sh|sz|bj))?$/i)
  if(m){
    if(m[2]&&/^[a-z]/i.test(term)&&m[2].toLowerCase()!==term.slice(0,2).toLowerCase())return null
    const prefix=(m[2]||term.slice(0,2)).toLowerCase()
    const index=prefix+m[1]
    if(isIndex(index))return index
    const hasVenue=/^[a-z]/i.test(term)||!!m[2]
    return isCode(m[1])&&(!hasVenue||prefix===venue(m[1]).toLowerCase())?m[1]:null
  }
  const h=term.match(/^(?:hk)?(\d{1,5})(?:\.hk)?$/i)
  if(h)return 'hk'+h[1].padStart(5,'0')
  if(/\.(HK|SH|SZ|BJ)$/i.test(term))return null
  if(isCode(String(term)))return term
  const t=term.replace(/\.us$/i,'').replace(/^us(?=[A-Z])|^US(?=[a-z])/,'').toUpperCase().replace('-','.')
  if(isCode('us'+t))return 'us'+t
  if(isCode('hk'+t))return 'hk'+t
  return null
}
export function ranked(input:string,ls:Security[],recent:string[],limit=15){
  const text=input.toLowerCase().replace(/\s+/g,'')
  if(!text)return recent.map(c=>ls.find(s=>s.code===c)).filter((s):s is Security=>!!s)
  const exact=directSymbol(input)
  const scores=new Map<string,{s:Security;score:number}>()
  for(const s of ls){
    const symbol=ticker(s.code).toLowerCase(),name=s.name.toLowerCase().replace(/\s+/g,'')
    let score=100
    if(s.code.toLowerCase()===text||label(s.code).toLowerCase()===text)score=-2
    else if(name===text||symbol===text)score=0
    else if(s.py===text)score=1
    else if(s.code===exact&&(!/^\d{1,4}$/.test(text)))score=2
    else if(symbol.startsWith(text)||name.startsWith(text))score=3
    else if(s.py?.startsWith(text))score=4
    else if(name.includes(text)||symbol.includes(text)||s.py?.includes(text))score=5
    if(score<100&&score<(scores.get(s.code)?.score??100))scores.set(s.code,{s,score})
  }
  return [...scores.values()].sort((a,b)=>a.score-b.score).slice(0,limit).map(x=>x.s)
}
