import mongoose from 'mongoose'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from './config.js'
import { bookingNotice } from './notifications.js'
import { depositRate } from '@reset/contracts'
import { Appointment, Audit, Category, Job, Lock, Payment, Schedule, Service, Specialist } from './models.js'
import { conflict, digest, enqueue, hours, minutes, policy, problem, seal, secret, transaction } from './core.js'
const grid = minutes(15)
const offset = hours(1) // Africa/Lagos uses UTC+01:00 year-round.
const missing = () => problem(404,'not_found','Appointment or service not found.')
function dayStart(date) {
  const start = Date.parse(date+'T00:00:00+01:00')
  if (!Number.isFinite(start) || localDate(start)!==date) throw problem(400,'invalid_date','Choose a valid date.')
  return start
}
export const localDate = (value) => new Date(Number(value)+offset).toISOString().slice(0,10)
const clock = (value) => Number(value.slice(0,2))*60+Number(value.slice(3))
const slots = (start,end) => Array.from({length:(end-start)/grid},(_,i)=>new Date(+start+i*grid))
function fits(schedule,date,weekday,start,end) {
  const window = schedule?.exceptions.find((item)=>item.date===date) ?? schedule?.weekly.find((item)=>item.day===weekday)
  return window?.hours.some((item)=>clock(item.start)<=start && clock(item.end)>=end)
    && !window.breaks.some((item)=>clock(item.start)<end && clock(item.end)>start)
}
async function options(serviceId,specialistId,session) {
  const service = await Service.findOne({_id:serviceId,active:true}).session(session)
  if (!service || !await Category.exists({_id:service.category,active:true}).session(session)) throw missing()
  const specialists = await Specialist.find({active:true,services:serviceId,...(specialistId ? {_id:specialistId} : {})}).sort({_id:1}).session(session)
  const schedules = await Schedule.find({specialist:{$in:specialists.map((entry)=>entry.id)}}).session(session)
  return {service,specialists,schedules:new Map(schedules.map((entry)=>[String(entry.specialist),entry]))}
}
async function candidates({serviceId,specialistId,date},session=null,ignore=null,durationOverride=null,studio=false) {
  const day = dayStart(date)
  const now = Date.now()
  const rules = await policy(session)
  const {service,specialists,schedules} = await options(serviceId,specialistId,session)
  const duration = durationOverride ?? service.durationMinutes
  const busy = await Lock.find({specialistId:{$in:specialists.map((entry)=>entry.id)},slotStart:{$gte:day,$lt:day+hours(24)},$and:[{$or:[{expiresAt:null},{expiresAt:{$gt:new Date(now)}}]}, ...(ignore ? [{appointmentId:{$ne:ignore}}] : [])]}).session(session).lean()
  const taken = new Set(busy.map((lock)=>String(lock.specialistId)+':'+Number(lock.slotStart)))
  const weekday = new Date(day+offset).getUTCDay()
  const available = []
  for (let minute=540;minute+duration<=1200;minute+=15) {
    const start = new Date(day+minutes(minute))
    const end = new Date(+start+minutes(duration))
    if (+start<now+hours(studio?0:rules.leadHours) || +start>now+hours(rules.horizonDays*24)) continue
    for (const person of specialists) {
      if (fits(schedules.get(person.id),date,weekday,minute,minute+duration) && slots(start,end).every((slot)=>!taken.has(person.id+':'+Number(slot)))) {
        available.push({start,end,specialistId:person.id,specialistName:person.name})
      }
    }
  }
  return {service,available}
}
export async function availability(query,studio=false) {
  return (await candidates(query,null,null,null,studio)).available
}
async function reclaim(specialistId,start,end,session,now) {
  const expired = await Lock.find({specialistId,slotStart:{$gte:start,$lt:end},expiresAt:{$lte:now}}).session(session)
  const ids = [...new Set(expired.map((lock)=>String(lock.appointmentId)))]
  if (!ids.length) return
  await Appointment.updateMany({_id:{$in:ids},status:'pending_payment',holdExpiresAt:{$lte:now}},{$set:{status:'expired'},$inc:{version:1}},{session})
  await Lock.deleteMany({appointmentId:{$in:ids},expiresAt:{$lte:now}},{session})
}
async function acquire(appointment,session,expiresAt=null) {
  const {start,end,specialist,_id} = appointment
  await reclaim(specialist,start,end,session,new Date())
  const wanted = slots(start,end)
  const current = await Lock.find({specialistId:specialist,slotStart:{$in:wanted}}).session(session)
  if (current.some((lock)=>!lock.appointmentId.equals(_id))) throw conflict()
  const existing = new Set(current.map((lock)=>Number(lock.slotStart)))
  const newLocks = wanted.filter((slot)=>!existing.has(+slot))
  if (newLocks.length) await Lock.insertMany(newLocks.map((slotStart)=>({specialistId:specialist,appointmentId:_id,slotStart,expiresAt})),{session})
  if (!expiresAt) await Lock.updateMany({appointmentId:_id,specialistId:specialist,slotStart:{$in:wanted}},{$set:{expiresAt:null}},{session})
}
export function appointmentView(doc) {
  const {_id,customer,contact,specialist,service,snapshot,start,end,status,holdExpiresAt,version,balancePaidAt,calendarStatus} = doc
  const effective = status==='pending_payment' && +holdExpiresAt<=Date.now() ? 'expired' : status
  return {_id,customer,contact,specialist,service,snapshot,start,end,status:effective,holdExpiresAt,version,balancePaidAt,calendarStatus}
}
function signedGuest(appointment) {
  return createHmac('sha256',config.encryption).update('guest:'+appointment.id+':'+appointment.guestHash).digest('base64url')
}
function guestAccess(appointment,token) {
  if (!token || !appointment.guestHash || appointment.guestExpiresAt<=new Date()) return false
  const expected=Buffer.from(signedGuest(appointment))
  const received=Buffer.from(token)
  return appointment.guestHash===digest(token) || (received.length===expected.length && timingSafeEqual(expected,received))
}
export async function owned(id,req,session=null,admin=false) {
  const appointment = await Appointment.findById(id).session(session)
  if (!appointment) throw missing()
  const token = req.get('X-Guest-Token')
  const validGuest = guestAccess(appointment,token)
  if (!validGuest && !admin && (!req.user || !appointment.customer?.equals(req.user.sub))) throw missing()
  return appointment
}
export async function createBooking(input,user,session,studio=false) {
  const start = new Date(input.start)
  const {service,available} = await candidates({...input,date:localDate(start)},session,null,null,studio)
  const time = available.find((entry)=>+entry.start===+start)
  if (!time) throw conflict()
  const guestToken = !user || studio ? secret() : null
  const appointment = new Appointment({
    _id:new mongoose.Types.ObjectId(),customer:studio?null:user?.sub,contact:input.contact,
    specialist:time.specialistId,service:service.id,start,end:time.end,status:studio?'confirmed':'pending_payment',
    snapshot:{name:service.name,priceKobo:service.priceKobo,depositKobo:Math.round(service.priceKobo*depositRate/100),durationMinutes:service.durationMinutes},
    holdExpiresAt:studio?null:new Date(Date.now()+minutes(15)),
    guestHash:guestToken?digest(guestToken):null,guestExpiresAt:guestToken?new Date(+time.end+hours(24*30)):null
  })
  await acquire(appointment,session,appointment.holdExpiresAt)
  await appointment.save({session})
  if (studio) {
    await audit(user,'appointment.create',appointment,session)
    await bookingJobs(appointment,'confirmation',session)
  }
  return {...appointmentView(appointment),guestToken:studio?undefined:guestToken}
}
export async function attachGuest(req,session) {
  const appointment = await owned(req.params.id,req,session)
  const token = req.get('X-Guest-Token')
  if (!req.user?.verified || appointment.contact.email!==req.user.email || !guestAccess(appointment,token) || appointment.customer) {
    throw problem(403,'ownership_required','Use a valid guest link and a verified account with the same email.')
  }
  appointment.customer = req.user.sub
  appointment.guestHash = null
  appointment.guestExpiresAt = null
  await appointment.save({session})
  return appointmentView(appointment)
}
export function audit(user,action,appointment,session,metadata={}) {
  return Audit.create([{actor:user.sub,action,entity:appointment._id,metadata}],{session})
}
function bookingPayload(appointment) {
  return {id:appointment.id,version:appointment.version,guestToken:appointment.guestHash ? seal(signedGuest(appointment)) : null}
}

