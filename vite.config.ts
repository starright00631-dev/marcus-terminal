import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins:[react()],
  server:{host:'127.0.0.1',port:5173,strictPort:true,proxy:{'/api':{
    target:'http://127.0.0.1:8765',changeOrigin:true,
    configure(proxy){proxy.on('proxyReq',(req,incoming)=>{
      if(incoming.headers.origin==='http://127.0.0.1:5173') req.setHeader('Origin','http://127.0.0.1:8765')
    })}
  }}},
  build:{license:true,chunkSizeWarningLimit:800,rolldownOptions:{output:{codeSplitting:{groups:[
    {name:'charts',test:/[\\/]node_modules[\\/](echarts|zrender|tslib)[\\/]/},
    {name:'react',test:/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/}
  ]}}}}
})
