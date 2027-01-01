// Render the same vector mark used by the application into a multi-resolution Windows icon.
import {readFile, writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'

const mark=await readFile(new URL('../public/mark.svg',import.meta.url),'utf8')
const browser=await chromium.launch({executablePath:process.env.MARCUS_BROWSER})
try{
  const page=await browser.newPage()
  const pngs=[]
  const sizes=[16,24,32,48,64,128,256]
  const list=Buffer.alloc(6+16*sizes.length)
  list.writeUInt16LE(1,2)
  list.writeUInt16LE(sizes.length,4)
  let offset=list.length
  for(const [i,size] of sizes.entries()){
    await page.setViewportSize({width:size,height:size})
    await page.setContent('<style>body{margin:0}svg{display:block}</style>'+mark)
    const png=await page.screenshot({omitBackground:true,type:'png'})
    const at=6+i*16
    list[at]=list[at+1]=size%256
    list.writeUInt16LE(1,at+4)
    list.writeUInt16LE(32,at+6)
    list.writeUInt32LE(png.length,at+8)
    list.writeUInt32LE(offset,at+12)
    pngs.push(png)
    offset+=png.length
  }
  await writeFile(new URL('./Marcus.ico',import.meta.url),Buffer.concat([list,...pngs]))
}finally{await browser.close()}
