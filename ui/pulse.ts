import type {Market,Factor} from './api'
import {number,median} from './model'
import type {Screen, Filter} from './model'
import {combine,filter,emptyScreen} from './Screen'

type Rule={title:string; explanation:string; criteria:Partial<Screen>; key:'revenueYoY'|'profitYoY'|'cashPS'|'roe'; field:string}
const min=(field:string,value:number):Filter=>({field,min:String(value),max:''})
const max=(field:string,value:number):Filter=>({field,max:String(value),min:''})
export const patterns:Rule[]=[
  {title:'收入增长、利润回落',explanation:'营收同比 ≥ 10%，归母同比 ≤ −10%',
    criteria:{filters:[min('revenueYoY',10),max('profitYoY',-10)],sort:'amount'},key:'profitYoY',field:'归母同比'},
  {title:'盈利、经营现金净流出',explanation:'基本每股收益 ≥ 0.10 元，每股经营现金流 ≤ −0.10 元',
    criteria:{filters:[min('eps',0.1),max('cashPS',-0.1)],sort:'amount'},key:'cashPS',field:'每股经营现金流'},
  {title:'收入与利润同步增长',explanation:'营收同比 ≥ 15%，归母同比 ≥ 20%，归母净利润为正',
    criteria:{filters:[min('revenueYoY',15),min('profitYoY',20),min('profit',0.000001)],sort:'amount'},key:'revenueYoY',field:'营收同比'},
]
export const boundaries=[-10,-7,-5,-3,-1,0,1,3,5,7,10]
export function breadth(market?:Market){
  const sectors={up:0,flat:0,down:0}
  const counts=new Array(boundaries.length+1).fill(0) as number[]
  const values:number[]=[]
  let traded=0,hasAmount=0
  for(const r of market?.rows??[]){
    if(r.day!==market?.day)continue
    if(number(r.amount)&&r.amount>=0){traded+=r.amount;hasAmount++}
    if(!number(r.pct))continue
    values.push(r.pct)
    if(r.pct===0){sectors.flat++;continue}
    if(r.pct>0)sectors.up++
    else sectors.down++
    const change=r.pct
    const n=boundaries.findIndex(k=>change<k)
    counts[n<0?counts.length-1:n]++
  }
  return {...sectors,amount:hasAmount?traded:null,amountCount:hasAmount,counts,median:median(values),total:values.length}
}
export function discover(market:Market|undefined,factors:Factor[]|undefined){
  if(!market||!factors?.length)return []
  const all=combine(market.rows,factors)
  return patterns.map(rule=>{
    const criteria={...emptyScreen,noST:true,...rule.criteria}
    return {...rule,criteria,rows:filter(all,criteria,[])}
  })
}

export function industryMoves(market:Market|undefined,factors:Factor[]|undefined){
  if(!market||!factors?.length)return []
  const map=new Map(factors.map(f=>[f.code,f.sector]))
  const groups=new Map<string,number[]>()
  for(const q of market.rows){
    const sector=map.get(q.code)
    if(!sector||sector==='未分类'||q.day!==market.day||!number(q.pct))continue
    if(!groups.has(sector))groups.set(sector,[])
    groups.get(sector)!.push(q.pct)
  }
  return [...groups.entries()].filter(([,v])=>v.length>=5).map(([name,p])=>({
    name,count:p.length,mean:p.reduce((a,b)=>a+b,0)/p.length,
    rising:p.filter(v=>v>0).length,
  })).sort((a,b)=>b.mean-a.mean||a.name.localeCompare(b.name))
}
