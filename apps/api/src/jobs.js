import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { ActionToken, Appointment, Integration, Job, Payment, User } from './models.js'
import { paymentNotice, settle } from './booking.js'
import { config } from './config.js'
import { digest, hours, transaction, unseal } from './core.js'
import { googleRequest, googleToken, paystack, resend } from './providers.js'
import { money, timezone } from '@reset/contracts'
import { adminNotice, bookingNotice } from './notifications.js'
const when=new Intl.DateTimeFormat('en-NG',{dateStyle:'full',timeStyle:'short',timeZone:timezone})
const escape=(value)=>value.replace(/[&<>"']/g,(char)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char])
const link=(path,token)=>config.origin+path+(token?'#'+encodeURIComponent(token):'')
const subjects={confirmation:'Your Reset appointment is confirmed',reschedule:'Your Reset appointment has changed',cancellation:'Your Reset appointment was cancelled',deposit:'Your Reset deposit is confirmed','refund-confirmation':'Your Reset refund is confirmed','refund-pending':'Your Reset deposit refund was requested'}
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
function validReminder(appointment,{version,offset=24},now=Date.now()) {
  if (!config.reminderHours.includes(offset) || !appointment || appointment.version!==version || appointment.status!=='confirmed' || +appointment.start<=now) return false
  const remaining=+appointment.start-now
  const originalTime=+appointment.start-hours(offset)
  const grace=offset<=2?hours(0.5):hours(2)
  return remaining>0 && now<=originalTime+grace
}
async function reminderNotice(job) {
  const appointment=await Appointment.findById(job.payload.id)
  if (validReminder(appointment,job.payload)) {
    await bookingNotice(appointment,'reminder',job.key)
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
    if (!appointment || (job.type==='reminder' && !validReminder(appointment,{version,offset:job.payload.offset}))) return
    if (!['cancellation','refund-confirmation','refund-pending','deposit'].includes(job.type) && appointment.status==='cancelled') return
    to=appointment.contact.email
    subject=job.type==='reminder'?(job.payload.offset===2?'Your Reset appointment is in two hours':job.payload.offset && job.payload.offset!==24?'Your Reset appointment is coming up':'Your Reset appointment is tomorrow'):subjects[job.type]
    text=subject+'\n'+appointment.snapshot.name+' · '+when.format(appointment.start)+' WAT'
    if (job.type==='deposit') text+='\n'+money(appointment.snapshot.depositKobo)
    if (job.type==='refund-pending' && !await Payment.exists({reference:job.payload.reference,status:'refund_pending'})) return
    if (job.type==='refund-pending') text+='\nYour deposit refund is being processed. We will confirm when it is complete.'
    if (job.type==='refund-confirmation') text+='\nRefunded to your original payment method: '+money(appointment.snapshot.depositKobo)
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
  if (integration?.needsReconnect) throw new Error('Google Calendar must be reconnected')
  if (!integration?.credentials || !integration.calendarId) {
    await Appointment.updateOne({_id:appointment.id,version:appointment.version},{$set:{calendarStatus:'disconnected'}})
    return
  }
  const eventId='reset'+appointment.id
  const path='calendars/'+encodeURIComponent(integration.calendarId)+'/events'
  try {
    const token=await googleToken({grant_type:'refresh_token',refresh_token:unseal(integration.credentials)})
    const call=(suffix,options)=>googleRequest(token.access_token,path+suffix,options)
    if (appointment.calendarId && appointment.calendarId!==integration.calendarId) {
      const stale=await googleRequest(token.access_token,'calendars/'+encodeURIComponent(appointment.calendarId)+'/events/'+eventId,{method:'DELETE'})
      if (![204,404,410].includes(stale.status)) throw new Error('Previous calendar event could not be removed')
    }
    if (appointment.status==='cancelled') {
      const deleted=await call('/'+eventId,{method:'DELETE'})
      if (![204,404,410].includes(deleted.status)) throw new Error('Calendar deletion failed')
    } else if (['confirmed','completed','no_show'].includes(appointment.status)) {
      const body={summary:'Reset appointment',start:{dateTime:appointment.start.toISOString(),timeZone:timezone},end:{dateTime:appointment.end.toISOString(),timeZone:timezone}}
      const existing=await call('/'+eventId,{method:'PATCH',body})
      if (existing.status===404) {
        const created=await call('',{method:'POST',body:{...body,id:eventId}})
        if (created.status===409) {
          const reconciled=await call('/'+eventId,{method:'PATCH',body})
          if (reconciled.status>=300) throw new Error('Calendar event needs reconciliation')
        } else if (created.status>=300) throw new Error('Calendar creation failed')
      } else if (existing.status>=300) throw new Error('Calendar update failed')
    }
    const result=await Appointment.updateOne({_id:appointment.id,version:appointment.version},{$set:{calendarEventId:eventId,calendarId:integration.calendarId,calendarStatus:'synced'}})
    if (!result.matchedCount) throw new Error('Appointment changed during calendar sync')
  } catch (error) {
    if (error.reconnect) await Integration.updateOne({_id:integration.id,credentials:integration.credentials},{$set:{needsReconnect:true}})
    await Appointment.updateOne({_id:appointment.id,version:appointment.version},{$set:{calendarStatus:'retrying'}})
    throw error
  }
}
async function verify(job) {
  const payment=await Payment.findOne({reference:job.payload.reference,provider:'paystack',status:{$in:['pending','failed','abandoned']}})
  if (!payment) return
  const verified=await paystack.verify(payment.reference)
  const appointment=await settle(payment.reference,verified)
  if (verified.status==='success' || !appointment) return
  const end=+new Date(appointment.start)+hours(24)
  if (Date.now()<end) return {nextRun:new Date(Math.min(end,Date.now()+(appointment.status==='pending_payment'?60_000:15*60_000)))}
}
async function finishRefund(payment,refundId) {
  await transaction(async (session)=>{
    const prior=await Payment.findOneAndUpdate({_id:payment.id,status:'refund_pending'},{$set:{status:'refunded',refundId}},{session})
    if (!prior) return
    const appointment=await Appointment.findById(prior.appointment).session(session)
    if (appointment) await paymentNotice(appointment,'refund',prior.reference,session)
  })
}
async function refund(job) {
  const payment=await Payment.findOne({reference:job.payload.reference,status:'refund_pending'})
  if (!payment) return
  const verifyOnly=job.type==='verify-refund'
  if (verifyOnly && payment.provider!=='paystack') return
  if (payment.provider==='mock') return finishRefund(payment,'mock-'+payment.reference)
  const transactionId=payment.providerTransactionId || String((await paystack.verify(payment.reference)).id)
  const matchesPayment=(result)=>result.domain==='test' && result.amount===payment.amountKobo &&
    result.currency===payment.currency && String(result.transaction)===transactionId
  let refundId=payment.refundId
  if (!refundId) {
    let result
    if (job.payload.refundRequested) {
      // Older jobs may have sent a refund before Reset assigned its own reference.
      const refunds=await paystack.findRefunds({transaction:transactionId})
      const matching=refunds.filter(matchesPayment)
      if (matching.length!==1) throw new Error('Legacy Paystack refund requires reconciliation')
      result=matching[0]
    } else {
      const reference='reset-'+payment.reference.toLowerCase()
      if (!verifyOnly) {
        try { result=await paystack.refund(payment,reference) }
        catch (error) { if (error.providerStatus!==409) throw error }
      }
      if (!result) {
        const refunds=await paystack.findRefunds({reference})
        result=refunds.find((entry)=>entry.reference?.toLowerCase()===reference && matchesPayment(entry))
      }
    }
    if (!result?.id) throw new Error('Refund response needs review')
    refundId=String(result.id)
    await Payment.updateOne({_id:payment.id,status:'refund_pending'},{$set:{refundId}})
  }
  const result=await paystack.checkRefund(refundId)
  if (String(result.id)!==refundId || !matchesPayment(result)) throw new Error('Refund requires reconciliation')
  if (!verifyOnly && ['pending','processing'].includes(result.status)) return {nextRun:new Date(Date.now()+15*60_000)}
  if (result.status!=='processed') throw new Error('Refund requires reconciliation')
  await finishRefund(payment,refundId)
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
  const handlers={calendar,contact:contactMail,'reminder-notice':reminderNotice,'verify-payment':verify,refund,'verify-refund':refund,'google-revoke':revoke}
  const filter={_id:job.id,leaseId}
  try {
    const delivery=await (handlers[job.type] || mail)(job)
    if (delivery?.nextRun) {
      await Job.updateOne(filter,{$set:{state:'queued',nextRun:delivery.nextRun,attempts:0},$unset:{leaseUntil:1,leaseId:1}})
      return true
    }
    const outcome=delivery ? {emailStatus:delivery.status,...(delivery.providerId?{emailProviderId:delivery.providerId}:{})} : {}
    await Job.updateOne(filter,{$set:{state:'done',...outcome},$unset:{leaseUntil:1,leaseId:1,payload:1}})
  } catch (error) {
    const terminal=job.attempts>=8
    await transaction(async (session)=>{
      const result=await Job.updateOne(filter,{$set:{state:terminal?'failed':'queued',nextRun:new Date(Date.now()+Math.min(2**job.attempts*15000,3600_000))},$unset:{leaseUntil:1,leaseId:1}},{session})
      if (!result.matchedCount) return
      if (job.type==='calendar') {
        await Appointment.updateOne({_id:job.payload.id,calendarStatus:'retrying'},{$set:{calendarStatus:terminal?'failed':'retrying'}},{session})
        await adminNotice('calendar-failure',job.id,'Calendar synchronisation needs attention','/admin/integrations',session,job.payload.id)
      } else if (terminal) {
        await adminNotice('job-failure',job.id,'A background job needs attention','/admin/integrations',session)
      }
    })
    const networkCode=error?.cause?.code
    console.error(JSON.stringify({
      jobId:job.id,type:job.type,state:terminal?'failed':'queued',
      providerStatus:Number.isInteger(error?.providerStatus)?error.providerStatus:undefined,
      networkCode:typeof networkCode==='string' && /^[A-Z0-9_]{1,48}$/.test(networkCode)?networkCode:undefined
    }))
  }
  return true
}
