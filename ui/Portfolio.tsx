import {useMemo,useState} from 'react'
import {ClipboardPaste,PencilLine,Plus,Trash2} from 'lucide-react'
import {Dialog,Export,Finder,Load,Refresh} from './Common'
import {exportBook,useData} from './api'
import type {Quote} from './api'
import {useDesk} from './workspace'
import {directSymbol,fmt,isCode,isIndex,isoDay,label,number,pct,position,quotesPath,tone} from './model'
import type {Holding} from './model'
import {seriesColors} from './chart'
import {Exposure,useExposure} from './Exposure'

export function parsePositions(text:string){
  const records:Record<string,Holding>={}
  for(const [i,line] of text.trim().split(/\r?\n/).entries()){
    if(!line.trim())continue
    const fields=line.trim().split(/[\s,，;；]+/)
    if(!i&&/^(证券(代码)?|代码|symbol|ticker|code)$/i.test(fields[0])&&!number(Number(fields[1])))continue
    const [symbol,shares,cost,money]=fields,currency=money?.toUpperCase()
    const code=directSymbol(currency==='CNY'&&/^\d{1,5}$/.test(symbol)&&!/^8\d{4}$/.test(symbol)?symbol.padStart(6,'0'):symbol)
    const decimal=/^(?:\d+(?:\.\d*)?|\.\d+)$/
    if(!code||!isCode(code)||isIndex(code)||!decimal.test(shares)||!decimal.test(cost)||+shares<=0||+cost<0||!number(+shares * +cost)||fields.length!==4||!['CNY','HKD','USD'].includes(currency)||
      (code.startsWith('us')&&currency!=='USD')||(/^\d{6}$/.test(code)&&currency!=='CNY'))
      throw Error('第 '+(i+1)+' 行需要证券代码、正股数、非负成本和币种')
    if(records[code])throw Error('重复的证券代码 '+label(code))
    records[code]={shares:+shares,cost:+cost,currency}
  }
  if(!Object.keys(records).length)throw Error('尚未找到持仓')
  return records
}
function ImportHoldings({close}:{close:()=>void}){
  const {desk,patch,notify}=useDesk()
  const [text,set]=useState('')
  const preview=useMemo(()=>{
    try{return {rows:parsePositions(text),error:''}}catch(e){return {rows:null,error:e instanceof Error?e.message:'输入有误'}}
  },[text])
  const rows=Object.entries(preview.rows||{})
  const count=rows.filter(([code])=>desk.positions[code]).length
  const result={...desk.positions,...preview.rows}
  return <Dialog title="从 Excel 粘贴持仓" close={close}>
    <p>每行四列，依次为代码、股数、每股成本和币种。支持 CNY、HKD 和 USD。请去掉数字中的千位逗号。</p>
    <textarea className="field" rows={6} value={text} aria-label="粘贴持仓" onChange={e=>set(e.target.value)} placeholder={'600519.SH 100 1250 CNY\n00700.HK 200 340 HKD\nAAPL 10 180 USD'}/>
    {text&&preview.error&&<p className="warning">{preview.error}</p>}
    {!!rows.length&&<><p>将新增 {rows.length-count} 项，覆盖 {count} 项。其余持仓保留。</p><div className="table-scroll">
      <table className="data-table"><thead><tr><th>代码</th><th>股数</th><th>成本</th><th>币种</th></tr></thead><tbody>
      {rows.slice(0,10).map(([c,h])=><tr key={c}><td>{label(c)}</td><td>{h.shares}</td><td>{h.cost}</td><td>{h.currency}</td></tr>)}</tbody></table></div></>}
    {Object.keys(result).length>100&&<p className="warning">持仓超过 100 项，请减少后再导入。</p>}
    <div className="actions"><button className="btn" onClick={close}>取消</button>
      <button className="btn primary" disabled={!rows.length||Object.keys(result).length>100} onClick={()=>{patch({positions:result});notify('已保存 '+rows.length+' 项持仓');close()}}>确认导入</button></div>
  </Dialog>
}
export function HoldingEditor({initial,close}:{initial:string;close:()=>void}){
  const {desk,patch,name,notify,quotes}=useDesk()
  const [code,choose]=useState(initial)
  const [qty,setQty]=useState(String(desk.positions[initial]?.shares??''))
  const [cost,setCost]=useState(String(desk.positions[initial]?.cost??''))
  const [accepted,accept]=useState(false)
  const r=useData<Quote[]>(code&&!quotes.get(code)?quotesPath([code]):null)
  const q=quotes.get(code)||r.data?.[0],held=desk.positions[code]
  function select(c:string){
    if(isIndex(c)){notify('指数不能作为股票持仓');return}
    choose(c);accept(false);setQty(String(desk.positions[c]?.shares??''));setCost(String(desk.positions[c]?.cost??''))
  }
  const currency=q?.currency||held?.currency
  const mismatch=held&&q&&held.currency!==q.currency
  const ok=!!currency&&!!code&&!isIndex(code)&&!!qty&&!!cost&&number(+cost)&&number(+qty)&&+qty>0&&+cost>=0&&number(+qty * +cost)&&(!mismatch||accepted)
  return <Dialog title={held?'编辑持仓':'添加持仓'} close={close}>
    <form className="form-stack" onSubmit={e=>{
      e.preventDefault()
      if(!ok||!currency)return
      if(!held&&Object.keys(desk.positions).length>=100){notify('最多保存 100 项持仓');return}
      patch({positions:{...desk.positions,[code]:{shares:+qty,cost:+cost,currency}},
        names:{...desk.names,[code]:q?.name||name(code)}});notify('已保存 '+name(code)+' 的持仓');close()
    }}>
      <Finder onSelect={s=>select(s.code)} placeholder="查找其他证券"/>
      {code&&<div className="between"><b>{q?.name||name(code)}　{label(code)}</b><span>最新价 {fmt(q?.price)} {currency}</span></div>}
      {code&&!quotes.get(code)&&<Load r={r}/>}
      {mismatch&&<label className="caution line"><input type="checkbox" checked={accepted} onChange={e=>accept(e.target.checked)}/>原持仓币种为 {held.currency}，报价币种为 {currency}。未自动换汇，我已核对新币种成本。</label>}
      <label>持有股数<input className="field" type="number" min="0" step="any" required placeholder="股数，不是手数" value={qty} onChange={e=>setQty(e.target.value)}/></label>
      <label>每股成本 {currency}<input className="field" type="number" min="0" step="any" required placeholder="含已计入成本的费用" value={cost} onChange={e=>setCost(e.target.value)}/></label>
      <div className="between"><span className="muted">持仓成本</span><b>{ok?fmt(+qty*+cost)+' '+currency:'—'}</b></div>
      <div className="actions"><button type="button" className="btn" onClick={close}>取消</button><button className="btn primary" disabled={!ok}>保存持仓</button></div>
    </form>
  </Dialog>
}
type Row=ReturnType<typeof position>&{code:string;h:Holding;q?:Quote;name:string;sector:string}
export function currencyBook(currency:string,rows:Row[]){
  rows=[...rows].sort((a,b)=>(b.value??-1)-(a.value??-1))
  const priced=rows.filter(r=>number(r.value))
  const value=priced.reduce((s,r)=>s+r.value!,0),cost=priced.reduce((s,r)=>s+r.cost,0)
  const days=new Set(priced.map(r=>r.q!.day))
  const current=[...days].sort().at(-1)
  const today=days.size===1&&priced.every(r=>number(r.today))&&priced.length?priced.reduce((s,r)=>s+r.today!,0):null
  return {currency,rows,priced,value,cost,today,pnl:value-cost,
    date:days.size>1?'报价日期不一':current,ret:cost>0?100*(value-cost)/cost:null}
}
function Book({book}:{book:ReturnType<typeof currencyBook>}){
  const {patch,desk,open,compare}=useDesk()
  const {currency,rows,priced,value,cost,today,pnl,date,ret}=book
  const [selected,choose]=useState(''),[sector,setSector]=useState(''),[shock,setShock]=useState('-10')
  const groups=new Set(rows.map(r=>r.sector))
  const exposed=priced.filter(r=>!sector||r.sector===sector).reduce((s,r)=>s+r.value!,0)
  const impact=shock&&number(+shock)&&+shock>=-100?exposed*(+shock/100):null
  function remove(r:Row){
    if(!confirm('移除 '+r.name+' 的持仓？'))return
    const next={...desk.positions};delete next[r.code];patch({positions:next})
  }
  return <section className="panel book">
    <div className="panel-head flex-wrap"><div className="line"><h2>{currency} 持仓</h2><span className="muted">{date}　{priced.length} / {rows.length} 项可估值</span></div>
      {priced.length>1&&<button className="link" onClick={()=>compare(priced.slice(0,8).map(r=>r.code))}>对比前 {Math.min(8,priced.length)} 项</button>}</div>
    {priced.length<rows.length&&<div className="caution">缺报价或币种不匹配的持仓未计入汇总。请核对下表。</div>}
    {!!priced.length&&<div className="book-summary">
      <div><span>市值</span><b>{fmt(value)}</b></div><div><span>持仓成本</span><b>{fmt(cost)}</b></div>
      <div><span>当日价格影响</span><b className={tone(today)}>{fmt(today,2,true)}</b></div>
      <div><span>浮动盈亏</span><b className={tone(pnl)}>{fmt(pnl,2,true)}</b></div><div><span>浮动盈亏率</span><b className={tone(ret)}>{pct(ret)}</b></div>
    </div>}
    {value>0&&<div className="allocation">{rows.map((r,i)=>r.value?<span title={r.name+' '+pct(100*r.value/value,false)} key={r.code} style={{background:seriesColors[i%8],flex:r.value}}/>:null)}</div>}
    <div className="table-scroll"><table className="data-table">
      <thead><tr>{['证券','股数','每股成本','报价日期','最新价','市值','权重','当日影响','浮动盈亏','盈亏率','操作'].map((k,i)=><th key={k} className={i===0?'pin':''}>{k}</th>)}</tr></thead>
      <tbody>{rows.map((r,i)=><tr key={r.code}><td className="pin"><div className="line"><i className="dot" style={{background:seriesColors[i%8]}}/><button className="security" onClick={()=>open(r.code)}>{r.name}<small>{label(r.code)}</small></button></div></td>
        <td>{r.h.shares}</td><td>{r.h.cost}</td><td>{r.q?.day||'—'}</td><td>{r.q&&r.q.currency!==currency?'币种不符':fmt(r.q?.price)}</td>
        <td>{fmt(r.value)}</td><td>{value>0&&r.value?pct(r.value/value*100,false):'—'}</td><td className={tone(r.today)}>{fmt(r.today,2,true)}</td>
        <td className={tone(r.pnl)}>{fmt(r.pnl,2,true)}</td><td className={tone(r.ret)}>{pct(r.ret)}</td><td>
          <button className="icon" title="编辑" onClick={()=>choose(r.code)}><PencilLine size={15}/></button><button className="icon" title="移除" onClick={()=>remove(r)}><Trash2 size={15}/></button></td>
      </tr>)}</tbody></table></div>
    {!!priced.length&&<div className="shock">
      <b>情景测算</b><select className="field" aria-label="冲击范围" value={sector} onChange={e=>setSector(e.target.value)}><option value="">全部持仓</option>{[...groups].map(g=><option key={g}>{g}</option>)}</select>
      <span>价格变化</span><input className="field" aria-label="冲击幅度" value={shock} type="number" min="-100" onChange={e=>setShock(e.target.value)}/>%　
      <span>市值影响 <b className={tone(impact)}>{fmt(impact,2,true)}</b></span><span>测算后市值 <b>{fmt(number(impact)?value+impact:null)}</b></span>
    </div>}
    {selected&&<HoldingEditor initial={selected} close={()=>choose('')}/>}
  </section>
}
export function Portfolio(){
  const {desk,name,quotes,factorMap,quoteResource,nav,group,open}=useDesk()
  const [modal,dialog]=useState('')
  const rows=Object.entries(desk.positions).map(([code,h])=>({name:name(code),code,h,q:quotes.get(code),
    sector:factorMap.get(code)?.sector||'未分类',...position(h,quotes.get(code))}))
  const books=Array.from(new Set(rows.map(r=>r.h.currency))).map(c=>currencyBook(c,rows.filter(r=>r.h.currency===c)))
  const fx=useExposure(books)
  const download=()=>exportBook('Marcus-持仓-'+isoDay(),[{name:'持仓',rows:[
    ['代码','股数','每股成本','币种','简称','行业','报价日','报价时间','价格','报价币种','市值','当日影响','浮动盈亏','盈亏率 (%)','来源'],
    ...rows.map(r=>[label(r.code),r.h.shares,r.h.cost,r.h.currency,r.name,r.sector,r.q?.day||'',r.q?.time||'',r.q?.price??null,r.q?.currency||'',r.value,r.today,r.pnl,r.ret,r.q?.source||''])]},
    {name:'币种汇总',rows:[['币种','可估值','总项数','市值','成本','当日价格影响','浮动盈亏','浮动盈亏率 (%)'],...books.map(b=>[b.currency,b.priced.length,b.rows.length,b.priced.length?b.value:null,b.priced.length?b.cost:null,b.today,b.priced.length?b.pnl:null,b.ret])]},...fx.sheets])
  return <div className="stack">
    <section className="panel"><div className="panel-head flex-wrap"><h1>我的组合</h1>
      <div className="line flex-wrap"><Refresh r={quoteResource}/><Export run={download} disabled={!rows.length}/>
        <button className="btn" onClick={()=>dialog('import')}><ClipboardPaste size={15}/>从 Excel 粘贴</button>
        <button className="btn primary" onClick={()=>dialog('add')}><Plus size={15}/>添加持仓</button></div></div>
      <Load r={quoteResource}/>
      <div className="info-line">按交易币种分开统计。当日影响为当前股数 × 当日价差。未计交易时点、现金分红、汇兑和额外费用。</div></section>
    <Exposure model={fx}/>
    {books.map(b=><Book key={b.currency} book={b}/>)}
    {!books.length&&<div className="panel blank-book"><h2>先记一笔持仓</h2><p>点击一只自选股，填入持有股数和平均成本，就能查看当日涨跌对组合的影响。</p>
      <div className="line flex-wrap">{group.codes.filter(c=>!isIndex(c)).slice(0,8).map(c=><button className="btn" key={c} onClick={()=>dialog(c)}><Plus size={14}/>{name(c)}</button>)}</div></div>}
    {modal==='import'?<ImportHoldings close={()=>dialog('')}/>:modal?<HoldingEditor initial={modal==='add'?(isIndex(nav.code)?'':nav.code):modal} close={()=>dialog('')}/>:null}
  </div>
}
