import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir:'./tests',
  testMatch:'**/*.e2e.js',
  use:{baseURL:'http://localhost:5173',...(process.env.PLAYWRIGHT_CHANNEL?{channel:process.env.PLAYWRIGHT_CHANNEL}:{})},
  webServer:{command:'npm run dev',url:'http://localhost:5173/api/v1/health',reuseExistingServer:!process.env.CI,timeout:45_000}
})
