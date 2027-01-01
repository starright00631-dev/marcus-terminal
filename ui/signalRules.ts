/** Reproducible comparisons on the public statement and report snapshots. */
import type {Financials} from './Finance'
import type {Overview} from './GlobalFinance'
import type {Reports} from './Research'
import {amount,fmt,isCN,isCode,isIndex,median,number,pct} from './model'

export const batchSize=8
export const reportLimit=3
export type SignalKind='split'|'bank'|'cash'|'margin'|'balance'|'results'|'forecast'
type Ref={title:string;url:string}
export type Finding={
  code:string;kind:SignalKind;rank:number;title:string;detail:string
  metric:string;figure:string;period:string;source:string;url:string
  evidence:string[];references?:Ref[];warning?:string
}
type Common=Pick<Finding,'code'|'source'|'url'|'period'|'warning'>
type Numbers=Record<string,number|null|undefined>
const move=(n:number)=>n>0?'增加':n<0?'减少':'持平'
const money=(n:number)=>amount(Math.abs(n))+'元'
const pp=(x:number)=>fmt(x,2,true)+' 个百分点'
const delta=(x:number)=>x>0?'增长 '+pct(x,false):x<0?'下降 '+pct(-x,false):'持平'
const comparable=(now:number|undefined|null,before:number|undefined|null)=>
  number(now)&&number(before)&&before>0?100*(now/before-1):null
const previous=(period:string)=>String(+period.slice(0,4)-1)+period.slice(4)
const old=(period:string,today:string)=>Date.parse(today)-Date.parse(period)>210*86400000
const pair=(label:string,a:number,b:number)=>label+'　'+fmt(a)+'% → '+fmt(b)+'%（'+pp(b-a)+'）'
const cashPair=(label:string,a:number,b:number)=>label+'　'+amount(a)+'元 → '+amount(b)+'元'

/** Never expose position amounts in a data request. Each security appears once. */
export function coverage(group:string[],held:string[]){
  const codes=new Set<string>()
  for(let i=0;i<Math.max(group.length,held.length);i++){
    for(const c of [held[i],group[i]])if(isCode(c)&&!isIndex(c))codes.add(c)
  }
  return [...codes]
}
export function tasks(codes:string[]){
  const stocks=codes.slice(0,batchSize)
  const financials=stocks.map(code=>({code,kind:isCN(code)?'financials' as const:'global' as const}))
  const reports=stocks.filter(isCN).slice(0,reportLimit).map(code=>({code,kind:'reports' as const}))
  return [...financials,...reports]
}
export type SignalTask=ReturnType<typeof tasks>[number]

function bank(base:Common,y:Numbers,before:Numbers):Finding[] {
  const series=['nim','npl','coverage','cet1'] as const
  const names={nim:'净息差',npl:'不良贷款率',coverage:'拨备覆盖率',cet1:'核心一级资本充足率'}
  const facts=series.flatMap(key=>{
    const a=before[key],b=y[key]
    return number(a)&&number(b)?[{key,a,b,diff:b-a}]:[]
  })
  if(facts.length<2)return []
  const first=facts.find(f=>f.key==='nim'&&Math.abs(f.diff)>=0.005)||
    facts.find(f=>f.key==='npl'&&Math.abs(f.diff)>=0.005)||facts.find(f=>Math.abs(f.diff)>=0.005)
  if(!first)return []
  const rest=facts.filter(f=>f!==first).slice(0,2)
  const unit=first.key==='coverage'?'个百分点':'个基点'
  const change=first.diff*(unit==='个基点'?100:1)
  const title=names[first.key]+'同比'+(change>0?'上升':'下降')+' '+fmt(Math.abs(change),unit==='个基点'?0:2)+' '+unit
  const detail=rest.map(f=>names[f.key]+' '+fmt(f.b)+'%，同比'+(Math.abs(f.diff)<0.005?'持平':
    (f.diff>0?'上升 ':'下降 ')+fmt(Math.abs(f.diff))+' 个百分点')).join('。')+'。'
  return [{...base,kind:'bank',rank:104,title,detail,metric:names[first.key],figure:fmt(first.b)+'%',
    evidence:['净息差取年初至报告期末，其余为期末比率。上年同期 → 本期。',...facts.map(f=>pair(names[f.key],f.a,f.b))]}]
}

