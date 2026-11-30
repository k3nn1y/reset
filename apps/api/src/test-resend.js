import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { config } from './config.js'
import { resend, resendTestRecipients } from './providers.js'

async function main() {
  if (!config.resend) {
    console.error('Set RESEND_API_KEY in the root .env before running the Resend smoke test.')
    process.exitCode=1
    return
  }
  for (const [index,to] of resendTestRecipients.entries()) {
    if (index) await setTimeout(1000)
    try {
      const result=await resend({
        to,
        subject:'Reset email integration test',
        text:'This synthetic message tests the Reset Resend adapter.',
        html:'<p>This synthetic message tests the Reset Resend adapter.</p>',
        idempotencyKey:'reset-resend-smoke-'+randomUUID()
      })
      console.log(JSON.stringify({to,result:result.status,id:result.providerId}))
    } catch (error) {
      const result=error.providerStatus ? 'request rejected' : 'request failed'
      console.error(JSON.stringify({to,result,httpStatus:error.providerStatus}))
      process.exitCode=1
    }
  }
}
await main()
