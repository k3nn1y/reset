import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwind from '@tailwindcss/vite'
export default defineConfig({
  plugins:[vue(),tailwind()],
  server:{port:5173,strictPort:true,proxy:{'/api':{target:process.env.RESET_API_URL || 'http://127.0.0.1:3000'}}}
})
