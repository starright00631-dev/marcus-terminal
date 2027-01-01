import {lazy,Suspense,useMemo,useState} from 'react'
import {ArrowRight,Plus,X} from 'lucide-react'
import {exportBook,useData} from './api'
import type {Bar,Bars} from './api'
import {useDesk} from './workspace'
import {Export,Finder,Follow,Load} from './Common'
import {Lines,seriesColors} from './chart'
import {amount,barsPath,fmt,indices,isCN,isIndex,label,median,number,pct,priceMove,shortPeriod,tone} from './model'
import type {Merged} from './model'

const PeerFinancials=lazy(()=>import('./PeerFinancials'))

export function sectorPeers(code:string,rows:Merged[]){
  const leader=rows.find(m=>m.code===code)
  if(!leader?.f?.sector||leader.f.sector==='未分类')return []
  return rows.filter(m=>m.code!==code&&m.f?.sector===leader.f?.sector&&m.f?.period===leader.f?.period)
      .sort((a,b)=>(b.q?.cap||0)-(a.q?.cap||0))
}
export function PeerMini({code}:{code:string}){
  const {market,factors,factorMap,compare,open}=useDesk()
  const f=factorMap.get(code)
  const qs=useMemo(()=>new Map(market.data?.rows.map(q=>[q.code,q])),[market.data])
  const peers=useMemo(()=>sectorPeers(code,(factors.data?.rows||[]).map(m=>({code:m.code,name:m.name,q:qs.get(m.code),f:m}))),[code,factors.data,qs])
  const top=peers.filter(p=>number(p.q?.cap)).slice(0,4)
  return <section className="panel peer-mini"><div className="panel-head"><h2>{f?.sector||'行业'}同业</h2>
    {!!top.length&&<button className="link" onClick={()=>compare([code,...top.map(m=>m.code)])}>对比 <ArrowRight size={15}/></button>}</div>
    <Load r={factors}/><Load r={market}/>
    {f&&<><div className="peer-list"><div><span>{shortPeriod(f.period)}</span><span>PE(TTM)</span><span>归母同比</span></div>
    {top.map(r=><button key={r.code} onClick={()=>open(r.code)}><span>{r.name}</span><span>{number(r.q?.pe)&&r.q.pe>0?fmt(r.q.pe):'—'}</span><span className={tone(r.f?.profitYoY)}>{pct(r.f?.profitYoY)}</span></button>)}
    {!!peers.length&&<div><span>同业中位数</span><b>{fmt(median(peers.map(r=>r.q?.pe).filter(x=>number(x)&&x>0)))}</b><b>{pct(median(peers.map(r=>r.f?.profitYoY)))}</b></div>}</div>
    <div className="info-line">同财期其余 {peers.length} 家，市盈率仅计正值</div></>}
    {!f&&!factors.loading&&<div className="empty">暂无同业资料</div>}
  </section>
}

