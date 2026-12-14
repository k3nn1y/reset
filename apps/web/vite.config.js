import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwind from '@tailwindcss/vite'
export default defineConfig({
  plugins:[vue(),tailwind()],
  server:{
    port:5173,
    strictPort:true,
    proxy:{
      '/api':{
        target:process.env.RESET_API_URL || 'http://127.0.0.1:3000',
        configure(proxy) {
          proxy.on('error',(error,_request,response)=>{
            if (response.headersSent || response.writableEnded || typeof response.writeHead!=='function') return
            const code=error.code==='ECONNREFUSED'?'api_not_listening':'api_connection_interrupted'
            response.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'})
            response.end(JSON.stringify({error:{code,message:'Reset couldn’t reach the studio service. Please try again in a moment.'}}))
          })
        }
      }
    }
  }
})
