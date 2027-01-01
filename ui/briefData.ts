import type {Bars, Factors, Market, Quote, Sheet} from './api'
import type {Financials} from './Finance'
import type {Overview} from './GlobalFinance'
import type {Filings,Reports} from './Research'
import type {Note} from './model'
import {amount,fmt,isoDay,label,median,number,pct,priceMove} from './model'

type NumberLike=number|null|undefined
type Datum={field:string; value:number|null; unit:string; shown:string; context:string}
export type Section={heading:string;lines:string[];facts:Datum[];references:{title:string;url:string;day:string}[]}
export type Source={label:string;stamp:string;source:string;state:string;url?:string;problem:boolean}
export type Inputs={
  code:string;name:string;q?:Quote;bars?:Bars;cn?:Financials;global?:Overview;filings?:Filings
  reports?:Reports;factors?:Factors;market?:Market;sources:Source[];notes:Note[]
  saved?:Record<string,string|number>
}

function fact(field:string,v:NumberLike,unit:string,context:string,style=''):Datum{
  const value=number(v)?v:null
  const shown=style==='amount'?amount(value)+' '+unit:style==='pct'?pct(value):fmt(value,style==='eps'?3:2)+' '+unit
  return {field,value,unit,shown:value===null?'—':shown,context}
}
function section(heading:string):Section{return {heading,facts:[],lines:[],references:[]}}

