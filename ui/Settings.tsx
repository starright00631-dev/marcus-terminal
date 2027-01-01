import {useState} from 'react'
import {Copy,Database,Download,FileInput,Power} from 'lucide-react'
import {backup,checkDesk,useDesk} from './workspace'
import {Dialog} from './Common'
import {isCN,label,dayTime} from './model'
import type {Desk} from './model'
import {json,message} from './api'
import type {Resource} from './api'

export function Settings({close,safe}:{close:()=>void;safe:boolean}){
  const {desk,patch,notify,nav,quoteResource,market,factors,group}=useDesk()
  const [error,setError]=useState('')
  const [confirmDesk,restore]=useState<Desk|null>(null)
  const c=nav.code,cn=isCN(c)?c:'600519'
  const urls=[['自选报价','quotes?codes='+(group.codes.length?group.codes.join(','):c)],['个股日线','bars?code='+c],['分时','minutes?code='+c],
    ...(isCN(c)?[['财务报表','financials?code='+cn+'&mode=ytd'],['公司公告','filings?code='+cn],['研报','reports?code='+cn]]:c.startsWith('us')||c.startsWith('hk')?[['境外财务','global?code='+c]]:[]),
    ['A 股市场','snapshot'],['A 股财务','factors'],['中美利率','rates'],['宏观月度','indicators'],['参考汇率','indicator?key=fx'],['美联储汇率','indicator?key=dexchus']]
  const states:[string,Resource<unknown>,string][]=[['交易报价',quoteResource,'腾讯 / 东方财富'],['A 股快照',market,'腾讯 / 东方财富'],['A 股财务',factors,'东方财富']]
  async function quit(){
    if(!safe||!confirm('关闭本机 Marcus 服务？其他已打开的 Marcus 窗口将同时失去连接。'))return
    try{await json('/api/quit',{action:'quit'});document.body.textContent='Marcus 已关闭。双击 Marcus.exe 可重新启动。'}catch(e){setError(message(e))}
  }
  return <Dialog title="数据与设置" close={close} wide>
    <div className="settings">
      <h3><Database size={16}/>数据状态</h3>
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
      <h3>本地资料</h3><p>自选、持仓、筛选、估值假设和笔记保存在本机。行情服务会收到请求的代码和查询关键词。工作区备份包含以上个人设置和笔记，不含行情缓存、历史快照和私有文档。完整迁移方法见使用指南。</p>
      <div className="line flex-wrap">
        <button className="btn" onClick={()=>backup(desk)}><Download size={15}/>备份工作区</button>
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
      <button className="btn" disabled={!safe} onClick={quit}><Power size={15}/>关闭服务</button></div>
    </div>
  </Dialog>
}
