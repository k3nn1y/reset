import { defineConfig } from 'vitest/config'
export default defineConfig({test:{include:['tests/**/*.test.js'],hookTimeout:120_000,testTimeout:25_000,fileParallelism:false}})