function growth(base:Common,current:Numbers,before:Numbers,unit:string):Finding[]{
  const {revenue,profit}=current
  const a=before.revenue,b=before.profit
  if(!number(a)||!number(b)||!number(revenue)||!number(profit)||a<=0||revenue<=0)return []
  const sales=100*(revenue/a-1),earning=comparable(profit,b)
  const gap=100*(profit/revenue-b/a)
  if(!number(sales)||!number(gap))return []
  const swing=b<=0&&profit>0?'归母净利润转正':b>0&&profit<0?'归母净利润转亏':null
  if(!swing&&!number(earning))return []
  const key=number(earning)&&Math.abs(earning-sales)>=10
  const title=swing||'收入同比'+delta(sales)+'，归母净利润'+delta(earning!)
  const metric='归母净利率变化'
  const margin=100*profit/revenue
  const detail='归母净利率由 '+fmt(100*b/a)+'% 变为 '+fmt(margin)+'%，本期归母净利润 '+amount(profit)+' '+unit+'。'
  return [{...base,kind:key||swing?'margin':'results',rank:swing?101:key?86+Math.min(10,Math.abs(earning!-sales)/5):35,
    title,detail,metric,figure:pp(gap),evidence:[
      '上年同期 → 本期（'+unit+'）','收入　'+amount(a)+' → '+amount(revenue),
      '归母净利润　'+amount(b)+' → '+amount(profit),'归母净利率 = 归母净利润 ÷ 收入。',
    ]}]
}