const periods=[['1月',1],['3月',3],['6月',6],['1年',12],['3年',36],['全部',0]] as const
type Series={code:string;bars:Bar[]}
function since(day:string,months:number){
  if(!months)return ''
  const [year,month,d]=day.split('-').map(Number),target=new Date(Date.UTC(year,month-months,0))
  target.setUTCDate(Math.min(d,target.getUTCDate()))
  return target.toISOString().slice(0,10)
}
export function align(items:Series[],months:number){
  const maps=items.map(s=>new Map(s.bars.map(r=>[r.date,r.close])))
  if(!maps.length)return {dates:[] as string[],paths:[] as number[][],matrix:[] as number[][]}
  const all=Array.from(maps[0].keys()).filter(d=>maps.every(m=>number(m.get(d))))
  const from=since(all.at(-1)||'2000-01-01',months)
  const dates=all.filter(d=>d>=from)
  const matrix=maps.map(m=>dates.map(d=>m.get(d)!))
  const paths=matrix.map(v=>v.length&&v.every(x=>number(x)&&x>0)?v.map(x=>100*(x/v[0]-1)):[])
  return {dates,paths,matrix}
}
export function stats(prices:number[],base?:number[]){
  let peak=0,dd=0
  if(prices.length<2||prices.some(x=>!number(x)||x<=0))return {gain:null,dd:null,vol:null,corr:null}
  const changes=(a:number[])=>a.slice(1).map((x,i)=>x/a[i]-1)
  for(const x of prices){peak=Math.max(peak,x);dd=Math.min(dd,100*(x/peak-1))}
  const gain=100*(prices.at(-1)!/prices[0]-1)
  const xs=changes(prices)
  const center=(v:number[])=>{const avg=v.reduce((x,y)=>x+y,0)/v.length;return v.map(x=>x-avg)}
  const dot=(x:number[],y:number[])=>x.reduce((p,v,i)=>p+v*y[i],0)
  const varianceSum=(v:number[])=>{const x=dot(v,v);return x<=1e-24*v.length?0:x}
  const a=center(xs),dev=varianceSum(a),vol=xs.length>1?100*Math.sqrt(252*dev/(xs.length-1)):null
  const b=base&&base.every(x=>number(x)&&x>0)&&base.length===prices.length?center(changes(base)):[]
  const denom=Math.sqrt(dev*varianceSum(b))
  return {gain,dd,vol,corr:denom>0&&xs.length>2?Math.max(-1,Math.min(1,dot(a,b)/denom)):null}
}

