import {test,expect} from '@playwright/test'
import {coverage,financialFindings,forecastFindings,globalFindings,prioritize,tasks} from '../ui/signalRules'
import {initial} from '../ui/model'
import type {Financials} from '../ui/Finance'
import type {Overview} from '../ui/GlobalFinance'
import type {Reports} from '../ui/Research'

const today='2026-12-31',unit=100000000
function issuer(code='000333',org='通用'){
  const then={revenue:1000*unit,profit:100*unit,adjusted:100*unit,cfo:90*unit,inventory:150*unit,
    nim:1.85,npl:.88,coverage:300,cet1:11}
  const now={revenue:1100*unit,profit:130*unit,adjusted:80*unit,cfo:45*unit,inventory:250*unit,
    nim:1.8,npl:.9,coverage:280,cet1:11.5}
  return {code,org,source:'模拟财报',url:'https://example.org/issuer',issues:[],rows:[
    {period:'2026-09-30',filed:'2026-10-29',quarter:now,ytd:now,flags:[],
      bridge:{quarter:{delta:30*unit,recurring:-20*unit,other:50*unit}}},
    {period:'2025-09-30',filed:'2025-10-29',quarter:then,ytd:then,flags:[]},
  ]} as unknown as Financials
}
function sample(){
  const rows=[1,2,3,4].flatMap(i=>[true,false].map(current=>({
    id:(current?'new':'old')+i,org:String(i),broker:'模拟机构'+i,date:current?'2026-11-14':'2026-08-01',
    eps:{2026:current?i:i+1},url:'https://example.org/'+i+'/'+Number(current),title:'模拟研报'+i,rating:'未评级',
  })))
  const estimates=[1,2,3,4].map(i=>({id:'new'+i,prevId:'old'+i,eps:i,prev:i+1,prevConflict:false,delta:-1,revision:-100/(i+1)}))
  return {asOf:today,source:'模拟研报',note:'',url:'https://example.org/reports',rows,baseYear:2026,fromDate:'2025-01-01',total:8,years:[
    {year:2026,released:null,actual:null,updated:null,windows:{90:{count:4,start:'2026-10-03',end:today,rows:estimates,
        conflicts:[],median:2.5,low:1,high:4,up:0,down:4,gap:null}}},
  ]} as Reports
}

test('按证券去重，控制每批数据源数量，指数不请求公司财报',()=>{
  const universe=coverage(['600519','sh000300','hkHSI','us.INX','000333','hk00700','usAAPL'],['000333','usAAPL'])
  expect(universe).toEqual(['000333','600519','usAAPL','hk00700'])
  const jobs=tasks(Array.from({length:20},(_,i)=>String(600100+i)))
  expect(jobs.filter(x=>x.kind==='financials')).toHaveLength(8)
  expect(jobs.filter(x=>x.kind==='reports')).toHaveLength(3)
})

test('单季归母与扣非反向仅在金额勾稽且财期可比时展示',()=>{
  const d=issuer()
  const run=()=>financialFindings(d,today).find(x=>x.kind==='split')
  expect(run()?.title).toContain('扣非后下降 20.00%')
  expect(run()?.figure).toBe('+50.00亿元')
  expect(run()?.detail).toContain('合计归母增加 30.00亿元')
  d.rows[0].bridge.quarter!.other=51*unit
  expect(run()).toBeUndefined()
  d.rows[0].bridge.quarter!.other=50*unit
  d.rows[1].quarter.adjusted=null
  expect(run()).toBeUndefined()
  d.rows[1].period='2025-06-30'
  expect(financialFindings(d,today)).toEqual([])
  expect(financialFindings(issuer(),'2026-10-01')).toEqual([])
})

test('小基数、金融企业和境外不可比财年不误报工业异动',()=>{
  const industrial=issuer()
  const series=financialFindings(industrial,today)
  expect(series.map(s=>s.kind)).toEqual(expect.arrayContaining(['balance','cash']))
  industrial.rows[1].ytd.inventory=1
  expect(financialFindings(industrial,today).some(x=>x.kind==='balance')).toBeFalsy()
  const financial=financialFindings(issuer('600036','银行'),today)
  expect(financial[0].title).toBe('净息差同比下降 5 个基点')
  expect(financial.some(x=>['split','cash','balance'].includes(x.kind))).toBeFalsy()
  for(const name of ['证券','保险']){
    expect(financialFindings(issuer('000001',name),today).some(x=>x.kind==='cash')).toBeFalsy()
  }
  const foreign={code:'usTEST',source:'模拟海外',profile:{url:''},warnings:[],rows:[
    {period:'2026/FY',start:'2025-09-01',end:'2026-08-31',currency:'USD',values:{revenue:400,profit:40}},
    {period:'2025/FY',start:'2024-09-01',end:'2025-08-31',currency:'USD',values:{revenue:250,profit:20}},
  ]} as unknown as Overview
  expect(globalFindings(foreign,today)[0].period).toContain('USD')
  foreign.rows[1].currency='HKD'
  expect(globalFindings(foreign,today)).toEqual([])
  foreign.rows[1].currency='USD'
  foreign.rows[1].start='2025-07-01'
  expect(globalFindings(foreign,today)).toEqual([])
})

