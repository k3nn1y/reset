import { config } from './config.js'
import { problem } from './core.js'
async function providerRequest(url,{body,method='GET',headers={}}={}) {
  const response = await fetch(url,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...headers},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12_000)})
  return {status:response.status,data:response.status===204?null:await response.json()}
}
async function pay(path,options={}) {
  const result = await providerRequest('https://api.paystack.co/'+path,{...options,headers:{Authorization:'Bearer '+config.paystack}})
  if (result.status>=300 || !result.data?.status) throw problem(502,'payment_provider','The test payment provider could not complete the request.')
  return result.data.data
}
export const paystack = {
  async initialize(payment,email) {
    if (!config.paystack) return {reference:payment.reference}
    return pay('transaction/initialize',{method:'POST',body:{email,amount:payment.amountKobo,currency:'NGN',reference:payment.reference,callback_url:config.origin+'/booking?payment='+encodeURIComponent(payment.reference)}})
  },
  verify(reference) { return pay('transaction/verify/'+encodeURIComponent(reference)) },
  refund(reference) { return pay('refund',{method:'POST',body:{transaction:reference}}) },
  checkRefund(id) { return pay('refund/'+encodeURIComponent(id)) }
}
export async function resend({to,subject,html,text,idempotencyKey}) {
  const result = await providerRequest('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+config.resend,'Idempotency-Key':idempotencyKey},body:{from:config.sender,to:[to],subject,html,text}})
  if (result.status>=300 || !result.data?.id) throw new Error('Email delivery rejected')
}
export const googleScopes = ['https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/calendar.calendarlist.readonly']
export async function googleToken(body) {
  const response = await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id:config.googleId,client_secret:config.googleSecret,...body}),signal:AbortSignal.timeout(12_000)})
  if (!response.ok) throw problem(502,'calendar_provider','Google could not authorise this calendar connection.')
  return response.json()
}
export function googleRequest(token,path,options={}) {
  return providerRequest('https://www.googleapis.com/calendar/v3/'+path,{...options,headers:{Authorization:'Bearer '+token}})
}
