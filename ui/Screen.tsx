import {lazy,Suspense,useMemo,useState} from 'react'
import {ArrowDown,ArrowUp,ArrowUpDown,ChevronLeft,ChevronRight,Columns3,Filter,Plus,Save,X} from 'lucide-react'
import {useDesk} from './workspace'
import {useData,exportBook} from './api'
import type {Factors,Quote,Factor,Sheet} from './api'
import {fmt,pct,tone,segment,shortPeriod,number,isoDay,label,dayTime} from './model'
import type {Merged,Screen,Filter as Bound} from './model'
import {Dialog,Export,Follow,Load} from './Common'
const ScreenTracking=lazy(()=>import('./ScreenTracking').then(m=>({default:m.ScreenTracking})))
const empty:Screen={board:'',sector:'',watch:false,noST:false,period:'latest',sort:'amount',desc:true,filters:[]}
type Column={id:string;name:string;unit:string;v:(m:Merged)=>number|null|undefined;direction?:boolean}
export const columns:Column[]=[
  {id:'price',name:'最新价',unit:'元',v:m=>m.q?.price},
  {id:'pct',name:'涨跌幅',unit:'%',v:m=>m.q?.pct,direction:true},
  {id:'amount',name:'成交额',unit:'亿',v:m=>by100(m.q?.amount)},
  {id:'turnover',name:'换手率',unit:'%',v:m=>m.q?.turnover},
  {id:'cap',name:'总市值',unit:'亿',v:m=>by100(m.q?.cap)},
  {id:'pe',name:'PE (TTM)',unit:'倍',v:m=>m.q?.pe},
  {id:'pb',name:'市净率',unit:'倍',v:m=>m.q?.pb},
  {id:'revenueYoY',name:'营收同比',unit:'%',v:m=>m.f?.revenueYoY,direction:true},
  {id:'profitYoY',name:'归母同比',unit:'%',v:m=>m.f?.profitYoY,direction:true},
  {id:'roe',name:'加权 ROE',unit:'%',v:m=>m.f?.roe},
  {id:'gross',name:'毛利率',unit:'%',v:m=>m.f?.gross},
  {id:'revenue',name:'营业总收入',unit:'亿',v:m=>by100(m.f?.revenue)},
  {id:'profit',name:'归母净利',unit:'亿',v:m=>by100(m.f?.profit)},
  {id:'margin',name:'归母净利率¹',unit:'%',v:m=>m.f&&number(m.f.revenue)&&m.f.revenue>0&&number(m.f.profit)?m.f.profit/m.f.revenue*100:null},
  {id:'eps',name:'基本 EPS',unit:'元',v:m=>m.f?.eps},
  {id:'bps',name:'每股净资产',unit:'元',v:m=>m.f?.bps},
  {id:'cashPS',name:'每股经营现金流',unit:'元',v:m=>m.f?.cashPS},
  {id:'floatCap',name:'流通市值',unit:'亿',v:m=>by100(m.q?.floatCap)},
]
function by100(n?:number|null){return number(n)?n/1e8:null}
const dict=new Map(columns.map(c=>[c.id,c]))
const scenarios=[
  {name:'全部',filters:[],sort:'amount'},
  {name:'量价活跃',filters:[{field:'amount',min:'5',max:''},{field:'turnover',min:'3',max:''}],sort:'turnover'},
  {name:'营收利润双增',filters:[{field:'revenueYoY',min:'10',max:''},{field:'profitYoY',min:'15',max:''}],sort:'profitYoY'},
  {name:'低估值高回报',filters:[{field:'pe',min:'0.01',max:'20'},{field:'roe',min:'12',max:''}],sort:'roe'},
  {name:'增收不增利',filters:[{field:'revenueYoY',min:'0',max:''},{field:'profitYoY',min:'',max:'0'}],sort:'revenueYoY'},
]
const cell=(x:number|undefined|null,c:Column)=>c.unit==='%'?pct(x,c.direction===true):fmt(x)
const unit=(c:Column)=>c.name+' ('+c.unit+')'
const groupName=(m:Merged)=>m.f?.sector||'未分类'
function matchBounds(row:Merged,conditions:Bound[]){
  return conditions.every(c=>{
    const v=dict.get(c.field)?.v(row)
    return number(v)&&(!c.min||v>=Number(c.min))&&(!c.max||v<=Number(c.max))
  })
}
export function filter(rows:Merged[],s:Screen,codes:string[]){
  const value=dict.get(s.sort)?.v||columns[2].v
  return rows.filter(m=>(!s.board||segment(m.code)===s.board)&&(!s.sector||groupName(m)===s.sector)
    &&(!s.noST||!/(^\*?ST|^S\*?ST|退)/i.test(m.name))&&(!s.watch||codes.includes(m.code))&&matchBounds(m,s.filters))
    .sort((a,b)=>{
      const u=value(a),v=value(b)
      if(!number(u))return number(v)?1:a.code.localeCompare(b.code)
      if(!number(v))return -1
      return (s.desc?v-u:u-v)||a.code.localeCompare(b.code)
    })
}
export function sectorList(rows:Merged[]){
  const groups=new Map<string,number[]>()
  for(const m of rows){
    const name=groupName(m)
    if(!groups.has(name))groups.set(name,[])
    if(number(m.q?.pct))groups.get(name)!.push(m.q.pct)
  }
  return [...groups.entries()].map(([name,v])=>({name,n:v.length,avg:v.length?v.reduce((a,b)=>a+b,0)/v.length:null})).sort((a,b)=>(b.avg??-Infinity)-(a.avg??-Infinity))
}
export function combine(market:Quote[]|undefined,factors:Factor[]|undefined){
  const map=new Map(factors?.map(r=>[r.code,r]))
  return market?market.map(q=>({code:q.code,name:q.name,q,f:map.get(q.code)})):(factors||[]).map(f=>({code:f.code,name:f.name,f})) as Merged[]
}
export function snapshotSheet(rows:Merged[]):Sheet{
  return {name:'选股结果',rows:[['代码','简称','市场','行业','行情日期','行情时间','报告期','公告日期',...columns.map(unit),'行情源','财务源'],
    ...rows.map(m=>[m.code,m.name,segment(m.code),groupName(m),m.q?.day||'',m.q?.time||'',m.f?.period||'',m.f?.filed||'',...columns.map(c=>c.v(m)??null),m.q?.source||'',m.f?'东方财富':''])]}
}
function conditions(s:Screen){
  return [s.board||'沪深北',s.sector||'全部行业',s.noST?'剔除 ST':null,s.watch?'当前自选':null,...s.filters.map(c=>
    (c.min?c.min+' ≤ ':'')+(dict.get(c.field)?unit(dict.get(c.field)!):c.field)+(c.max?' ≤ '+c.max:''))].filter(Boolean).join('，')
}
function periods(){
  const today=isoDay(),year=Number(today.slice(0,4))
  return Array.from({length:6},(_,i)=>year-i).flatMap(y=>['12-31','09-30','06-30','03-31'].map(md=>y+'-'+md)).filter(d=>d<today).slice(0,16)
}
export function Screener({criteria:set,apply}:{criteria:Screen;apply:(s:Screen)=>void}){
  const {desk,market,factors,group,patch,compare,open,notify}=useDesk()
  const custom=useData<Factors>(set.period==='latest'?null:'/api/factors?period='+set.period)
  const financial=set.period==='latest'?factors:custom
  const [page,turn]=useState(0),[selected,pick]=useState<string[]>([])
  const [modal,dialog]=useState(''),[title,rename]=useState('')
  const [visible,show]=useState(columns.slice(0,10).map(c=>c.id))
  const [sectorSearch,sectorType]=useState('')
  const all=useMemo(()=>combine(market.data?.rows,financial.data?.rows),[market.data,financial.data])
  const rows=useMemo(()=>filter(all,set,group.codes),[all,set,group.codes])
  const groups=useMemo(()=>sectorList(all),[all])
  const ranked=groups.filter(g=>g.n>=3&&g.name!=='未分类')
  const breadth=useMemo(()=>{
    const changes=all.map(m=>m.q?.pct).filter(number)
    return {up:changes.filter(x=>x>0).length,down:changes.filter(x=>x<0).length,flat:changes.filter(x=>x===0).length}
  },[all])
  function change(ch:Partial<Screen>){turn(0);apply({...set,...ch})}
  function modify(i:number,c:Partial<Bound>){change({filters:set.filters.map((f,j)=>i===j?{...f,...c}:f)})}
  function save(){
    const name=title.trim()
    if(!name||invalid)return
    if(desk.screens.some(s=>s.name===name)&&!confirm('覆盖同名条件？'))return
    patch({screens:[{name,criteria:set},...desk.screens.filter(s=>s.name!==name)]});dialog('');rename('');notify('已保存筛选条件')
  }
  const limit=50,maxPage=Math.max(0,Math.ceil(rows.length/limit)-1),idx=Math.min(maxPage,page)
  const invalid=set.filters.some(f=>f.min&&f.max&&Number(f.min)>Number(f.max))
  const loading=(!market.data&&market.loading)||(!financial.data&&financial.loading)
  const sliced=rows.slice(idx*limit,idx*limit+limit)
  const displayed=columns.filter(c=>visible.includes(c.id)||set.filters.some(f=>f.field===c.id))
  const leader=ranked.slice(0,3),laggard=ranked.slice(-3).reverse()
  const day=market.data?.day||'暂无行情'
  return <div className="stack">
    <section className="panel">
      <div className="panel-head flex-wrap"><div className="line"><h1>A 股选股</h1>
        <span className="muted">{day}　成交 {market.data?.rows.length.toLocaleString()||'—'} 家</span></div>
        <div className="line"><span className="muted">行情 {market.meta?dayTime(market.meta.fetched):'—'} 获取</span>
          <button className="btn" disabled={market.loading||financial.loading} onClick={()=>{market.refresh();financial.refresh()}}>更新数据</button>
          <Export disabled={!rows.length||loading} run={()=>exportBook('Marcus-选股-'+day,[snapshotSheet(rows),
            {name:'口径',rows:[['项目','内容'],['条件',conditions(set)],['财报',set.period==='latest'?'各自最新累计值':set.period+' 累计值'],['行情日期',day],['行情获取',market.meta?.fetched||''],['财务获取',financial.meta?.fetched||''],['口径','人民币。同比取供应商披露值，归母净利率为归母净利润 / 营业总收入。行业为东方财富分类。'],['注意','行情为当前快照。指定报告期仍使用当前价格与现有重述口径。']]}])}/></div></div>
      <Load r={market} empty="同步沪深北成交快照，首次约需数秒…"/><Load r={financial} empty="正在读取财务指标…"/>
      {market.data&&<div className="breadth">
        <div><div className="between"><b className="up">上涨 {breadth.up}</b><span>平 {breadth.flat}</span><b className="down">下跌 {breadth.down}</b></div>
          <div className="meter">{[breadth.up,breadth.flat,breadth.down].map((x,i)=><i style={{flex:x}} key={i}/>)}</div>
        </div>
        {[leader,laggard].map((arr,i)=><div className="heat" key={i}><span className="muted">{i?'领跌':'领涨'}</span>{arr.map(g=><button key={g.name} className={tone(g.avg)} onClick={()=>change({sector:g.name})} title={g.n+' 家等权平均'}>{g.name}<b>{pct(g.avg)}</b></button>)}</div>)}
      </div>}
      <div className="screen-controls">
        <div className="line flex-wrap">
          <span className="field-name">常用</span>{scenarios.map(s=><button className={'chip '+(JSON.stringify(s.filters)===JSON.stringify(set.filters)?'on':'')} key={s.name} onClick={()=>change({filters:s.filters,sort:s.sort,desc:true})}>{s.name}</button>)}
          <button className="link" onClick={()=>{turn(0);apply(empty);pick([])}}>重置全部</button>
        </div>
        <div className="line flex-wrap">
          <span className="field-name">范围</span>
          <select className="field" aria-label="板块" value={set.board} onChange={e=>change({board:e.target.value})}><option value="">沪深北</option>{['沪市主板','深市主板','创业板','科创板','北交所'].map(b=><option key={b}>{b}</option>)}</select>
          <button className="btn" onClick={()=>dialog('sectors')}>{set.sector||'全部行业'} <Filter size={13}/></button>
          <select className="field" aria-label="财务期间" value={set.period} onChange={e=>change({period:e.target.value})}>
            <option value="latest">最新财报</option>{periods().map(d=><option key={d} value={d}>{shortPeriod(d)}</option>)}</select>
          <label className="check"><input type="checkbox" checked={set.noST} onChange={e=>change({noST:e.target.checked})}/>剔除 ST 及退市标记</label>
          <label className="check"><input type="checkbox" checked={set.watch} onChange={e=>change({watch:e.target.checked})}/>仅{group.name}</label>
        </div>
        <div className="line flex-wrap">
          <span className="field-name">指标</span>
          {set.filters.map((f,i)=><div className="bound" key={i}>
            <select aria-label="筛选指标" value={f.field} onChange={e=>modify(i,{field:e.target.value})}>{columns.map(c=><option key={c.id} value={c.id}>{unit(c)}</option>)}</select>
            <input type="number" placeholder="最小" aria-label="最小值" value={f.min} onChange={e=>modify(i,{min:e.target.value})}/><span>–</span>
            <input type="number" placeholder="最大" aria-label="最大值" value={f.max} onChange={e=>modify(i,{max:e.target.value})}/>
            <button className="icon" title="移除条件" onClick={()=>change({filters:set.filters.filter((_,j)=>i!==j)})}><X size={13}/></button></div>)}
          <button className="btn small" onClick={()=>change({filters:[...set.filters,{field:'pe',min:'',max:''}]})}><Plus size={14}/>添加条件</button>
          <button className="link" disabled={invalid} onClick={()=>dialog('save')}><Save size={14}/>保存条件</button>
        </div>
        {desk.screens.length>0&&<div className="line flex-wrap"><span className="field-name">已存</span>{desk.screens.map(s=><div className="line gap4" key={s.name}><button className="chip" onClick={()=>{turn(0);apply(s.criteria)}}>{s.name}</button><button className="icon" title="删除条件" onClick={()=>{if(confirm('删除「'+s.name+'」？'))patch({screens:desk.screens.filter(x=>x!==s)})}}><X size={14}/></button></div>)}</div>}
        {invalid&&<p className="warning">最小值不能大于最大值。</p>}
      </div>
    </section>
    {!!desk.screens.length&&<Suspense fallback={null}><ScreenTracking apply={s=>{pick([]);turn(0);apply(s)}}/></Suspense>}
    <section className="panel">
      <div className="panel-head flex-wrap">
        <div className="line"><h2>{rows.length.toLocaleString()} 家</h2><span className="muted">匹配结果　{set.sector}</span>
          <button className="icon" title="设置显示列" onClick={()=>dialog('columns')}><Columns3 size={16}/></button>
        </div>
        <div className="line flex-wrap">
          {!!selected.length&&<button className="link" onClick={()=>pick([])}>清空 {selected.length}</button>}
          <button className="btn small" disabled={!selected.length} onClick={()=>{
            const codes=[...new Set([...group.codes,...selected])]
            if(codes.length>120){notify('每组最多 120 只证券');return}
            patch({groups:desk.groups.map(g=>g===group?{...g,codes}:g)});notify('已加入「'+group.name+'」')
          }}>加入自选</button>
          <button className="btn primary small" disabled={selected.length<2||selected.length>8} onClick={()=>compare(selected)}>对比已选 {selected.length}/8</button>
        </div>
      </div>
      <div className="table-scroll screen-table">
        <table className="data-table"><thead><tr>
          <th className="pin"><div className="line"><input type="checkbox" aria-label="选择本页" checked={!!sliced.length&&sliced.every(r=>selected.includes(r.code))} onChange={e=>pick(e.target.checked?[...new Set([...selected,...sliced.map(r=>r.code)])]:selected.filter(c=>!sliced.some(s=>s.code===c)))}/>证券</div></th>
          <th>行业</th>
          {displayed.map(c=><th key={c.id}><button onClick={()=>change({sort:c.id,desc:set.sort!==c.id||!set.desc})} className={c.id===set.sort?'sorted':''}>{c.name}{c.unit==='亿'?'(亿)':''}{set.sort!==c.id?<ArrowUpDown size={12}/>:set.desc?<ArrowDown size={13}/>:<ArrowUp size={13}/>}</button></th>)}
          <th>报告期</th>
        </tr></thead>
        <tbody>{sliced.map(m=><tr key={m.code} className={selected.includes(m.code)?'selected':''}>
          <td className="pin"><div className="line gap4"><input type="checkbox" aria-label={'选择 '+m.name} checked={selected.includes(m.code)} onChange={e=>pick(e.target.checked?[...selected,m.code]:selected.filter(c=>c!==m.code))}/>
            <Follow code={m.code} compact/><button className="security" onClick={()=>open(m.code)}>{m.name}<small>{label(m.code)}</small></button></div></td>
          <td><button className="hover-link" onClick={()=>change({sector:groupName(m)})}>{groupName(m)}</button></td>
          {displayed.map(c=><td key={c.id} className={c.direction?tone(c.v(m)):''}>{cell(c.v(m),c)}</td>)}<td title={m.f?.filed}>{shortPeriod(m.f?.period)}</td>
        </tr>)}</tbody></table></div>
      {!rows.length&&!loading&&<div className="empty">没有同时满足条件的证券。缺少所选指标的公司已排除。</div>}
      <div className="pager">
        <small>行业涨跌等权计算，至少 3 家。财务为累计口径，¹ 归母净利率使用营业总收入。切换财期保留当前行情。</small>
        <div className="line"><button className="icon" disabled={idx<=0} onClick={()=>turn(idx-1)}><ChevronLeft size={16}/></button>
          {idx+1} / {maxPage+1}
          <button className="icon" disabled={idx>=maxPage} onClick={()=>turn(idx+1)}><ChevronRight size={16}/></button></div>
      </div>
    </section>
    {modal==='save'&&<Dialog title="保存筛选条件" close={()=>dialog('')}><p>{conditions(set)}</p><form className="line" onSubmit={e=>{e.preventDefault();save()}}><input className="field grow" autoFocus required maxLength={32} value={title} onChange={e=>rename(e.target.value)} placeholder="筛选名称"/><button className="btn primary">保存</button></form></Dialog>}
    {modal==='sectors'&&<Dialog wide title="行业涨跌 · 点击选择" close={()=>dialog('')}>
      <div className="line"><input autoFocus className="field grow" placeholder="搜索行业" value={sectorSearch} onChange={e=>sectorType(e.target.value)}/>
        <button className="btn" onClick={()=>{change({sector:''});sectorType('');dialog('')}}>全部行业</button></div>
      <div className="sector-list">{groups.filter(g=>g.name.includes(sectorSearch)).map(g=><button key={g.name} onClick={()=>{change({sector:g.name});sectorType('');dialog('')}}><b>{g.name}</b><span className={tone(g.avg)}>{pct(g.avg)}</span><small>{g.n} 家成交</small></button>)}</div>
    </Dialog>}
    {modal==='columns'&&<Dialog title="显示列" close={()=>dialog('')}><div className="check-grid">{columns.map(c=><label className="check" key={c.id}><input type="checkbox" checked={visible.includes(c.id)} onChange={e=>show(e.target.checked?[...visible,c.id]:visible.filter(k=>k!==c.id))}/>{c.name}</label>)}</div>
      <div className="actions"><button className="btn" onClick={()=>show(columns.map(c=>c.id))}>全选</button><button className="btn primary" onClick={()=>dialog('')}>完成</button></div></Dialog>}
  </div>
}
export {empty as emptyScreen}
