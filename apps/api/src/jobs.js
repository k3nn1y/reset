import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { ActionToken, Appointment, Integration, Job, Payment, User } from './models.js'
import { settle } from './booking.js'
import { config } from './config.js'
import { digest, unseal } from './core.js'
import { googleRequest, googleToken, paystack, resend } from './providers.js'
import { timezone } from '@reset/contracts'
const when=new Intl.DateTimeFormat('en-NG',{dateStyle:'full',timeStyle:'short',timeZone:timezone})
const escape=(value)=>value.replace(/[&<>"']/g,(char)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char])
const link=(path,token)=>config.origin+path+(token?'#'+encodeURIComponent(token):'')
const subjects={confirmation:'Your Reset appointment is confirmed',reschedule:'Your Reset appointment has changed',cancellation:'Your Reset appointment was cancelled',reminder:'Your Reset appointment is tomorrow'}
async function capture(message) {
  await mkdir(dirname(config.capture),{recursive:true})
  const prior=await readFile(config.capture,'utf8').catch((error)=>{if(error.code==='ENOENT') return ''; throw error})
  if (prior.split('\n').some((line)=>line.startsWith('{"idempotencyKey":'+JSON.stringify(message.idempotencyKey)+','))) return
  await appendFile(config.capture,JSON.stringify({idempotencyKey:message.idempotencyKey,...message})+'\n',{mode:0o600})
}
export const emailProvider={
  async send(message) {
    if (config.resend) return resend(message)
    if (config.secure) return {status:'suppressed'}
    await capture(message)
    return {status:'captured'}
  }
}
async function mail(job) {
  const {id,token,guestToken,version}=job.payload
  let to,subject,text,target
  if (token) {
    const raw=unseal(token)
    if (!await ActionToken.exists({hash:digest(raw),expiresAt:{$gt:new Date()}})) return
    const user=await User.findById(id)
    if (!user) return
    to=user.email
    subject=job.type==='reset'?'Reset your Reset account password':'Verify your Reset email'
    text=subject
    target=link(job.type==='reset'?'/reset-password':'/verify-email',raw)
  } else {
    const appointment=await Appointment.findById(id)
    if (!appointment || (job.type==='reminder' && (appointment.version!==version || appointment.status!=='confirmed' || appointment.start<=new Date()))) return
    if (job.type!=='cancellation' && appointment.status==='cancelled') return
    to=appointment.contact.email
    subject=subjects[job.type]
    text=subject+'\n'+appointment.snapshot.name+' · '+when.format(appointment.start)+' WAT'
    const guestLink=guestToken && !appointment.customer
    target=link(guestLink?'/manage/'+id:'/account',guestLink?unseal(guestToken):null)
  }
  const html='<p>'+escape(text).replaceAll('\n','<br>')+'</p><p><a href="'+escape(target)+'">Open Reset</a></p>'
  return emailProvider.send({to,subject,text:text+'\n'+target,html,idempotencyKey:job.key})
}
async function calendar(job) {
  const appointment=await Appointment.findById(job.payload.id)
  if (!appointment) return
  if (!config.googleId) {
    await Appointment.updateOne({_id:appointment.id,version:appointment.version},{$set:{calendarStatus:'mock'}})
    return
  }
  const integration=await Integration.findOne({provider:'google'})
  if (!integration?.credentials || !integration.calendarId) {
    await Appointment.updateOne({_id:appointment.id,version:appointment.version},{$set:{calendarStatus:'disconnected'}})
    return
  }
  const eventId='reset'+appointment.id
  const path='calendars/'+encodeURIComponent(integration.calendarId)+'/events'
  try {
    const token=await googleToken({grant_type:'refresh_token',refresh_token:unseal(integration.credentials)})
    const call=(suffix,options)=>googleRequest(token.access_token,path+suffix,options)
    if (appointment.status==='cancelled') {
      const deleted=await call('/'+eventId,{method:'DELETE'})
      if (![204,404,410].includes(deleted.status)) throw new Error('Calendar deletion failed')
    } else if (['confirmed','completed','no_show'].includes(appointment.status)) {
      const body={summary:'Reset appointment',start:{dateTime:appointment.start.toISOString(),timeZone:timezone},end:{dateTime:appointment.end.toISOString(),timeZone:timezone}}
      const existing=await call('/'+eventId,{method:'PATCH',body})
      if (existing.status===404) {
        const created=await call('',{method:'POST',body:{...body,id:eventId}})
        if (created.status===409) throw new Error('Calendar event needs reconciliation')
        if (created.status>=300) throw new Error('Calendar creation failed')
      } else if (existing.status>=300) throw new Error('Calendar update failed')
    }
    const result=await Appointment.updateOne({_id:appointment.id,version:appointment.version},{$set:{calendarEventId:eventId,calendarStatus:'synced'}})
    if (!result.matchedCount) throw new Error('Appointment changed during calendar sync')
  } catch (error) {
    await Appointment.updateOne({_id:appointment.id,version:appointment.version},{$set:{calendarStatus:'retrying'}})
    throw error
  }
}
async function verify(job) {
  const payment=await Payment.findOne({reference:job.payload.reference,provider:'paystack',status:'pending'})
  if (!payment) return
  const verified=await paystack.verify(payment.reference)
  if (verified.status==='success') await settle(payment.reference,verified)
  else if (!['failed','abandoned','reversed'].includes(verified.status)) throw new Error('Payment verification pending')
}
async function refund(job) {
  const payment=await Payment.findOne({reference:job.payload.reference,status:'refund_pending'})
  if (!payment) return
  if (payment.provider==='mock') {
    await Payment.updateOne({_id:payment.id},{$set:{status:'refunded',refundId:'mock-'+payment.reference}})
    return
  }
  let refundId=payment.refundId
  if (!refundId) {
    // Mark before the external call so an ambiguous timeout cannot issue a second refund.
    if (job.payload.refundRequested) throw new Error('Paystack refund requires manual reconciliation')
    const update=await Job.updateOne({_id:job.id,leaseId:job.leaseId,'payload.refundRequested':{$ne:true}},{$set:{'payload.refundRequested':true}})
    if (!update.modifiedCount) throw new Error('Refund dispatch lease changed')
    const result=await paystack.refund(payment.reference)
    if (!result.id) throw new Error('Refund response needs review')
    refundId=String(result.id)
    await Payment.updateOne({_id:payment.id},{$set:{refundId}})
  }
  const result=await paystack.checkRefund(refundId)
  if (result.status!=='processed') throw new Error('Refund requires reconciliation')
  await Payment.updateOne({_id:payment.id},{$set:{status:'refunded'}})
}
async function revoke(job) {
  const response=await fetch('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token:unseal(job.payload.credentials)}),signal:AbortSignal.timeout(12_000)})
  if (!response.ok && response.status!==400) throw new Error('Google revocation failed')
}
function contactMail(job) {
  const {email,message}=JSON.parse(unseal(job.payload.submission))
  const text='Demo contact form\nSubmitted as '+email+'\n\n'+message
  return emailProvider.send({
    to:'delivered@resend.dev',subject:'Reset demo contact message',
    text,html:'<p>'+escape(text).replaceAll('\n','<br>')+'</p>',idempotencyKey:job.key
  })
}

export async function runJob() {
  const now=new Date()
  const leaseId=randomUUID()
  const job=await Job.findOneAndUpdate({$or:[{state:'queued',nextRun:{$lte:now}},{state:'running',leaseUntil:{$lte:now}}]},{$set:{state:'running',leaseId,leaseUntil:new Date(+now+120_000)},$inc:{attempts:1}},{sort:{nextRun:1},returnDocument:'after'})
  if (!job) return false
  const handlers={calendar,contact:contactMail,'verify-payment':verify,refund,'google-revoke':revoke}
  const filter={_id:job.id,leaseId}
  try {
    const delivery=await (handlers[job.type] || mail)(job)
    const outcome=delivery ? {emailStatus:delivery.status,...(delivery.providerId?{emailProviderId:delivery.providerId}:{})} : {}
    await Job.updateOne(filter,{$set:{state:'done',...outcome},$unset:{leaseUntil:1,leaseId:1,payload:1}})
  } catch {
    const terminal=job.attempts>=8
    await Job.updateOne(filter,{$set:{state:terminal?'failed':'queued',nextRun:new Date(Date.now()+Math.min(2**job.attempts*15000,3600_000))},$unset:{leaseUntil:1,leaseId:1}})
    if (terminal && job.type==='calendar') await Appointment.updateOne({_id:job.payload.id,calendarStatus:'retrying'},{$set:{calendarStatus:'failed'}})
    console.error(JSON.stringify({jobId:job.id,type:job.type,state:terminal?'failed':'queued'}))
  }
  return true
}
