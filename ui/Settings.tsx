import {useState} from 'react'
import {Copy,Database,Download,FileInput,Power} from 'lucide-react'
import {backup,checkDesk,useDesk} from './workspace'
import {Dialog} from './Common'
import {isCN,isIndex,dayTime,isoDay} from './model'
import type {Desk} from './model'
import {download,json,message} from './api'
import type {Resource} from './api'

export function Settings({close,safe,offline}:{close:()=>void;safe:boolean;offline:boolean|null}){
  const {desk,patch,notify,nav,quoteResource,market,factors,group}=useDesk()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [switching,change]=useState(false)
  async function toggleNetwork(){
    if(busy||switching||!safe||offline===null)return
    try{
      change(true);setError('')
      const reply=await json<{offline:boolean}>('/api/network',{offline:!offline})
      if(reply.offline===offline)throw Error('未能切换连接状态')
      location.reload()
    }catch(e){change(false);setError(message(e))}
  }
  async function archive(){
    setBusy(true);setError('')
    try{
      const response=await fetch('/api/archive',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'export-private'})})
      if(!response.ok)throw Error((await response.json()).error||'备份失败')
      download('Marcus-私人资料-'+isoDay()+'.zip',await response.blob())
      notify('已生成私人资料备份，内含恢复说明')
    }catch(e){setError(message(e))}
    finally{setBusy(false)}
  }
  const [confirmDesk,restore]=useState<Desk|null>(null)
  const c=nav.code,cn=isCN(c)?c:'600519'
  const urls=[['自选报价','quotes?codes='+(group.codes.length?group.codes.join(','):c)],['个股日线','bars?code='+c],['分时','minutes?code='+c],
    ...(isCN(c)?[['财务报表','financials?code='+cn+'&mode=ytd'],['公司公告','filings?code='+cn],['研报','reports?code='+cn]]:!isIndex(c)&&(c.startsWith('us')||c.startsWith('hk'))?[['境外财务','global?code='+c]]:[]),
    ['A 股市场','snapshot'],['A 股财务','factors'],['分红与财报','calendar?codes='+(group.codes.filter(isCN).join(',')||cn)],['中美利率','rates'],['宏观月度','indicators'],['参考汇率','indicator?key=fx'],['美联储汇率','indicator?key=dexchus']]
  const states:[string,Resource<unknown>,string][]=[['交易报价',quoteResource,'腾讯 / 东方财富'],['A 股快照',market,'腾讯 / 东方财富'],['A 股财务',factors,'东方财富']]
  async function quit(){
    if(!safe||!confirm('关闭本机 Marcus 服务？其他已打开的 Marcus 窗口将同时失去连接。'))return
    try{await json('/api/quit',{action:'quit'});document.body.textContent='Marcus 已关闭。双击 Marcus.exe 可重新启动。'}catch(e){setError(message(e))}
  }
  return <Dialog title="数据与设置" close={close} wide>
    <div className="settings">
      <div className="between flex-wrap"><h3><Database size={16}/>数据状态</h3>
        <button className="btn" disabled={!safe||busy||switching||offline===null} onClick={toggleNetwork}>{switching?'正在切换…':offline?'恢复联网':'改用离线缓存'}</button>
      </div>
      <p>离线模式停止向行情和披露来源发起新请求。文档原文链接仍由浏览器打开。切换会刷新当前页面，影响本次运行的所有窗口，重启后回到启动时的设置。</p>
      <table className="data-table"><thead><tr><th>数据</th><th>来源</th><th>获取时间（北京）</th><th>状态</th></tr></thead>
        <tbody>{states.map(([title,r,source])=><tr key={title}><td>{title}</td><td>{source}</td><td>{r.meta?dayTime(r.meta.fetched):'—'}</td><td>{r.error||r.meta?.stale?'更新失败':r.loading?'获取中':r.meta?.cached?'已缓存':'已更新'}</td></tr>)}</tbody>
      </table>
      <p>公开数据源可能延迟或中断。行情日期以交易所当地时间为准。自选报价在前台每分钟更新，可在行情栏手动刷新。市场筛选只计最近主要交易日有成交的证券。财务数据来自供应商现有口径，历史值可能已重述。</p>
      <h3>Excel 数据连接</h3><p>Excel 中选择「数据 → 获取数据 → 自网站」，粘贴下方地址，选择匿名访问。更新数据时保持终端运行。股票代码列设为文本，避免丢失前导零。</p>
      <div className="excel-links">{urls.map(([name,path])=>{
        const url=location.origin+'/api/csv/'+path
        return <div className="line" key={name}><a href={url} download={name+'.csv'}>{name}</a>
          <input className="field grow" readOnly aria-label={name+'链接'} value={url} onFocus={e=>e.target.select()}/>
          <button className="icon" title="复制网址" onClick={()=>navigator.clipboard.writeText(url).then(()=>notify('已复制 '+name+' 链接')).catch(()=>setError('请选中链接并复制'))}><Copy size={15}/></button></div>
      })}</div>
      <h3>本地资料</h3><p>行情源会收到查询代码或关键词。工作区 JSON 保存个人设置、自选、持仓、筛选、估值和笔记。迁移 ZIP 还包含自选快照、每日参照、资料库文字和恢复说明。两种备份均未加密，不含原始 PDF 和行情缓存。</p>
      <div className="line flex-wrap">
        <button className="btn" onClick={()=>backup(desk)}><Download size={15}/>备份工作区 JSON</button>
        <button className="btn" disabled={!safe||busy||switching} onClick={archive}><Download size={15}/>{busy?'正在备份…':'迁移全部资料 ZIP'}</button>
        <label className="btn"><FileInput size={15}/>导入备份<input hidden type="file" accept=".json" onChange={async e=>{
          const file=e.target.files?.[0];if(!file)return
          try{
            if(file.size>2_000_000)throw Error('文件过大')
            const obj=JSON.parse(await file.text())
            if(!checkDesk(obj))throw Error('该文件不是有效的 Marcus 工作区')
            await json('/api/validate',obj)
            restore(obj);setError('')
          }catch(e){setError(message(e))}
        }}/></label>
      </div>
      {confirmDesk&&<div className="caution">将覆盖当前工作区，导入 {confirmDesk.groups.length} 个分组、{Object.keys(confirmDesk.positions).length} 项持仓和 {confirmDesk.notes.length} 条笔记。
        <button className="btn" onClick={()=>restore(null)}>取消</button>
        <button className="btn primary" onClick={()=>{backup(desk);patch({scenarios:{},...confirmDesk});close();notify('已备份原工作区并导入')}}>先备份当前内容并覆盖</button></div>}
      {error&&<div className="caution">{error}</div>}
      <div className="between"><small>Marcus 1.0 · 本机服务 {location.host}</small>
      <button className="btn" disabled={!safe||busy} onClick={quit}><Power size={15}/>关闭服务</button></div>
    </div>
  </Dialog>
}
