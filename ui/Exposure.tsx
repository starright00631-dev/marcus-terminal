import {useState} from 'react'
import {ArrowRight,Coins} from 'lucide-react'
import {useDesk} from './workspace'
import {useData} from './api'
import type {Sheet} from './api'
import {fmt,number,pct,tone,isoDay} from './model'
import {Load,Refresh} from './Common'
import type {currencyBook} from './Portfolio'
import './exposure.css'

type Book=ReturnType<typeof currencyBook>
export type Rate={date:string;usdCny:number|null;hkdCny:number|null}
type Feed={rows:Rate[];source:string;links:Record<string,string>;warnings:string[]}

function cross(c:string,u:string,day?:Rate) {
  const toYuan=(k:string)=>k==='CNY'?1:k==='HKD'?day?.hkdCny:k==='USD'?day?.usdCny:null
  if(c===u)return 1
  const a=toYuan(c), b=toYuan(u)
  return number(a)&&number(b)&&a>0&&b>0?a/b:null
}

// Use the latest complete observation shared by all required pairs, never splice dates.
export function consolidate(books:Book[],base:string,days:Rate[],asOf:string) {
  const fx=[...days].reverse().find(d=>d.date<=asOf&&books.every(b=>cross(b.currency,base,d)!==null))
  const converted=books.map(b=>{
    const rate=cross(b.currency,base,fx)
    const priced=b.priced.length
    return {
      currency:b.currency,rate,priced,count:b.rows.length,day:b.date,original:priced?b.value:null,
      converted:rate&&priced?b.value*rate:null,pnl:rate&&priced?b.pnl*rate:null,
    }
  })
  const total=converted.reduce((a,r)=>a+r.count,0)
  const count=converted.reduce((a,r)=>a+(r.rate?r.priced:0),0)
  const value=count?converted.reduce((a,r)=>a+(r.converted??0),0):null
  const pnl=count?converted.reduce((a,r)=>a+(r.pnl??0),0):null
  const distinctDays=new Set(books.flatMap(b=>b.priced.map(p=>p.q!.day)))
  return {base,converted,total,count,value,pnl,complete:total===count,fx,days:[...distinctDays].sort()}
}

type View=ReturnType<typeof consolidate>

export function useExposure(books:Book[]){
  const [base,setBase]=useState('CNY')
  const enabled=books.length>1||books.some(b=>b.currency!=='CNY')
  const feed=useData<Feed>(enabled?'/api/indicator?key=fx':null)
  const view=consolidate(books,base,feed.data?.rows??[],isoDay())
  const sheets:Sheet[]=enabled?[{
    name:'跨币种折算',rows:[
      ['交易币种','可估值项','总项数','报价日期','原币市值','换算至 '+base+' 的汇率','折算市值 '+base,'原币浮盈折算 '+base,'折算权重 %'],
      ...view.converted.map(c=>[c.currency,c.priced,c.count,c.day||'',c.original,c.rate,c.converted,c.pnl,weight(view,c.converted)]),
      [view.complete?'合计':'仅已折算部分',view.count,view.total,null,null,null,view.value,view.pnl,null]
    ]},{
    name:'换算口径',rows:[
      ['项目','内容'],['基准币种',base],['汇率日期',view.fx?.date||'无可用汇率'],
      ['来源',feed.data?.source||'—'],['获取时间',feed.meta?.fetched||'—'],
      ['缓存提示',feed.error||feed.meta?.warning||(feed.meta?.stale?'缓存过期':'')],
      ['计算','不同市场取各自最近报价，日均参考汇率统一折算。当期原币浮盈同汇率折算，未计入汇兑损益。'],
      ...Object.entries(feed.data?.links||{})
    ]}]:[]
  return {enabled,base,setBase,view,feed,sheets}
}

function weight(v:View,n:number|null){
  return number(n)&&number(v.value)&&v.value>0?n/v.value*100:null
}

export function Exposure({model}:{model:ReturnType<typeof useExposure>}){
  const {view:v,base,setBase,feed}=model
  const {page}=useDesk()
  const [foreign,change]=useState('-5')
  const amount=number(v.value)?v.value-(v.converted.find(r=>r.currency===base)?.converted??0):null
  const delta=v.complete&&number(amount)&&foreign!==''&&number(+foreign)&&+foreign>=-100&&+foreign<=1000?amount*Number(foreign)/100:null
  const crossRates=v.converted.some(r=>r.currency!==base)
  if(!model.enabled)return null
  return <section className="panel exposure">
    <div className="panel-head flex-wrap">
      <div className="line"><Coins size={17}/><h2>跨币种组合</h2>
        <div className="switch">{['CNY','HKD','USD'].map(c=><button key={c} aria-pressed={base===c} onClick={()=>setBase(c)} className={base===c?'on':''}>{c}</button>)}</div>
      </div>
      <div className="line"><button className="link" onClick={()=>page('macro')}>宏观利率 <ArrowRight size={13}/></button><Refresh r={feed}/></div>
    </div>
    {crossRates&&<Load r={feed}/>}
    {!v.complete&&<p className="caution">只计入 {v.count} / {v.total} 项。缺少报价、币种不符或汇率不全的持仓已排除，权重仅在可折算部分内分配。</p>}
    <div className="exposure-body">
      <div className="fx-numbers">
        <div><span>{v.complete?'折算总市值':'已折算部分'} · {base}</span><strong>{fmt(v.value)}</strong></div>
        <div><span>其中外币资产</span><b>{pct(weight(v,amount),false)}</b></div>
        <div><span>原币浮盈折算</span><b className={tone(v.pnl)}>{fmt(v.pnl,2,true)}</b></div>
      </div>
      <div className="table-scroll"><table className="data-table"><thead><tr>
        <th>币种</th><th>原币市值</th><th>汇率</th><th>折算市值</th><th>权重</th>
      </tr></thead><tbody>{v.converted.map(r=><tr key={r.currency}>
        <td>{r.currency}</td><td>{fmt(r.original)}</td><td>{fmt(r.rate,6)}</td><td>{fmt(r.converted)}</td><td>{pct(weight(v,r.converted),false)}</td>
      </tr>)}</tbody></table></div>
    </div>
    {crossRates&&v.complete&&<div className="shock">
      <b>汇率情景</b> 证券原币价格不变。若全部外币相对 {base} 变动
      <input type="number" min={-100} max={1000} className="field" aria-label="外币汇率变动" value={foreign} onChange={e=>change(e.target.value)}/>%
      <span>市值影响 <b className={tone(delta)}>{fmt(delta,2,true)}</b> {base}</span>
    </div>}
    <div className="info-line flex-wrap">
      <span>{crossRates?(v.fx?v.fx.date+' · '+feed.data?.source+'，仅供参考。':'未取得同日完整汇率。'):'同币种，无需换算。'}
        {v.days.length>1?'各市场报价日期不一。':''}浮盈按同一汇率折算，未计算买入以来的汇兑收益。</span>
      {crossRates&&v.fx&&v.fx.date<isoDay(-7)&&<b className="warning">汇率已超过 7 天</b>}
    </div>
  </section>
}
