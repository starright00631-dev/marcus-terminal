import {useEffect,useMemo,useRef,useState} from 'react'
import {ChartCandlestick,ChartSpline,Maximize2,Minimize2} from 'lucide-react'
import * as ec from 'echarts/core'
import {BarChart,CandlestickChart,LineChart} from 'echarts/charts'
import {DataZoomComponent,GridComponent,LegendComponent,TooltipComponent,AxisPointerComponent,MarkLineComponent} from 'echarts/components'
import {CanvasRenderer} from 'echarts/renderers'
import type {Bar,Bars,Quote} from './api'
import {exportBook,useData} from './api'
import {Export,Load,Refresh} from './Common'
import {amount,barsPath,fmt,isGlobal,isIndex,label,number,pct,tone} from './model'

ec.use([BarChart,LineChart,CandlestickChart,GridComponent,DataZoomComponent,TooltipComponent,LegendComponent,AxisPointerComponent,CanvasRenderer,MarkLineComponent])
const up='#d43e4e',down='#00866a',blue='#275ddd',gray='#627188'
const maColors=['#c8840a','#426ade','#9762ce']
export const seriesColors=['#245ad6','#e28524','#118b85','#a462bc','#cd475c','#4a8a2b','#586278','#298dd5']
const layout={color:gray,fontSize:11,fontFamily:'Arial, Microsoft YaHei, sans-serif'}
export function Chart({option,title,height=360,onPoint}:{option:ec.EChartsCoreOption;title:string;height?:number;onPoint?:(i:number)=>void}){
  const element=useRef<HTMLDivElement>(null),fn=useRef(onPoint)
  fn.current=onPoint
  useEffect(()=>{
    if(!element.current)return
    const el=element.current,inst=ec.init(el,undefined,{renderer:'canvas'})
    inst.setOption(option,true)
    inst.on('updateAxisPointer',(event:unknown)=>{
      const i=(event as {axesInfo?:{value:number}[]}).axesInfo?.[0]?.value
      if(number(i))fn.current?.(i)
    })
    const observer=new ResizeObserver(()=>{if(el.offsetWidth&&el.offsetHeight)inst.resize()})
    observer.observe(el)
    return ()=>{observer.disconnect();inst.dispose()}
  },[option])
  return <div className="ec" aria-label={title} role="img" ref={element} style={{width:'100%',height}}/>
}
const axis={axisLine:{show:false},axisTick:{show:false},axisLabel:{...layout,hideOverlap:true},splitLine:{lineStyle:{type:'dashed',color:'#e5ebf2'}}}
type Minute={source:string;day:string;rows:{time:string;price:number;volume:number|null}[];warnings?:string[]}
export function Lines({dates,lines,height=292,suffix='%'}:{dates:string[];lines:{name:string;data:(number|null)[]}[];height?:number;suffix?:string}){
  const option=useMemo(()=>({
    animation:false,textStyle:layout,color:seriesColors,grid:{left:55,right:18,top:18,bottom:32},
    tooltip:{trigger:'axis',renderMode:'richText',confine:true,valueFormatter:(x:number|null)=>fmt(x)+suffix},
    xAxis:{...axis,type:'category',data:dates,boundaryGap:false,splitLine:{show:false}},
    yAxis:{...axis,scale:true,type:'value',axisLabel:{...layout,formatter:(x:number)=>x+suffix}},
    series:lines.map(l=>({name:l.name,type:'line',symbol:'none',data:l.data,connectNulls:false,lineStyle:{width:1.8}}))
  }),[dates,lines,suffix])
  return <Chart option={option} title="对比走势图" height={height}/>
}
export function movingAverage(rows:Bar[],n:number){
  let sum=0
  return rows.map((b,i)=>{
    sum+=b.close;if(i>=n)sum-=rows[i-n].close
    return i<n-1?null:Number((sum/n).toFixed(4))
  })
}
const maPeriods=[5,20,60]
const ranges=[{name:'1月',n:22},{name:'3月',n:65},{name:'6月',n:125},{name:'1年',n:250},{name:'3年',n:750},{name:'全部',n:Infinity}]
export function PriceChart({code,quote}:{code:string;quote?:Quote}){
  const [adj,adjust]=useState<'raw'|'qfq'>(isIndex(code)?'raw':'qfq')
  const [mode,change]=useState<'candle'|'line'|'minute'>('candle')
  const [range,setRange]=useState(2),[pointer,point]=useState(-1),[large,expand]=useState(false)
  const [ma,setMA]=useState([true,true,true])
  const intraday=mode==='minute'
  const history=useData<Bars>(intraday?null:barsPath(code,adj),300000)
  const minute=useData<Minute>(intraday?'/api/minutes?code='+code:null,60300)
  const bars=useMemo(()=>intraday?minute.data?.rows.map(b=>({date:b.time,close:b.price,open:b.price,low:b.price,high:b.price,volume:b.volume,amount:null}))||[]:history.data?.rows||[],[history.data,intraday,minute.data])
  const start=intraday?0:Math.max(0,bars.length-ranges[range].n)
  const averages=useMemo(()=>maPeriods.map(n=>movingAverage(bars,n)),[bars])
  const i=pointer>=0&&bars[pointer]?pointer:bars.length-1
  const bar=bars[i]
  const prev=intraday?(minute.data?.day===quote?.day?quote?.prev:null):bars[i-1]?.close
  const gain=bar&&number(prev)&&prev>0?(bar.close/prev-1)*100:null
  useEffect(()=>{point(-1)},[bars,range,mode])
  useEffect(()=>{
    if(!large)return
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape')expand(false)}
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  },[large])
  const option=useMemo(()=>{
    const dates=bars.map(r=>r.date), candle=mode==='candle'
    const volume=bars.some(b=>number(b.volume))
    const x=(k:number)=>({...axis,type:'category',data:dates,gridIndex:k,boundaryGap:candle,
      splitLine:{show:false},axisLabel:{...layout,show:k===0,hideOverlap:true,margin:10,
        formatter:(v:string)=>!intraday&&bars.length-start<=170?v.slice(-5):v},
      axisPointer:{label:{show:k===0}}})
    const zoom={xAxisIndex:volume?[0,1]:0,startValue:start,endValue:Math.max(0,bars.length-1),minValueSpan:Math.min(5,bars.length-1),filterMode:'filter'}
    const baseline=intraday&&minute.data?.day===quote?.day?quote?.prev:null
    return {
      animation:false,textStyle:layout,axisPointer:{link:[{xAxisIndex:'all'}],label:{backgroundColor:'#27416a',precision:2}},
      tooltip:{show:true,showContent:false,trigger:'axis',triggerOn:'mousemove|click',axisPointer:{type:'cross',lineStyle:{color:'#8093ae'}}},
      grid:[{left:66,right:18,top:15,bottom:volume?'33%':45},...(volume?[{left:66,right:18,top:'78%',bottom:intraday?10:28}]:[])],
      xAxis:[x(0),...(volume?[x(1)]:[])],
      yAxis:[{...axis,type:'value',scale:true,splitNumber:5,axisLabel:{...layout,formatter:(v:number)=>fmt(v)}},
        ...(volume?[{...axis,type:'value',scale:false,gridIndex:1,min:0,splitNumber:2,
          axisLabel:{...layout,formatter:(v:number)=>v===0?'':amount(v).replace('.00','')},axisPointer:{show:false}}]:[])],
      dataZoom:intraday?[]:[{...zoom,type:'inside',zoomOnMouseWheel:'ctrl',moveOnMouseMove:true,moveOnMouseWheel:false,preventDefaultMouseMove:false},
        {...zoom,type:'slider',height:14,bottom:3,left:66,right:18,showDetail:false,borderColor:'#e3e9f1',
          backgroundColor:'#f6f8fb',fillerColor:'#dce6fb88',showDataShadow:true,handleSize:13,brushSelect:false}],
      series:[
        candle?{type:'candlestick',name:'日线',data:bars.map(b=>[b.open,b.close,b.low,b.high]),
          itemStyle:{color:up,borderColor:up,color0:down,borderColor0:down},barMaxWidth:16,barMinWidth:1}:
        {type:'line',name:'价格',data:bars.map(b=>b.close),symbol:'none',lineStyle:{width:1.8,color:blue},
         areaStyle:{color:new ec.graphic.LinearGradient(0,0,0,1,[{offset:0,color:'#7ea8f680'},{offset:1,color:'#cce2ff12'}])},
         markLine:baseline?{symbol:'none',label:{show:false},data:[{yAxis:baseline}],lineStyle:{color:gray,type:'dashed'}}:undefined},
        ...(!intraday&&candle?maPeriods.flatMap((n,j)=>ma[j]?[{name:'MA'+n,type:'line',symbol:'none',data:averages[j],
          lineStyle:{color:maColors[j],width:1.3}}]:[]):[]),
        ...(volume?[{name:'成交量',type:'bar',xAxisIndex:1,yAxisIndex:1,barMaxWidth:16,
          data:bars.map((b,j)=>({value:b.volume,itemStyle:{color:((candle?b.open:bars[j-1]?.close??b.close)<=b.close?up:down)+'a6'}}))}]:[])]
    }
  },[mode,averages,ma,bars,start,intraday,quote?.day,quote?.prev,minute.data?.day])
  const source=intraday?minute.data?.source:history.data?.source
  const actual=history.data?.adjustment
  const units=isIndex(code)?'点':quote?.currency||''
  const volUnit=isIndex(code)?'成交量':'成交量（股）'
  const exportPrices=async()=>exportBook(label(code)+'-行情',[
    {name:'历史行情',rows:[[intraday?'时间':'交易日期','开盘','最高','最低','收盘','成交量', '成交额','MA5','MA20','MA60'],...bars.map((b,j)=>[intraday?minute.data!.day+' '+b.date:b.date,intraday?null:b.open,intraday?null:b.high,intraday?null:b.low,b.close,b.volume,b.amount,...averages.map(a=>intraday?null:a[j])])]},
    {name:'来源',rows:[['证券','价格单位','口径','来源','获取时间','量'],[label(code),units,intraday?'分时':actual==='raw'?'不复权':'前复权',source||'',(intraday?minute:history).meta?.fetched||'',volUnit]]}
  ])
  return <section className={'panel price-chart'+(large?' enlarged':'')}>
    <div className="chart-tools">
      <div className="switch">
        <button className={intraday?'on':''} onClick={()=>change('minute')}>分时</button>
        <button className={mode==='candle'?'on':''} onClick={()=>change('candle')}><ChartCandlestick size={15}/>日 K</button>
        <button className={mode==='line'?'on':''} onClick={()=>change('line')}><ChartSpline size={15}/>走势</button>
      </div>
      {!intraday&&<div className="ranges">{ranges.map((r,j)=><button key={j} className={range===j?'on':''} onClick={()=>setRange(j)}>{r.name}</button>)}</div>}
      <div className="line gap4">
        {!intraday&&!isIndex(code)&&<select className="subselect" aria-label="复权" value={adj} onChange={e=>adjust(e.target.value as typeof adj)}><option value="qfq">前复权</option><option value="raw">不复权</option></select>}
        {intraday?<Refresh r={minute}/>:<Refresh r={history}/>}
        <Export run={exportPrices} compact text="导出全部行情" disabled={!bars.length}/>
        <button className="icon" title={large?'缩小':'放大'} onClick={()=>expand(!large)}>{large?<Minimize2 size={15}/>:<Maximize2 size={15}/>}</button>
      </div>
    </div>
    {intraday?<Load r={minute}/>:<Load r={history}/>}
    {intraday&&minute.data?.warnings?.map(w=><div key={w} className="caution">{w}</div>)}
    {bar&&<>
      <div className="ohlc">
        <b>{intraday?minute.data?.day+' ':''}{bar.date}</b>
        {!intraday&&<><span>开 <b>{fmt(bar.open)}</b></span><span>高 <b className="up">{fmt(bar.high)}</b></span><span>低 <b className="down">{fmt(bar.low)}</b></span></>}
        <span>{intraday?'价':'收'} <b>{fmt(bar.close)}</b></span><b className={tone(gain)}>{pct(gain)}</b>
        {number(bar.volume)&&<span>量 <b>{amount(bar.volume)}</b></span>}
      </div>
      {mode==='candle'&&<div className="ma-list">{averages.map((a,j)=><button key={j} title="切换均线" aria-pressed={ma[j]} onClick={()=>setMA(ma.map((v,k)=>k===j?!v:v))} style={{color:ma[j]?maColors[j]:gray,textDecoration:ma[j]?'none':'line-through'}}><i/>MA{maPeriods[j]}　{fmt(a[i])}</button>)}</div>}
      <div onMouseLeave={()=>point(-1)}><Chart option={option} height={large?Math.max(295,window.innerHeight-210):mode==='candle'?312:338} title={label(code)+' 价格与成交量'} onPoint={point}/></div>
      <div className="info-line chart-info">
        <span>{source}　{intraday?'分时成交':actual==='qfq'?'前复权':'不复权'}{units&&' · '+units}　{bars.at(-1)?.date}</span>
        <span>{!intraday&&actual!==adj?<b className="warning">仅有不复权价格</b>:intraday?'交易所当地时间':bars.length.toLocaleString()+' 个交易日'}</span>
      </div>
    </>}
  </section>
}