export function makeBrief(input:Inputs){
  const {code,q,bars,cn,global,market,factors,reports,filings,sources,notes,saved}=input
  const title=input.name+' · '+label(code)+' 研究简报'
  const day=isoDay()
  const sections:Section[]=[]
  const checks:string[]=[]
  const quotes=section('行情与区间表现')
  const h=bars?.rows??[]
  if(q){
    const when=q.day+' '+q.time
    quotes.facts.push(fact('最新价',q.price,q.currency,when),fact('涨跌幅',q.pct,'%',when,'pct'),
      fact('总市值',q.cap,q.currency,when,'amount'),fact('市净率',q.pb,'倍',when))
    if(q.day<isoDay(-7))quotes.lines.push('报价日期距今超过一周，需核对停牌、休市或来源中断。')
  }
  if(h.length){
    for(const n of [20,60]){
      const from=h.at(-n-1),until=h.at(-1)!
      if(from)quotes.facts.push(fact('近 '+n+' 个交易日',priceMove(h,n),'%',from.date+' 至 '+until.date+' · '+(bars?.adjustment==='qfq'?'前复权':'不复权'),'pct'))
    }
    if(q&&q.day!==h.at(-1)!.date)quotes.lines.push('报价和日线日期不同。区间变动截至日线末日。')
  }
  if(quotes.facts.length)sections.push(quotes)
  const dom=cn?.rows[0],intl=global?.rows.find(r=>/\/(FY|Q[169])$/.test(r.period))
  const v=dom?.ytd??intl?.values
  if(v){
    const period=dom?.period??intl!.end
    const money=dom?'CNY':intl!.currency
    const span=dom?'年初至 '+period+' · 公告 '+(dom.filed||'日期未知'):intl!.start+' 至 '+period+' · '+intl!.period
    const earnings=section('最近累计财报')
    earnings.facts.push(fact('收入',v.revenue,money,span,'amount'),fact('收入同比',v.revenueYoY,'%',span,'pct'),
      fact('归母净利润',v.profit,money,span,'amount'),fact('归母同比',v.profitYoY,'%',span,'pct'),
      fact('归母净利率',v.netMargin,'%',span),fact('经营现金净额',v.cfo,money,span,'amount'))
    if(dom){
      if(number(v.adjusted))earnings.facts.push(fact('扣非归母',v.adjusted,money,span,'amount'),fact('扣非同比',v.adjustedYoY,'%',span,'pct'))
      if(number(dom.ttm?.profit))earnings.facts.push(fact('滚动归母净利润',dom.ttm.profit,money,'截至 '+period+' 的 12 个月','amount'))
      const bridge=dom.bridge?.quarter
      if(bridge&&number(bridge.delta)&&number(bridge.recurring)&&number(bridge.other)){
        earnings.lines.push('最近单季归母净利润同比变动 '+amount(bridge.delta,true)+' 元。其中扣非部分变动 '+amount(bridge.recurring,true)+' 元，非经常损益变动 '+amount(bridge.other,true)+' 元。')
        if(bridge.delta*bridge.recurring<0)checks.push('单季归母与扣非利润的变动方向相反。非经常性项目改变了利润增长的方向，需查当期明细。')
      }
      earnings.lines.push(...dom.flags)
    }
    if(number(v.revenueYoY)&&number(v.profitYoY)){
      const gap=v.profitYoY-v.revenueYoY
      earnings.lines.push('归母净利润增速比收入增速'+(gap>=0?'高 ':'低 ')+fmt(Math.abs(gap))+' 个百分点。')
      if(v.revenueYoY>0&&v.profitYoY<0)checks.push('收入增长而归母净利润下降。请结合毛利、费用、所得税及少数股东损益分项核对。')
    }
    if(number(v.profit)&&v.profit>0&&number(v.cfo)&&v.cfo<0&&cn?.org==='通用')
      checks.push('归母净利润为正、经营现金净额为负，现金收付与利润方向不一致。')
    if(number(v.receivablesYoY)&&number(v.revenueYoY)&&v.receivablesYoY-v.revenueYoY>10&&cn?.org==='通用')
      checks.push('应收账款增速比收入增速高 '+fmt(v.receivablesYoY-v.revenueYoY)+' 个百分点。账龄与信用减值准备值得复核。')
    sections.push(earnings)
  }
  const issuer=factors?.rows.find(s=>s.code===code)
  const peers:Sheet={name:'同行明细',rows:[['证券','简称','行业','报价日','市盈率 TTM（倍）','报告期','归母同比（%）']]}
  if(issuer?.sector&&market&&factors){
    const others=factors.rows.filter(s=>s.sector===issuer.sector&&s.code!==code)
    const price=new Map(market.rows.map(r=>[r.code,r]))
    const multiples:number[]=[],growth:number[]=[]
    for(const r of others){
      const p=price.get(r.code)
      const pe=p?.day===q?.day&&number(p?.pe)&&p.pe>0?p.pe:null
      const delta=r.period===dom?.period&&number(r.profitYoY)?r.profitYoY:null
      if(number(pe))multiples.push(pe)
      if(number(delta))growth.push(delta)
      if(number(pe)||number(delta))peers.rows.push([label(r.code),r.name,r.sector,p?.day||'',pe,r.period,delta])
    }
    const cross=section(issuer.sector+' · 同行参照')
    if(q){
      cross.facts.push(fact('本公司 PE (TTM)',q.pe,'倍',q.day))
      if(multiples.length)cross.facts.push(fact('同行 PE 中位数',median(multiples),'倍',q.day+' · '+multiples.length+' 家正倍数'))
    }
    if(dom&&growth.length)cross.facts.push(fact('同行归母同比中位数',median(growth),'%',dom.period+' · '+growth.length+' 家','pct'))
    cross.lines.push('按市场财务表行业分组并剔除自身。市盈率取同日有成交且倍数为正的样本，归母同比取相同财期的可用样本。')
    if(cross.facts.length>1)sections.push(cross)
  }
  const samples:Sheet={name:'机构样本',rows:[['财年','截止日','机构','报告日','预测 EPS（元）','前次预测','报告','链接']]}
  if(reports){
    const est=section('券商预期与兑现')
    const byId=new Map(reports.rows.map(r=>[r.id,r]))
    const released=reports.years.filter(y=>y.released&&number(y.actual)).sort((a,b)=>b.year-a.year)[0]
    const upcoming=reports.years.filter(y=>!y.released&&y.windows['180']?.count).sort((a,b)=>a.year-b.year).slice(0,2)
    for(const y of [...(released?[released]:[]),...upcoming]){
      const s=y.windows['180']
      if(!s?.count)continue
      const context=s.start+' 至 '+s.end+' · '+s.count+' 家机构'
      est.facts.push(fact(y.year+' EPS 预测中位数',s.median,'CNY',context,'eps'))
      if(number(y.actual)){
        est.facts.push(fact(y.year+' 实际基本 EPS',y.actual,'CNY','披露日 '+y.released,'eps'),
          fact(y.year+' 实际相对预期',s.gap,'%',context,'pct'))
      }else{
        est.lines.push(y.year+' 年预测中，'+s.up+' 家上调，'+s.down+' 家下调。其余机构可能持平或无可比的前次预测。')
      }
      for(const item of s.rows){
        const r=byId.get(item.id)
        if(r)samples.rows.push([y.year,s.end,r.broker,r.date,item.eps,item.prev,r.title,r.url])
      }
    }
    if(est.facts.length){
      est.lines.push('按 180 日公开样本、每家机构最近的有效预测计算。已披露年份截到披露前一日，当前可查样本可能存在后续补录。')
      est.references=reports.rows.slice(0,2).map(r=>({title:r.broker+' · '+r.title,day:r.date,url:r.url}))
      sections.push(est)
    }
  }
  const news=section('最近披露')
  news.references=filings?.rows.slice(0,5).map(r=>({title:r.title,url:r.url,day:r.date}))??
    global?.filings.slice(0,5).map(r=>({title:r.type+' · '+r.title,url:r.url,day:r.day}))??[]
  if(news.references.length)sections.push(news)
  if(saved||notes.length){
    const mine=section('个人记录 · 已选入')
    if(saved){
      const values=saved.method==='pe'?'收入增速 '+saved.growth+'%，归母净利率 '+saved.margin+'%，股数 '+saved.shares+' 亿股，PE '+saved.pe+' 倍':
       '期初净资产回报率 '+saved.roe+'%，分配率 '+saved.payout+'%，PB '+saved.pb+' 倍'
      mine.lines.push('估值假设基期 '+saved.period+'。'+values+'。')
    }
    for(const n of notes)mine.lines.push(n.at.slice(0,10)+' · '+n.text)
    sections.push(mine)
  }
  if(checks.length)sections.push({...section('需要核对的变化'),lines:checks})
  const foot='按公开资料和明确规则整理。历史数据可能已重述。— 表示缺数或不可比。'
  return {day,title,sections,sources,foot,peers,samples}
}
export type Briefing=ReturnType<typeof makeBrief>
export function sheetsFor(b:Briefing):Sheet[]{
  const summary:Sheet={name:'研究简报',rows:[['证券',b.title],['生成日',b.day],['口径',b.foot]]}
  const data:Sheet={name:'指标原值',rows:[['类别','字段','数值','单位','口径或日期']]}
  const links:Sheet={name:'披露与研报',rows:[['类型','日期','标题','网址']]}
  const sources:Sheet={name:'来源及状态',rows:[['项目','来源','本机取数时间','状态','链接'],...b.sources.map(s=>[s.label,s.source,s.stamp,s.state,s.url||''])]}
  for(const s of b.sections){
    for(const d of s.facts){
      summary.rows.push([d.field,d.shown,d.context])
      data.rows.push([s.heading,d.field,d.value,d.unit,d.context])
    }
    for(const l of s.lines)summary.rows.push([s.heading,l])
    for(const r of s.references)links.rows.push([s.heading,r.day,r.title,r.url])
  }
  return [summary,data,links,sources,b.peers,b.samples].filter(s=>s.rows.length>1)
}
const clean=(s:string)=>s.replace(/[\u0000-\u001f]+/g,' ').replace(/[\\<>\[\]*_#\x60!|]/g,'\\$&')
const link=(title:string,url?:string)=>url?.startsWith('https://')?'['+clean(title)+'](<'+encodeURI(url).replaceAll('%25','%')+'>)':clean(title)
export function markdown(b:Briefing) {
  const out=['# '+clean(b.title),'',b.day+' · '+b.foot]
  for(const s of b.sections){
    out.push('','## '+clean(s.heading),'')
    for(const d of s.facts)out.push('- '+clean(d.field)+'　'+clean(d.shown)+'　'+clean(d.context))
    for(const line of s.lines)out.push('- '+clean(line))
    for(const r of s.references)out.push('- '+clean(r.day)+'　'+link(r.title,r.url))
  }
  out.push('','## 来源及缺项','')
  for(const s of b.sources)out.push('- '+clean(s.label)+'　'+link(s.source,s.url)+'　'+clean(s.stamp)+'　'+clean(s.state))
  return out.join('\n')
}
