import {lazy,Suspense,useCallback,useEffect,useMemo,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Activity,ArrowRight,BellPlus,Check,ClipboardList,Columns2,ExternalLink,Landmark,LineChart,ListFilter,NotebookPen,PanelLeftClose,PanelLeftOpen,PieChart,Plus,Settings2,Star,Wallet,WifiOff,X} from 'lucide-react'
import './base.css'
import {useData,json} from './api'
import type {Quote,Factors,Market,Security} from './api'
import {amount,fmt,evaluateRule,indices,isCN,isIndex,isoDay,label,pages,panels,pct,presets,quotesPath,readNav,tone} from './model'
import type {Nav,OpenStock,Page,Tab,Screen,Note} from './model'
import {backup,Guard,useDesk,useWorkspace,WorkspaceContext} from './workspace'
import {Dialog,Finder,Follow,GroupMenu,Load,Refresh} from './Common'
import {PriceChart} from './chart'
import {Finance,FinanceBrief,Valuation} from './Finance'
import {Research,Headlines} from './Research'
import {GlobalFinance} from './GlobalFinance'
import {Screener,emptyScreen} from './Screen'
import {Compare,PeerMini} from './Compare'
import {HoldingEditor,Portfolio} from './Portfolio'
import {Journal,NoteEditor,RuleEditor} from './Journal'
import type {Draft} from './Journal'
import {Settings} from './Settings'
import {Calendar} from './Calendar'
import './terminal.css'

const Macro=lazy(()=>import('./Macro').then(m=>({default:m.Macro})))
const Today=lazy(()=>import('./Today').then(m=>({default:m.Today})))
const Brief=lazy(()=>import('./Brief').then(m=>({default:m.Brief})))
const menuIcons={today:Activity,stock:LineChart,screen:ListFilter,compare:Columns2,macro:Landmark,portfolio:PieChart,journal:ClipboardList}
const shortNav={today:'今日',stock:'个股',screen:'选股',compare:'对比',macro:'宏观',portfolio:'组合',journal:'跟踪'}
const stripCodes=['sh000001','sz399001','sz399006','sh000300','hkHSI','us.IXIC','us.INX']
const assets=Object.entries(indices).map(([code,name])=>({code,name}))
type Profile={name?:string;business?:string;sector?:string;province?:string;listed?:string;owner?:string;staff?:number;source:string}
const pageItems=Object.keys(pages) as Page[]

function IndexStrip(){
  const {quotes,open,nav}=useDesk()
  return <div className="index-strip">{stripCodes.map(code=>{
    const r=quotes.get(code)
    return <button className={code===nav.code?'active':''} title={r?r.day+' '+r.time+' · '+r.source:'查看指数'} onClick={()=>open(code)} key={code}>
      <span>{indices[code]}</span><b className={tone(r?.pct)}>{fmt(r?.price)}</b><strong className={tone(r?.pct)}>{pct(r?.pct)}</strong>
    </button>
  })}</div>
}
function Watch({close}:{close:()=>void}){
  const {group,toggle,quotes,quoteResource,name,open,nav}=useDesk()
  const [sort,order]=useState(0),[add,show]=useState(false)
  const codes=sort?[...group.codes].sort((a,b)=>((quotes.get(b)?.pct??-Infinity)-(quotes.get(a)?.pct??-Infinity))*sort):group.codes
  const seen=Array.from(new Set([nav.code,...codes])).map(c=>quotes.get(c)?.day).filter(Boolean)
  return <aside className="watch panel">
    <div className="panel-head"><div className="line gap4"><GroupMenu/><small>{codes.length}</small></div>
      <div className="line gap4"><Refresh r={quoteResource}/><button className="icon" aria-label="添加自选" title="添加自选" onClick={()=>show(true)}><Plus size={17}/></button>
      <button className="icon mobile-only" onClick={close}><X size={16}/></button></div></div>
    <div className="watch-cols"><span>名称 / 代码</span><span>最新价</span><button onClick={()=>order(sort===0?1:sort===1?-1:0)}>涨跌幅 {sort===1?'↓':sort===-1?'↑':'⇅'}</button></div>
    <div className="watch-rows">
      {codes.map(c=>{
        const q=quotes.get(c)
        return <div className={'watch-row '+(nav.code===c?'active':'')} key={c}>
          <button title={q?q.day+' '+q.time+' '+q.source:label(c)} onClick={()=>{open(c);close()}}>
            <span><b>{name(c)}</b><small>{label(c)}</small></span><strong className={tone(q?.pct)}>{fmt(q?.price)}</strong>
            <em className={tone(q?.pct)}>{pct(q?.pct)}</em>
          </button>
          <button className="remove-star" onClick={()=>toggle(c)} aria-label={'移出 '+name(c)} title="移出自选"><X size={11}/></button>
        </div>
      })}
    </div>
    {!codes.length&&<div className="empty">用右上角的 + 添加证券。</div>}
    <button className="add-watch" onClick={()=>show(true)}><Plus size={14}/>添加自选</button>
    <div className="watch-foot"><button className="link" onClick={()=>{location.hash='journal/'+nav.code+'/changes';close()}}>自选变动 <ArrowRight size={14}/></button>
      <small>{seen.length&&new Set(seen).size===1?seen[0]:'各市场当地时间'}</small></div>
    {add&&<Dialog title={'添加至「'+group.name+'」'} close={()=>show(false)}>
      <Finder auto placeholder="输入代码、公司名或拼音" onSelect={s=>{
        if(!group.codes.includes(s.code))toggle(s.code)
        open(s.code);show(false);close()
      }}/>
      <div className="dialog-hint">支持沪深北股票、港美股和主要指数。输入 600519、00700 或 AAPL 即可查找。</div>
    </Dialog>}
  </aside>
}