test('预测修订只统计同一机构、同一年度、日期在前且无冲突的样本',()=>{
  const d=sample()
  const run=()=>forecastFindings('600519',d,today)
  expect(run()[0].figure).toBe('4 / 4 家')
  expect(run()[0].detail).toContain('中位数 2.500 元')
  d.years[0].windows['90'].rows[0].prevConflict=true
  expect(run()[0].figure).toBe('3 / 3 家')
  d.rows[3].org='其他机构'
  expect(run()).toEqual([])
  d.rows[3].org='2'
  d.rows[3].date='2026-11-14'
  expect(run()).toEqual([])
  d.rows[3].date='2026-08-01'
  d.years[0].released=today
  expect(run()).toEqual([])
})

test('排序优先新数据，兼顾不同证券和不同类型',()=>{
  const saved={held:false,stale:false,fetched:today}
  const first=financialFindings(issuer(),today).map(f=>({...f,...saved}))
  const second=financialFindings(issuer('002594'),today).map(f=>({...f,...saved,held:true}))
  const third=financialFindings(issuer('600036','银行'),today).map(f=>({...f,...saved}))
  const list=prioritize([...first,...second,...third])
  expect(list).toHaveLength(5)
  expect(list[0].code).toBe('002594')
  expect(list[0].kind).toBe('split')
  expect(new Set(list.slice(0,3).map(f=>f.code)).size).toBe(3)
  expect(prioritize([...first.map(s=>({...s,stale:true})),...third])[0].code).toBe('600036')
})

test('工作台自动核对财报和机构预测，限制并发，保留口径与来源',async({page})=>{
  await page.clock.setFixedTime(new Date(today+'T04:00:00Z'))
  const codes=['000333','600519','600036','sh000300','300750','002594','000858','000001','000568','000666']
  await page.route('**/api/workspace',route=>route.fulfill({json:{version:1,data:{...initial,
    groups:[{...initial.groups[0],codes}],positions:{'000333':{shares:10,cost:15,currency:'CNY'}}}}}))
  let active=0,peak=0
  const calls:string[]=[]
  await page.route(/\/api\/(financials|reports)\?/,async route=>{
    const endpoint=new URL(route.request().url()),code=endpoint.searchParams.get('code')!
    const report=endpoint.pathname==='/api/reports'
    active++;peak=Math.max(active,peak)
    calls.push(endpoint.pathname+'-'+code)
    await new Promise(resolve=>setTimeout(resolve,32))
    active--
    const payload=report?(code==='600519'?sample():{years:[],rows:[],asOf:today}):issuer(code,code==='600036'?'银行':'通用')
    if(!report&&code==='000858')await route.fulfill({status:503,json:{error:'离线示例'}})
    else await route.fulfill({json:{data:payload,stale:code==='300750',cached:true,fetched:today+'T11:00:00+08:00'}})
  })
  await page.goto('/#today')
  const panel=page.getByRole('region',{name:'公司研究发现'})
  await expect(panel.getByRole('button',{name:'刷新公司研究'})).toBeEnabled()
  await expect(panel.getByRole('article')).toHaveCount(5)
  await expect(panel.getByText('1 项不可用')).toBeVisible()
  await expect(panel.getByText('1 项过期')).toBeVisible()
  expect(peak).toBeLessThanOrEqual(2)
  expect(calls).toHaveLength(11)
  expect(calls.some(v=>v.includes('sh000300')||v.includes('000666'))).toBeFalsy()
  const first=panel.getByRole('article').first()
  await expect(first).toContainText('美的集团')
  await expect(first).toContainText('持仓')
  await first.getByText('核对依据').click()
  await expect(first).toContainText('上年同季')
  await first.getByRole('button',{name:/摘录/}).click()
  await expect(page.getByLabel('笔记内容')).toHaveValue(/000333\.SZ[\s\S]+2026-10-29[\s\S]+50\.00亿[\s\S]+example.org/)
  await page.getByRole('button',{name:'取消',exact:true}).click()
  await panel.getByRole('link',{name:'查看研报'}).first().click()
  await expect(page.getByLabel('预测样本窗口')).toHaveValue('90')
  await page.goBack()
  await expect(panel.getByRole('button',{name:'刷新公司研究'})).toBeEnabled()
  expect(calls).toHaveLength(11)
  await panel.getByRole('button',{name:'下一批公司'}).click()
  await expect(panel.getByRole('button',{name:'刷新公司研究'})).toBeEnabled()
  expect(calls.filter(x=>x.includes('000666'))).toHaveLength(2)
})