type Overseas={rows:{period:string;end:string;currency:string;derived:unknown;values:Record<string,number|null>}[]}
function useRow(code:string|undefined,adj:string|null){
  const {quotes,factorMap,name}=useDesk()
  const history=useData<Bars>(code&&adj?barsPath(code,adj):null)
  const foreign=useData<Overseas>(code&&adj&&!isCN(code)&&!isIndex(code)?'/api/global?code='+code:null)
  if(!code)return null
  const q=quotes.get(code),f=factorMap.get(code),cross=foreign.data?.rows.find(x=>/\/(Q1|Q6|Q9|FY)$/.test(x.period))
  return {code,name:indices[code]??name(code),q,f,cross,history,foreign}
}
type Row=NonNullable<ReturnType<typeof useRow>>
const valueRows:[string,(m:Row)=>number|null|undefined, 'pct'|'money'|'n'|'signed'][]=[
  ['最新价',m=>m.q?.price,'n'],['当日涨跌幅',m=>m.q?.pct,'signed'],
  ['近 20 个交易日',m=>priceMove(m.history.data?.rows||[],20),'signed'],
  ['近 60 个交易日',m=>priceMove(m.history.data?.rows||[],60),'signed'],
  ['总市值',m=>m.q?.cap,'money'],['市盈率 (TTM)',m=>m.q?.pe,'n'],['市净率',m=>m.q?.pb,'n'],
  ['累计收入',m=>m.f?.revenue??m.cross?.values.revenue,'money'],['收入同比',m=>m.f?.revenueYoY??m.cross?.values.revenueYoY,'signed'],
  ['归母净利润',m=>m.f?.profit??m.cross?.values.profit,'money'],['归母同比',m=>m.f?.profitYoY??m.cross?.values.profitYoY,'signed'],
  ['毛利率',m=>m.f?.gross??m.cross?.values.grossMargin,'pct'],
  ['加权 ROE (A股)',m=>m.f?.roe,'pct'],['每股经营净现金流 (A股)',m=>m.f?.cashPS,'n'],
]
export function Compare(){
  const {desk,patch,notify,nav,open,factors,market,factorMap}=useDesk()
  const codes=desk.peer
  const [financial,showFinancial]=useState(false)
  const [duration,choose]=useState(12),[adj,adjust]=useState('qfq')
  const priceMode=financial?null:adj
  const a=useRow(codes[0],priceMode),b=useRow(codes[1],priceMode),c=useRow(codes[2],priceMode),d=useRow(codes[3],priceMode)
  const e=useRow(codes[4],priceMode),f=useRow(codes[5],priceMode),g=useRow(codes[6],priceMode),h=useRow(codes[7],priceMode)
  const items=[a,b,c,d,e,f,g,h].filter((x):x is Row=>!!x)
  const ready=items.filter(x=>x.history.data?.rows.length)
  const aligned=align(ready.map(x=>({code:x.code,bars:x.history.data!.rows})),duration)
  const {dates,paths,matrix}=aligned
  const results=new Map(ready.map((m,i)=>[m.code,stats(matrix[i],ready[0]?.code===codes[0]?matrix[0]:undefined)]))
  const lines=items.map(m=>({name:m.name,data:paths[ready.indexOf(m)]||[]}))
  const mixed=new Set(ready.filter(m=>!isIndex(m.code)).map(x=>x.history.data?.adjustment)).size>1
  const peers=useMemo(()=>sectorPeers(codes[0]||nav.code,(market.data?.rows||[]).map(q=>({code:q.code,name:q.name,q,f:factorMap.get(q.code)}))),[codes,market.data,factorMap,nav.code])
  function add(code:string){
    if(codes.includes(code)){notify('已经在对比列表中');return}
    if(codes.length>=8){notify('最多同时对比 8 只证券');return}
    patch({peer:[...codes,code]})
  }
  const metrics:[string,(x:Row)=>number|null|undefined,'signed'|'pct'|'n'][]=[
    ['区间价格涨跌',x=>results.get(x.code)?.gain,'signed'],['最大回撤',x=>results.get(x.code)?.dd,'pct'],
    ['年化波动率',x=>results.get(x.code)?.vol,'pct'],['与首列相关系数',x=>results.get(x.code)?.corr,'n']
  ]
  const measures=[...metrics,...valueRows]
  const meta:[string,(x:Row)=>string][]=[
    ['证券代码',x=>label(x.code)],['报价币种',x=>x.q?.currency||''],['报价日期',x=>x.q?.day||''],
    ['报表期末',x=>x.f?.period||x.cross?.end||''],['报告期间',x=>x.f?shortPeriod(x.f.period):x.cross?.period||''],['报告币种',x=>x.f?'CNY':x.cross?.currency||''],
    ['价格口径',x=>x.history.data?(x.history.data.adjustment==='raw'?'不复权':'前复权'):''],
    ['历史来源',x=>x.history.data?.source||'']]
  const download=()=>exportBook('Marcus-对比分析-'+(dates.at(-1)||''),[
    {name:'对比',rows:[['指标',...items.map(m=>m.name)],...meta.map(([title,read])=>[title,...items.map(read)]),
      ...measures.map(([title,read,unit])=>[title+(unit==='pct'||unit==='signed'?' (%)':''),...items.map(x=>read(x)??null)])]},
    {name:'共同交易日价格',rows:[['交易日期',...ready.map(x=>label(x.code))],...dates.map((d,i)=>[d,...matrix.map(p=>p[i])])]},
    {name:'累计价格涨跌',rows:[['交易日期',...ready.map(x=>label(x.code)+' (%)')],...dates.map((d,i)=>[d,...paths.map(p=>p[i]??null)])]},
    {name:'口径',rows:[['项目','定义'],['价格','各自本币。只取共同交易日期，未换汇，不另计股息、费税。'],['相关性','以首列为基准，计算共同日期间简单收益率的皮尔逊相关系数。'],['波动率','共同日期间收益的样本标准差乘以 √252。'],['来源','财务取东方财富，报价取腾讯或东方财富。以披露为准。']]}])
  return <div className="stack">
    <section className="panel compare-panel">
      <div className="panel-head flex-wrap">
        <div className="line flex-wrap"><h1>对比分析</h1>
          <div className="switch" role="group" aria-label="对比内容">
            <button className={!financial?'on':''} aria-pressed={!financial} onClick={()=>showFinancial(false)}>价格走势</button>
            <button className={financial?'on':''} aria-pressed={financial} onClick={()=>showFinancial(true)}>财务趋势</button>
          </div>
        </div>
        <div className="line flex-wrap">
        <Finder onSelect={s=>add(s.code)} placeholder="添加对比证券"/>
        {!financial&&<Export run={download} disabled={!items.length}/>}</div></div>
      <div className="compare-tools">
        <div className="line flex-wrap">{items.map((m,i)=><div key={m.code} className="tag-stock">
          <i className="dot" style={{background:seriesColors[i]}}/>
          <button className="hover-link" onClick={()=>open(m.code)}>{m.name}</button>
          {financial?<small>{label(m.code)}</small>:<small className={tone(results.get(m.code)?.gain)}>{pct(results.get(m.code)?.gain)}</small>}
          <button className="icon" title={'移除 '+m.name} onClick={()=>patch({peer:codes.filter(c=>c!==m.code)})}><X size={13}/></button></div>)}
          {!codes.length&&<button className="btn" onClick={()=>add(nav.code)}>加入当前证券</button>}
          {!financial&&!codes.includes('sh000300')&&codes.length<8&&<button className="link" onClick={()=>add('sh000300')}><Plus size={14}/>沪深300</button>}
        </div>
        {!!peers.length&&codes.length<8&&<div className="line flex-wrap"><span className="muted">同业</span>
          {peers.filter(x=>!codes.includes(x.code)).slice(0,5).map(m=><button key={m.code} className="chip" onClick={()=>add(m.code)}>+ {m.name}</button>)}</div>}
        {!financial&&<><div className="between flex-wrap">
          <div className="ranges">{periods.map(([text,n])=><button key={n} className={n===duration?'on':''} onClick={()=>choose(n)}>{text}</button>)}</div>
          <div className="line"><select className="subselect" value={adj} aria-label="对比口径" onChange={e=>adjust(e.target.value)}><option value="qfq">前复权</option><option value="raw">不复权</option></select>
          {dates.length>0&&<small>{dates[0]} 至 {dates.at(-1)} · {dates.length} 个共同交易日</small>}</div>
        </div>
        {items.map(m=>m.history.error||m.history.meta?.stale?<div className="caution" key={m.code}>{m.name} <Load r={m.history}/></div>:null)}
        {items.some(m=>m.history.loading)&&<div className="muted">正在读取价格序列…</div>}
        {mixed&&<div className="caution">有证券缺少前复权价格。可切换到不复权，统一拆分和派息处理口径。</div>}
        {paths.some(x=>!x.length)&&!!dates.length&&<div className="caution">区间包含非正价格，相关走势留空。请缩短区间或切换到不复权。</div>}
        </>}
      </div>
      {financial?<Suspense fallback={<div className="loading">正在载入财务趋势…</div>}><PeerFinancials codes={codes}/></Suspense>:<>
      {dates.length>1?<Lines dates={dates} lines={lines}/>:<div className="empty">请添加有重叠交易日期的证券。</div>}
      <div className="info-line">按各市场当地日期对齐，以首个共同收盘价为基准。按本币计算，未另计股息、交易费用和汇率。</div>
      </>}
    </section>
    {!financial&&!!items.length&&<section className="panel">
      <div className="panel-head"><h2>行情与财务</h2><span className="muted">按各自报告期和币种展示</span></div>
      <Load r={factors}/>
      {items.filter(x=>x.foreign.error||x.foreign.meta?.stale).map(x=><Load key={x.code} r={x.foreign}/>)}
      <div className="table-scroll"><table className="data-table compare-table">
        <thead><tr><th className="pin">指标</th>{items.map(x=><th key={x.code}><Follow code={x.code} compact/><button className="hover-link" onClick={()=>open(x.code)}>{x.name}</button></th>)}</tr></thead>
        <tbody>{meta.map(([title,read])=><tr key={title}><td className="pin">{title}</td>{items.map(x=><td key={x.code}>{read(x)||'—'}</td>)}</tr>)}
        {measures.map(([title,read,unit])=><tr key={title}><td className="pin">{title}</td>
          {items.map(m=>{const v=read(m);return <td key={m.code} className={unit==='signed'?tone(v):''}>{unit==='n'?fmt(v):unit==='money'?amount(v):pct(v,unit==='signed')}</td>})}</tr>)}</tbody>
      </table></div>
      <p className="info-line">收益相关系数和年化波动率按共同交易日的简单收益率计算，年化因子为 √252。近 20 / 60 日按各证券自身交易日计算。财务为东方财富最新累计值，跨市场准则可能不同。</p>
    </section>}
  </div>
}
