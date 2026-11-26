import js from '@eslint/js'
import globals from 'globals'
import vue from 'eslint-plugin-vue'
export default [
  {ignores:['**/dist/**','**/.reset/**','**/test-results/**','**/playwright-report/**']},
  js.configs.recommended,
  ...vue.configs['flat/essential'],
  {files:['apps/api/**/*.js','tests/**/*.js','scripts/**/*.js','*.config.js','apps/web/vite.config.js'],languageOptions:{globals:globals.node}},
  {files:['apps/web/src/**/*.{js,vue}'],languageOptions:{globals:globals.browser}},
  {rules:{'no-unused-vars':['error',{argsIgnorePattern:'^_',varsIgnorePattern:'^_'}]}}
]