export function financialFindings(d:Financials,today:string):Finding[]{
  const row=d.rows[0]
  if(!row||row.period>today||!row.filed||row.filed>today)return []
  const prior=d.rows.find(r=>r.period===previous(row.period))
  if(!prior)return []
  const warnings=[...(row.flags||[]),...(d.issues||[])]
  if(old(row.period,today))warnings.unshift('财期距今超过 210 天')
  const q=row.quarter,oldQ=prior.quarter,y=row.ytd,oldY=prior.ytd
  const base:Common={code:d.code,source:d.source,url:d.url,period:row.period+' 单季 · 公告 '+row.filed,warning:warnings.join('。')}
  const cumulative={...base,period:row.period+' 累计 · 公告 '+row.filed}
  // Banks, brokers and insurers have fundamentally different cash flow
  // statements. Never apply industrial working capital rules to them.
  if(d.org==='银行')return [...bank(cumulative,y,oldY),...growth(cumulative,y,oldY,'CNY')]
  if(d.org!=='通用')return growth(cumulative,y,oldY,'CNY')
  const findings=growth(base,q,oldQ,'CNY')
  const bridge=row.bridge?.quarter
  if(bridge&&number(bridge.delta)&&number(bridge.recurring)&&number(bridge.other)&&
    bridge.delta*bridge.recurring<0&&
    Math.abs(bridge.delta-bridge.recurring-bridge.other)<=Math.max(1,Math.abs(bridge.other)*1e-6)&&
    number(oldQ.profit)&&number(oldQ.adjusted)&&number(q.profit)&&number(q.adjusted)&&
    Math.abs(bridge.delta-(q.profit-oldQ.profit))<=Math.max(1,Math.abs(bridge.delta)*1e-6)&&
    Math.abs(bridge.recurring-(q.adjusted-oldQ.adjusted))<=Math.max(1,Math.abs(bridge.recurring)*1e-6)&&
    Math.abs(bridge.delta)>=Math.abs(oldQ.profit)*.01&&Math.abs(bridge.recurring)>=Math.abs(oldQ.adjusted)*.01){
    const {delta:total,recurring,other}=bridge
    const profitGrowth=comparable(q.profit,oldQ.profit),adjustedGrowth=comparable(q.adjusted,oldQ.adjusted)
    const title=number(profitGrowth)&&number(adjustedGrowth)?
      '归母净利润同比'+delta(profitGrowth)+'，扣非后'+delta(adjustedGrowth):
      '归母净利润与扣非归母净利润变动方向相反'
    findings.push({...base,kind:'split',rank:125,title,
      detail:'扣非归母同比'+move(recurring)+' '+money(recurring)+'，非经常损益'+move(other)+' '+money(other)+'，合计归母'+move(total)+' '+money(total)+'。',
      metric:'非经常损益变动',figure:amount(other,true)+'元',
      evidence:['上年同季 → 本季。非经常损益按归母净利润减扣非归母净利润计算。',cashPair('归母净利润',oldQ.profit,q.profit),
        cashPair('扣非归母净利润',oldQ.adjusted,q.adjusted),cashPair('非经常损益',oldQ.profit-oldQ.adjusted,q.profit-q.adjusted),
        '金额四舍五入后可能有尾差。']})
  }
  const cfo=comparable(q.cfo,oldQ.cfo),earn=comparable(q.profit,oldQ.profit)
  if(number(q.cfo)&&number(oldQ.cfo)&&number(q.profit)&&number(oldQ.profit)&&
    number(cfo)&&number(earn)&&earn*cfo<0&&Math.abs(earn-cfo)>=20){
    const cashY=comparable(y.cfo,oldY.cfo)
    findings.push({...base,kind:'cash',rank:96+Math.min(6,Math.abs(cfo)/15),
      title:earn>0?'单季归母净利润增长，经营现金净额下降':'单季经营现金净额增长，归母净利润下降',
      detail:'归母净利润同比 '+pct(earn)+'，经营现金净额由 '+amount(oldQ.cfo)+'元变为 '+amount(q.cfo)+'元。'+
        (number(cashY)?'年初至今经营现金净额同比 '+pct(cashY)+'。':''),
      metric:'单季经营现金同比',figure:pct(cfo),evidence:['上年同季 → 本季。经营现金净额来自合并现金流量表。',
        cashPair('归母净利润',oldQ.profit,q.profit),cashPair('经营现金净额',oldQ.cfo,q.cfo),
        '单季收付款节奏可能影响现金净额。']})
  }
  const rev=comparable(y.revenue,oldY.revenue)
  if(number(rev)&&number(oldY.revenue)&&number(y.revenue)){
    for(const key of ['inventory','receivables']){
      const x=y[key],p=oldY[key],value=comparable(x,p)
      if(!number(value)||!number(p)||!number(x)||p<.05*oldY.revenue||value<=0||value-rev<20)continue
      const name=key==='inventory'?'存货':'应收账款'
      findings.push({...cumulative,kind:'balance',rank:90+Math.min(6,(value-rev)/10),
        title:'期末'+name+'增速高于累计收入增速',
        detail:name+'同比增长 '+pct(value,false)+'，累计收入同比 '+pct(rev)+'。期末余额 '+amount(x)+'元。',
        metric:'增速差',figure:pp(value-rev),
        evidence:['上年同期 → 本期。期末余额与累计收入分别计算同比，再取两者差值。',cashPair(name,p,x),
          cashPair('累计收入',oldY.revenue,y.revenue),'存量与流量口径不同，增速差不能单独说明原因。']})
    }
  }
  return findings.length?findings:growth(cumulative,y,oldY,'CNY')
}

export function globalFindings(d:Overview,today:string):Finding[]{
  const row=d.rows.find(r=>/\/(FY|Q[169])$/.test(r.period)&&r.end<=today&&!r.derived)
  if(!row)return []
  const prior=d.rows.find(r=>r.period===previous(row.period)&&r.currency===row.currency&&!r.derived)
  if(!prior||!row.currency||row.standard!==prior.standard)return []
  const duration=(r:Overview['rows'][number])=>Date.parse(r.end)-Date.parse(r.start)
  if(!(duration(row)>0&&duration(prior)>0)||Math.abs(duration(row)-duration(prior))>10*86400000)return []
  const warnings=[...(d.warnings||[])]
  if(old(row.end,today))warnings.unshift('财期距今超过 210 天')
  const base={code:d.code,source:d.source,url:d.profile.url,period:row.start+' 至 '+row.end+' · '+row.currency,
    warning:warnings.join('。')}
  return growth(base,row.values,prior.values,row.currency).map(f=>({...f,
    evidence:[prior.start+' 至 '+prior.end+' 与 '+row.start+' 至 '+row.end+'（'+(row.standard||'按来源披露')+'）。',...f.evidence]}))
}

