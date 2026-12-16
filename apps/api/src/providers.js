import { config } from './config.js'
import { problem } from './core.js'
async function providerRequest(url,{body,method='GET',headers={}}={}) {
  const response = await fetch(url,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...headers},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12_000)})
  return {status:response.status,data:response.status===204?null:await response.json()}
}
async function pay(path,options={}) {
  const result = await providerRequest('https://api.paystack.co/'+path,{...options,headers:{Authorization:'Bearer '+config.paystack}})
  if (result.status>=300 || !result.data?.status) throw Object.assign(problem(502,'payment_provider','The test payment provider could not complete the request.'),{providerStatus:result.status})
  return result.data.data
}
export const paystack = {
  async initialize(payment,email) {
    if (!config.paystack) return {reference:payment.reference}
    return pay('transaction/initialize',{method:'POST',body:{email,amount:payment.amountKobo,currency:'NGN',reference:payment.reference,callback_url:config.origin+'/booking?payment='+encodeURIComponent(payment.reference)}})
  },
  verify(reference) { return pay('transaction/verify/'+encodeURIComponent(reference)) },
  refund(payment,reference) {
    return pay('refund',{method:'POST',body:{transaction:payment.reference,amount:payment.amountKobo,currency:payment.currency,reference}})
  },
  findRefunds(filter) { return pay('refund?'+new URLSearchParams(filter)) },
  checkRefund(id) { return pay('refund/'+encodeURIComponent(id)) }
}
export const resendTestRecipients = Object.freeze(['delivered@resend.dev','bounced@resend.dev','complained@resend.dev'])

export async function resend({to,subject,html,text,idempotencyKey}) {
  const recipient=to.trim().toLowerCase()
  if (!resendTestRecipients.includes(recipient)) return {status:'suppressed'}
  const result = await providerRequest('https://api.resend.com/emails',{
    method:'POST',
    headers:{Authorization:'Bearer '+config.resend,'Idempotency-Key':idempotencyKey},
    body:{from:config.sender,to:[recipient],subject,html,text}
  })
  if (result.status>=300 || typeof result.data?.id!=='string') {
    throw Object.assign(new Error('Resend did not accept the email request'),{providerStatus:result.status})
  }
  return {status:'accepted',providerId:result.data.id}
}

export const googleScopes = ['https://www.googleapis.com/auth/calendar.events.owned','https://www.googleapis.com/auth/calendar.calendarlist.readonly']
export async function googleToken(body) {
  const response = await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id:config.googleId,client_secret:config.googleSecret,...body}),signal:AbortSignal.timeout(12_000)})
  const data=await response.json()
  if (!response.ok) {
    const error=problem(502,'calendar_provider','Google could not authorise this calendar connection.')
    error.reconnect=data.error==='invalid_grant' && body.grant_type==='refresh_token'
    throw error
  }
  return data
}
export function googleRequest(token,path,options={}) {
  return providerRequest('https://www.googleapis.com/calendar/v3/'+path,{...options,headers:{Authorization:'Bearer '+token}})
}