function QuoteHeader({code,rule,hold}:{code:string;rule:()=>void;hold:()=>void}){
  const {quotes,name,factorMap,desk,compare,editNote,quoteResource,notify,patch}=useDesk()
  const q=quotes.get(code),index=isIndex(code),f=factorMap.get(code)
  const list:[string,string][]=[['今开',fmt(q?.open)],['昨收',fmt(q?.prev)],['最高',fmt(q?.high)],['最低',fmt(q?.low)],
    ['成交额',amount(q?.amount)],['成交量',amount(q?.volume)],...(!index?[
      ['换手率',pct(q?.turnover,false)],['总市值',amount(q?.cap)],['PE (TTM)',fmt(q?.pe)],['市净率',fmt(q?.pb)]] as [string,string][]:[])]
  function add(){
    if(desk.peer.includes(code)){compare(desk.peer);return}
    if(desk.peer.length>=8){notify('对比列表已满，请先移除一项');return}
    const peer=[code,...desk.peer]
    patch({peer});notify('已加入对比列表，可在「对比分析」中查看')
  }
  return <div className="quote-info">
    <div className="between flex-wrap">
      <div className="identity"><h1>{q?.name||name(code)}</h1><span>{label(code)}</span>
        {f?.sector&&<small>{f.sector}</small>}{q&&!index&&<small>{q.currency}</small>}</div>
      <div className="quote-actions">
        <Follow code={code}/><button className="btn" onClick={add}><Columns2 size={15}/>{desk.peer.includes(code)?'查看对比':'加入对比'}</button>
        {!index&&<button className="icon btn" title="记录持仓" aria-label="记录持仓" onClick={hold}><Wallet size={16}/></button>}
        <button className="icon btn" title="跟踪条件" aria-label="跟踪条件" onClick={rule}><BellPlus size={16}/></button>
        <button className="btn primary" onClick={()=>editNote(code)}><NotebookPen size={15}/>写笔记</button>
      </div>
    </div>
    <div className="quote-main">
      <div className="price-group">
        <div className={tone(q?.pct)}><strong>{fmt(q?.price)}</strong><b>{fmt(q?.change,2,true)}　{pct(q?.pct)}</b></div>
        <small>{q?q.day+' '+q.time+'　'+q.source:quoteResource.loading?'正在查询…':'暂无有效报价'}</small>
      </div>
      <div className="key-numbers">{list.map(([k,v])=><div key={k}><span>{k}</span><b>{v}</b></div>)}</div>
    </div>
  </div>
}
function ProfileBlock({code}:{code:string}){
  const profile=useData<Profile>('/api/profile?code='+code)
  const d=profile.data
  return <section className="panel profile"><div className="panel-head"><h2>公司资料</h2>
    <a className="link" target="_blank" rel="noreferrer" href={'https://emweb.eastmoney.com/PC_HSF10/CompanySurvey/Index?type=web&code='+(code.startsWith('6')?'SH':code.startsWith('92')?'BJ':'SZ')+code}>东方财富 <ExternalLink size={13}/></a></div>
    <Load r={profile}/>
    {d&&<div className="profile-body"><b>{d.name}</b><p>{d.business||'暂无主营描述'}</p>
      <dl>{[['行业',d.sector],['地区',d.province],['上市日期',d.listed],['实际控制人',d.owner],['员工人数',fmt(d.staff,0)]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v||'—'}</dd></div>)}</dl>
    </div>}
  </section>
}
function Stock(){
  const {nav,quotes,desk,patch,open,editNote,notify}=useDesk()
  const {code}=nav
  const index=isIndex(code),cn=isCN(code),q=quotes.get(code)
  const tabs:Tab[]=cn?['overview','finance','reports','valuation','brief','calendar','notes']:index?['overview','notes']:['overview','finance','brief','notes']
  const tab=tabs.includes(nav.tab)?nav.tab:'overview'
  const [modal,show]=useState(''),[view,select]=useState<'filings'|'reports'>(location.hash.endsWith('/research-reports')?'reports':'filings')
  const change=(key:Tab)=>open(code,key)
  function research(v:'filings'|'reports'){select(v);change('reports')}
  const financial={code,quote:q,onFinance:()=>change('finance'),onFilings:()=>research('filings'),onClip:(t:string)=>editNote(code,t)}
  return <div className="stock stack">
    <section className="panel stock-head">
      <QuoteHeader code={code} rule={()=>show('rule')} hold={()=>show('holding')}/>
      <nav className="subtabs">{tabs.map(k=><button className={k===tab?'on':''} key={k} onClick={()=>change(k)}>
        {k==='finance'&&!cn?'财务与披露':panels[k]}{k==='notes'&&desk.notes.some(n=>n.code===code)?' '+desk.notes.filter(n=>n.code===code).length:''}</button>)}</nav>
    </section>
    {tab==='overview'&&(cn?<div className="overview">
      <PriceChart code={code} quote={q}/>
      <FinanceBrief {...financial}/>
      <div className="stack"><section className="panel"><Headlines code={code} onMore={research}/></section><ProfileBlock code={code}/></div>
      <div className="stack"><PeerMini code={code}/><QuickNotes code={code}/></div>
    </div>:<>
      <PriceChart code={code} quote={q}/>
      {!index&&<GlobalFinance {...financial}/>}
      <QuickNotes code={code}/>
    </>)}
    {tab==='finance'&&(cn?<Finance {...financial}/>:<GlobalFinance {...financial}/>)}
    {tab==='reports'&&<Research initial={view} {...financial}/>}
    {tab==='valuation'&&<Valuation {...financial} saved={desk.valuations[code]} scenarios={desk.scenarios?.[code]}
      onScenarios={models=>patch(d=>({scenarios:{...d.scenarios,[code]:models}}))}
      onSave={model=>{
      patch({valuations:{...desk.valuations,[code]:model}});notify('估值假设已保存')
    }}/>}
    {tab==='notes'&&<Journal code={code}/>}
    {tab==='calendar'&&<Calendar code={code}/>}
    {tab==='brief'&&<Brief code={code}/>}
    {modal==='rule'&&<RuleEditor initial={code} close={()=>show('')}/>}
    {modal==='holding'&&<HoldingEditor initial={code} close={()=>show('')}/>}
  </div>
}
function QuickNotes({code}:{code:string}){
  const {desk,open,editNote}=useDesk()
  const notes=desk.notes.filter(n=>n.code===code).slice(0,3)
  return <section className="panel"><div className="panel-head"><h2>近期笔记</h2><button className="link" onClick={()=>open(code,'notes')}>查看全部 <ArrowRight size={14}/></button></div>
    <div className="quick-notes">{notes.map(n=><button onClick={()=>editNote(code,n.text,n)} key={n.id}><small>{n.at.slice(0,10)}</small><span>{n.text}</span></button>)}
    <button className="link" onClick={()=>editNote(code)}><Plus size={14}/>记录判断与下次复核日</button></div></section>
}
function App(){
  const saved=useWorkspace()
  if(saved.state==='loading')return <div className="startup"><img width="44" src="/mark.svg" alt=""/><strong>Marcus 投研终端</strong></div>
  return <Guard blocked={saved.state==='blocked'?saved.error:''} retry={()=>location.reload()}><Terminal saved={saved}/></Guard>
}
function Terminal({saved}:{saved:ReturnType<typeof useWorkspace>}){
  const {desk,patch}=saved
  const [offline,mode]=useState<boolean|null>(null)
  useEffect(()=>{
    let mounted=true
    const check=()=>{
      if(!document.hidden)json<{offline:boolean}>('/api/network').then(r=>{if(mounted)mode(r.offline)}).catch(()=>{if(mounted)mode(null)})
    }
    check()
    document.addEventListener('visibilitychange',check)
    return()=>{mounted=false;document.removeEventListener('visibilitychange',check)}
  },[])
  const [nav,route]=useState<Nav>(readNav),[alert,announce]=useState(''),[draft,edit]=useState<Draft|null>(null)
  const [settings,configure]=useState(false),[watch,toggleWatch]=useState(false),[collapsed,collapse]=useState(false)
  const [screen,apply]=useState<Screen>(emptyScreen)
  const group=desk.groups.find(g=>g.id===desk.active)!
  const mainDir=useData<Security[]>('/api/directory')
  const international=useData<Security[]>('/api/global-directory')
  const all=useMemo(()=>[...assets,...presets,...(mainDir.data||[]),...(international.data||[])],[mainDir.data,international.data])
  const names=useMemo(()=>new Map(all.map(r=>[r.code,r.name])),[all])
  const market=useData<Market>('/api/snapshot',nav.page==='screen'||nav.page==='today'?601000:0)
  const factors=useData<Factors>('/api/factors',21605000)
  const factorMap=useMemo(()=>new Map(factors.data?.rows.map(f=>[f.code,f])),[factors.data])
  const snapshot=useMemo(()=>new Map(market.data?.rows.map(q=>[q.code,q])),[market.data])
  const symbols=useMemo(()=>[...new Set([...stripCodes,nav.code,...group.codes,...desk.peer,...Object.keys(desk.positions),...desk.rules.map(r=>r.code)])],[nav.code,group.codes,desk.peer,desk.positions,desk.rules])
  const quotesA=useData<Quote[]>(quotesPath(symbols.slice(0,150)))
  const quotesB=useData<Quote[]>(quotesPath(symbols.slice(150)))
  const quoteResource=useMemo(()=>{
    if(symbols.length<=150)return quotesA
    const data=[...(quotesA.data||[]),...(quotesB.data||[])]
    const meta=quotesA.meta||quotesB.meta
    return {...quotesA,data:data.length?data:undefined,error:quotesA.error||quotesB.error,loading:quotesA.loading||quotesB.loading,
      meta:meta?{...meta,stale:!!(quotesA.meta?.stale||quotesB.meta?.stale),warning:quotesA.meta?.warning||quotesB.meta?.warning}:undefined,
      refresh:()=>{quotesA.refresh();quotesB.refresh()}}
  },[quotesA,quotesB,symbols.length])
  const quotes=useMemo(()=>{
    const map=new Map(quoteResource.data?.map(q=>[q.code,q]))
    for(const c of symbols){
      const row=snapshot.get(c)
      if(!map.has(c)&&row)map.set(c,row)
    }
    return map
  },[quoteResource.data,symbols,snapshot])
  const name=(c:string)=>quotes.get(c)?.name||factorMap.get(c)?.name||desk.names[c]||names.get(c)||label(c)
  const notify=useCallback((v:string)=>announce(v),[])
  useEffect(()=>{if(!alert)return;const t=setTimeout(()=>announce(''),3400);return()=>clearTimeout(t)},[alert])
  useEffect(()=>{
    function go(){route(readNav());toggleWatch(false);window.scrollTo({top:0})}
    window.addEventListener('hashchange',go)
    return ()=>window.removeEventListener('hashchange',go)
  },[])
  useEffect(()=>{document.title=(nav.page==='stock'?name(nav.code)+' '+label(nav.code):pages[nav.page])+' · Marcus 投研终端'},[nav,quotes])
  const ref=useRef(quoteResource.refresh)
  ref.current=quoteResource.refresh
  useEffect(()=>{
    const timer=setInterval(()=>{if(!document.hidden)ref.current()},60000)
    return ()=>clearInterval(timer)
  },[])
  const page=(p:Page)=>{location.hash=[p,nav.code,nav.tab].join('/');toggleWatch(false)}
  const open:OpenStock=(c,t='overview')=>{location.hash=['stock',c,t].join('/');toggleWatch(false)}
  const inGroup=(c:string)=>group.codes.includes(c)
  const toggle=(code:string)=>{
    const remove=inGroup(code)
    if(!remove&&group.codes.length>=120){notify('每组最多可添加 120 只证券');return}
    const codes=remove?group.codes.filter(c=>c!==code):[code,...group.codes]
    patch({groups:desk.groups.map(g=>g.id===group.id?{...g,codes}:g),names:{...desk.names,[code]:name(code)}})
    notify(name(code)+(remove?' 已移出':' 已加入')+'「'+group.name+'」')
  }
  const compare=(codes:string[])=>{patch({peer:[...new Set(codes)].slice(0,8)});page('compare')}
  const editNote=(code:string,text='',note?:Note)=>edit({code,text,note})
  const notifications=desk.rules.filter(r=>evaluateRule(r,quotes.get(r.code),factorMap.get(r.code),quoteResource,factors).hit).length+
    desk.notes.filter(n=>n.due&&n.due<=isoDay()&&!n.done).length
  const onStock=nav.page==='stock',showWatch=onStock&&!collapsed
  const common={desk,patch,nav,page,open,compare,group,quotes,quoteResource,market,factors,factorMap,directory:all,name,inGroup,toggle,editNote,notify}
  return <WorkspaceContext.Provider value={common}>
    <header className="top">
      <div className="top-inner">
        <button className="brand" onClick={()=>page('today')}><img src="/mark.svg" alt=""/>Marcus</button>
        <Finder main onSelect={s=>open(s.code)}/>
        <nav className="top-nav">{pageItems.map(p=>{
          const Icon=menuIcons[p]
          return <button key={p} aria-label={pages[p]} aria-current={nav.page===p?'page':undefined} className={nav.page===p?'current':''} onClick={()=>page(p)}><Icon size={16}/><span>{pages[p]}</span><span className="nav-compact">{shortNav[p]}</span>
            {p==='journal'&&notifications>0&&<em>{notifications}</em>}</button>
        })}</nav>
        <div className="top-actions">
          <span className="save-state">{saved.state==='saving'?'保存中':saved.state==='error'?'未保存':<><Check size={14}/>本机</>}</span>
          <button className="icon mobile-only" aria-label="我的自选" onClick={()=>toggleWatch(!watch)}><Star size={18}/></button>
          <button className="icon" title="数据与设置" aria-label="数据与设置" onClick={()=>configure(true)}><Settings2 size={19}/></button>
        </div>
      </div>
    </header>
    <IndexStrip/>
    <div className="shell">
      {offline&&<div className="caution"><WifiOff size={14}/>离线模式 · 仅读取本机资料和上次保存的行情。<button className="link" onClick={()=>configure(true)}>连接设置</button></div>}
      {saved.state==='error'&&<div className="caution" role="alert">{saved.error}
        <button className="btn" onClick={()=>backup(desk)}>备份当前修改</button>
        <button className="btn" onClick={saved.flush}>重试保存</button></div>}
      {quoteResource.error||quoteResource.meta?.stale||quoteResource.meta?.warning?<Load r={quoteResource}/>:null}
      {(mainDir.error||international.error)&&<div className="caution"><WifiOff size={14}/>部分证券目录不可用。仍可按完整代码查询。
        <button className="link" onClick={()=>{mainDir.refresh();international.refresh()}}>重试</button></div>}
      {watch&&<button className="shade" aria-label="收起自选" onClick={()=>toggleWatch(false)}/>}
      <div className={showWatch?'grid-layout':'grid-layout full'}>
        {(showWatch||watch)&&<div className={'watch-host '+(watch?'revealed':'')}><Watch close={()=>toggleWatch(false)}/></div>}
        <main>
          {onStock&&<button className="collapse" aria-label={collapsed?'展开自选':'收起自选'} onClick={()=>collapse(!collapsed)} title={collapsed?'展开自选':'收起自选'}>{collapsed?<PanelLeftOpen size={15}/>:<PanelLeftClose size={15}/>}</button>}
          <Suspense fallback={<section className="panel loading">载入中…</section>}>
            {nav.page==='today'?<Today screen={s=>{apply(s);page('screen')}}/>:onStock?<Stock key={nav.code}/>:nav.page==='screen'?<Screener criteria={screen} apply={apply}/>:nav.page==='compare'?<Compare/>:nav.page==='portfolio'?<Portfolio/>:nav.page==='macro'?<Macro/>:<Journal/>}
          </Suspense>
        </main>
      </div>
      <footer><span>公开行情可能延迟，日期按当地交易所显示。财务以原始披露为准。</span><button className="link" onClick={()=>configure(true)}>数据来源与 Excel 连接</button></footer>
    </div>
    {settings&&<Settings offline={offline} close={()=>configure(false)} safe={saved.state==='ready'}/>}
    {draft&&<NoteEditor draft={draft} close={()=>edit(null)}/>}
    {alert&&<div className="toast" role="status">{alert}</div>}
  </WorkspaceContext.Provider>
}
createRoot(document.getElementById('root')!).render(<App/>)