export function forecastFindings(code:string,d:Reports,today:string):Finding[]{
  if(!d.asOf||d.asOf>today)return []
  const year=d.years.find(y=>y.year===Number(d.asOf.slice(0,4))&&!y.released)
  const sample=year?.windows?.['90']
  if(!year||!sample||!sample.rows.length||sample.end!==d.asOf||Date.parse(sample.end)-Date.parse(sample.start)!==89*86400000)return []
  const byId=new Map(d.rows.map(r=>[r.id,r]))
  const full=sample.rows.flatMap(r=>{
    const current=byId.get(r.id)
    if(!current?.org||current.date<sample.start||current.date>sample.end||!number(r.eps)||current.eps[year.year]!==r.eps)return []
    return [{r,current}]
  })
  if(full.length!==sample.count||new Set(full.map(p=>p.current.org)).size!==full.length)return []
  const paired=full.flatMap(({r,current})=>{
    const before=r.prevId&&byId.get(r.prevId)
    if(!before||before.org!==current.org||before.date>=current.date||r.prevConflict||!number(r.prev)||before.eps[year.year]!==r.prev)return []
    return [{current,before,eps:r.eps,prev:r.prev,diff:r.eps-r.prev}]
  })
  const up=paired.filter(p=>p.diff>0).length,down=paired.filter(p=>p.diff<0).length
  const lead=Math.max(up,down),sign=up>down?'上调':'下调'
  if(lead<3||lead<.6*paired.length)return []
  const center=median(full.map(p=>p.r.eps))
  if(!number(center))return []
  const examples=paired.filter(p=>sign==='上调'?p.diff>0:p.diff<0)
    .sort((a,b)=>b.current.date.localeCompare(a.current.date)).slice(0,2)
  return [{
    code,kind:'forecast',rank:105+lead/paired.length*5,period:sample.start+' 至 '+sample.end+' · 90 日研报',
    source:d.source,url:d.url,warning:d.note,
    title:year.year+' 年每股收益预测以'+sign+'为主',
    metric:'可比机构'+sign,figure:lead+' / '+paired.length+' 家',
    detail:full.length+' 家机构预测中位数 '+fmt(center,3)+' 元。'+(lead===paired.length?
      '其中 '+paired.length+' 家有可比前值，全部'+sign+'。':
      '可比 '+paired.length+' 家中 '+up+' 家上调、'+down+' 家下调、'+(paired.length-up-down)+' 家持平。'),
    evidence:['每家机构取窗口内最近一次有效预测，与同机构对同一财年的前次预测比较。前次可早于窗口。不同机构股本假设可能不同。',
      ...examples.map(p=>p.current.broker+'　'+p.before.date+' '+fmt(p.prev,3)+' → '+p.current.date+' '+fmt(p.eps,3)+' 元。'),
      '仅代表当前可查的公开样本，补录和更正会影响结果。'],
    references:examples.flatMap(p=>[p.current,p.before].map(r=>({title:r.broker+' '+r.date,url:r.url}))),
  }]
}

export type Signal=Finding & {stale:boolean;fetched:string;held:boolean}
export function prioritize(items:Signal[],limit=5){
  const score=(f:Signal)=>f.rank+(f.held?5:0)-(f.stale?150:0)
  const choices=items.slice().sort((a,b)=>score(b)-score(a)||a.code.localeCompare(b.code))
  const selected:Signal[]=[]
  // A first pass gives different companies and types room before allowing
  // another occurrence. Do not pad a short list with speculative claims.
  for(const stale of [false,true]){
    for(const pass of [0,1,2]){
      for(const f of choices){
        if(f.stale!==stale||selected.includes(f)||selected.length>=limit)continue
        if(pass===0&&selected.some(s=>s.kind===f.kind))continue
        if(pass<2&&selected.some(s=>s.code===f.code))continue
        if(selected.some(s=>s.code===f.code&&s.kind===f.kind))continue
        selected.push(f)
      }
    }
  }
  return selected
}