export async function scheduleReminders(appointment,session=null) {
  const payload=bookingPayload(appointment)
  const key=appointment.id+':'+appointment.version
  for (const offset of config.reminderHours) {
    const due=new Date(+appointment.start-hours(offset))
    if (due<=new Date()) continue
    const reminderKey=key+(offset===24?'':':'+offset)
    await enqueue('reminder','reminder:'+reminderKey,{...payload,offset},session,due)
    await enqueue('reminder-notice','reminder-notice:'+reminderKey,{id:appointment.id,version:appointment.version,offset},session,due)
  }
}
export async function bookingJobs(appointment,type,session) {
  const key=appointment.id+':'+appointment.version
  await bookingNotice(appointment,type,key,session)
  await enqueue(type,type+':'+key,bookingPayload(appointment),session)
  appointment.calendarStatus='pending'
  await appointment.save({session})
  await enqueue('calendar','calendar:'+key,{id:appointment.id},session)
  await Job.updateMany({type:{$in:['reminder','reminder-notice']},state:'queued','payload.id':appointment.id},{
    $set:{state:'done'},$unset:{payload:1}
  },{session})
  if (type!=='cancellation') await scheduleReminders(appointment,session)
}
export async function paymentNotice(appointment,type,reference,session) {
  await bookingNotice(appointment,type,reference,session)
  if (['deposit','refund','refund-pending'].includes(type)) {
    const mailType=type==='refund'?'refund-confirmation':type
    await enqueue(mailType,mailType+':'+reference,{...bookingPayload(appointment),reference},session)
  }
}
export async function changeBooking(req,session,kind,admin=false) {
  const appointment = await owned(req.params.id,req,session,admin)
  if (kind==='cancel' && appointment.balancePaidAt) throw problem(409,'change_unavailable','The studio balance has already been recorded. This appointment cannot be cancelled online.')
  if (appointment.status!=='confirmed' || (!admin && +appointment.start-Date.now()<hours((await policy(session)).changeHours))) {
    throw problem(409,'change_unavailable','This appointment cannot be changed online. Late changes require studio review.')
  }
  if (kind==='reschedule') {
    const start = new Date(req.body.start)
    const {available} = await candidates({serviceId:appointment.service,specialistId:req.body.specialistId,date:localDate(start)},session,appointment.id,appointment.snapshot.durationMinutes,admin)
    const next = available.find((entry)=>+entry.start===+start)
    if (!next) throw conflict()
    appointment.set({start,end:next.end,specialist:next.specialistId})
    await acquire(appointment,session)
    await Lock.deleteMany({appointmentId:appointment.id,$or:[{specialistId:{$ne:appointment.specialist}},{slotStart:{$lt:start}},{slotStart:{$gte:next.end}}]},{session})
  } else {
    appointment.status = 'cancelled'
    await Lock.deleteMany({appointmentId:appointment.id},{session})
  }
  appointment.version++
  await appointment.save({session})
  if (admin) await audit(req.user,'appointment.'+kind,appointment,session)
  await bookingJobs(appointment,kind==='cancel'?'cancellation':'reschedule',session)
  return appointmentView(appointment)
}
export async function releaseCheckout(appointment,session) {
  if (appointment.status==='cancelled') return appointmentView(appointment)
  if (!['pending_payment','expired'].includes(appointment.status)) throw problem(409,'release_unavailable','This hold can no longer be released.')
  await Payment.updateOne({appointment:appointment.id,status:'pending'},{$set:{status:'abandoned'}},{session})
  await Lock.deleteMany({appointmentId:appointment.id},{session})
  appointment.set({status:'cancelled',holdExpiresAt:null})
  appointment.version++
  await appointment.save({session})
  return appointmentView(appointment)
}
async function automaticRefundReason(appointment,session) {
  if (appointment.status==='cancelled') return 'checkout_cancelled'
  if (appointment.start<=new Date()) return 'appointment_started'
  if (!['pending_payment','expired'].includes(appointment.status)) return 'slot_unavailable'
  if (appointment.status==='pending_payment' && appointment.holdExpiresAt>new Date()) return null
  try {
    const {available}=await candidates({
      serviceId:appointment.service,specialistId:appointment.specialist,date:localDate(appointment.start)
    },session,appointment.id,appointment.snapshot.durationMinutes)
    return available.some(({start,end})=>+start===+appointment.start && +end===+appointment.end)?null:'slot_unavailable'
  } catch (error) {
    if (error.code!=='not_found') throw error
    return 'slot_unavailable'
  }
}
export async function settle(reference,verified) {
  return transaction(async (session)=>{
    const payment = await Payment.findOne({reference}).session(session)
    if (!payment) return null
    const appointment = await Appointment.findById(payment.appointment).session(session)
    if (!['pending','failed','abandoned'].includes(payment.status)) return appointmentView(appointment)
    // Paystack can report an initialized checkout as abandoned before the customer pays.
    if (payment.provider==='paystack' && verified.status==='abandoned' && appointment.status==='pending_payment' && appointment.holdExpiresAt>new Date()) return appointmentView(appointment)
    const successful=verified.status==='success'
    const failed=['failed','abandoned'].includes(verified.status)
    if (!successful && (!failed || payment.status!=='pending')) return appointmentView(appointment)
    if (verified.reference!==reference || verified.amount!==payment.amountKobo || verified.currency!==payment.currency || (payment.provider==='paystack' && verified.domain!=='test')) {
      if (!successful) return appointmentView(appointment)
      payment.status = 'review'
      appointment.status = 'payment_review'
    } else if (failed) {
      payment.status=verified.status
      if (appointment.status==='pending_payment') appointment.status='expired'
    } else {
      if (verified.id) payment.providerTransactionId=String(verified.id)
      let reason=await automaticRefundReason(appointment,session)
      if (!reason) {
        try { await acquire(appointment,session) }
        catch (error) {
          if (error.code!=='slot_unavailable') throw error
          reason='slot_unavailable'
        }
      }
      if (!reason) {
        appointment.status='confirmed'
        payment.status='paid'
      } else {
        payment.status='refund_pending'
        payment.refundReason=reason
        appointment.status = 'payment_review'
        await enqueue('refund','refund:'+reference,{reference},session)
      }
    }
    if (['payment_review','expired'].includes(appointment.status)) await Lock.deleteMany({appointmentId:appointment.id,expiresAt:{$ne:null}},{session})
    appointment.holdExpiresAt = null
    appointment.version++
    await payment.save({session})
    await appointment.save({session})
    if (appointment.status==='confirmed') await bookingJobs(appointment,'confirmation',session)
    const event={paid:'deposit',failed:'payment-failed',abandoned:'payment-abandoned',review:'payment-review',refund_pending:'refund-pending'}[payment.status]
    if (event) await paymentNotice(appointment,event,reference,session)
    return appointmentView(appointment)
  })
}


export async function rescheduleAvailability(appointment,query,studio) {
  if (appointment.status!=='confirmed') return []
  const {available}=await candidates({...query,serviceId:appointment.service},null,appointment.id,appointment.snapshot.durationMinutes,studio)
  return available
}


export function expireHolds(now=new Date()) {
  return transaction(async (session)=>{
    const expired=await Appointment.find({status:'pending_payment',holdExpiresAt:{$lte:now}}).sort({holdExpiresAt:1}).limit(100).select('_id').session(session)
    if (!expired.length) return
    const ids=expired.map((item)=>item._id)
    await Appointment.updateMany({_id:{$in:ids}},{$set:{status:'expired'},$inc:{version:1}},{session})
    await Lock.deleteMany({appointmentId:{$in:ids},expiresAt:{$lte:now}},{session})
  })
}
