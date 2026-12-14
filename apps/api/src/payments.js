import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { Appointment, Lock, Payment } from './models.js'
import { appointmentView, owned, settle } from './booking.js'
import { config } from './config.js'
import { enqueue, minutes, mutate, problem } from './core.js'
import { objectId, parse } from './auth.js'
import { paystack } from './providers.js'
export const payments = Router()
payments.post('/appointments/:id/payment',async (req,res)=>{
  parse(objectId,req.params.id)
  const result = await mutate(req,async (session)=>{
    const appointment = await owned(req.params.id,req,session)
    if (appointment.status!=='pending_payment' || appointment.holdExpiresAt<=new Date()) throw problem(409,'hold_expired','Your hold has ended. Choose a new time.')
    let payment = await Payment.findOne({appointment:appointment.id}).session(session)
    if (!payment) {
      // Serialize checkout creation with hold release.
      appointment.version++
      await appointment.save({session})
      const [created] = await Payment.create([{appointment:appointment.id,reference:randomUUID(),amountKobo:appointment.snapshot.depositKobo,currency:'NGN',provider:config.paystack?'paystack':'mock',status:'pending'}],{session})
      payment=created
    }
    return {reference:payment.reference,mode:payment.provider}
  })
  if (result.mode==='mock') return res.json(result)
  const payment = await Payment.findOne({reference:result.reference})
  const appointment = await Appointment.findById(payment.appointment)
  if (payment.status!=='pending') return res.json(result)
  if (payment.checkoutUrl) return res.json({...result,checkoutUrl:payment.checkoutUrl})
  const lease=new Date(Date.now()+minutes(0.5))
  const claimed=await Payment.findOneAndUpdate({
    _id:payment.id,status:'pending',checkoutUrl:null,
    $or:[{checkoutLeaseUntil:null},{checkoutLeaseUntil:{$lte:new Date()}}]
  },{$set:{checkoutLeaseUntil:lease}})
  if (!claimed) throw problem(409,'checkout_initializing','Checkout is already being prepared. Try again shortly.')
  try {
    await enqueue('verify-payment','verify-payment:'+payment.reference,{reference:payment.reference},null,new Date(Date.now()+60_000))
    const initialized = await paystack.initialize(payment,appointment.contact.email)
    let url
    try { url=new URL(initialized.authorization_url) } catch { /* Validate before returning the checkout link. */ }
    if (initialized.reference!==payment.reference || url?.origin!=='https://checkout.paystack.com' || url.username || url.password) {
      throw problem(502,'payment_provider','The checkout response could not be verified.')
    }
    const saved=await Payment.updateOne({_id:payment.id,checkoutLeaseUntil:lease,status:'pending'},{$set:{checkoutUrl:url.href}})
    if (!saved.matchedCount) throw problem(409,'checkout_ended','This checkout has ended.')
    res.json({...result,checkoutUrl:url.href})
  } finally {
    await Payment.updateOne({_id:payment.id,checkoutLeaseUntil:lease},{$unset:{checkoutLeaseUntil:1}})
  }
})
payments.post('/appointments/:id/release',async (req,res)=>{
  parse(objectId,req.params.id)
  const result=await mutate(req,async (session)=>{
    const appointment=await owned(req.params.id,req,session)
    if (['cancelled','expired'].includes(appointment.status)) return appointmentView(appointment)
    if (appointment.status!=='pending_payment') throw problem(409,'release_unavailable','This hold can no longer be released.')
    await Payment.updateOne({appointment:appointment.id,status:'pending'},{$set:{status:'abandoned'}},{session})
    await Lock.deleteMany({appointmentId:appointment.id},{session})
    appointment.set({status:'cancelled',holdExpiresAt:null})
    appointment.version++
    await appointment.save({session})
    return appointmentView(appointment)
  })
  res.json(result)
})
payments.get('/payments/:reference/status',async (req,res)=>{
  let payment = await Payment.findOne({reference:req.params.reference})
  if (!payment) throw problem(404,'not_found','Payment not found.')
  let appointment = await owned(payment.appointment,req)
  if (payment.provider==='paystack' && config.paystack && ['pending','failed','abandoned'].includes(payment.status)) {
    const verified = await paystack.verify(payment.reference).catch(()=>null)
    if (verified) {
      appointment = await settle(payment.reference,verified)
      payment = await Payment.findById(payment.id)
    }
  }
  res.json({status:payment.status,appointment:appointmentView(appointment)})
})
payments.post('/payments/:reference/abandon',async (req,res)=>{
  const payment=await Payment.findOne({reference:req.params.reference})
  if (!payment) throw problem(404,'not_found','Payment not found.')
  await owned(payment.appointment,req)
  const appointment=await settle(payment.reference,{status:'abandoned',reference:payment.reference,amount:payment.amountKobo,currency:payment.currency,domain:'test'},{cancelledByCustomer:true})
  const latest=await Payment.findById(payment.id)
  res.json({status:latest.status,appointment})
})
payments.post('/payments/:reference/mock-complete',async (req,res)=>{
  const payment = await Payment.findOne({reference:req.params.reference,provider:'mock'})
  if (!payment || config.paystack) throw problem(404,'not_found','Mock payment not found.')
  await owned(payment.appointment,req)
  res.json(await settle(payment.reference,{reference:payment.reference,amount:payment.amountKobo,currency:'NGN',status:'success'}))
})
function matches(expected,hex) {
  return /^[a-f0-9]{128}$/i.test(hex) && timingSafeEqual(expected,Buffer.from(hex,'hex'))
}
function validSignature(req) {
  if (!config.paystack || !Buffer.isBuffer(req.rawBody)) return false
  if (!config.paystackWebhook) {
    return matches(createHmac('sha512',config.paystack).update(req.rawBody).digest(),req.get('x-paystack-signature') || '')
  }
  const parts=(req.get('paystack-signature') || '').split(',').map((part)=>part.trim())
  const timestamps=parts.filter((part)=>part.startsWith('t=')).map((part)=>part.slice(2))
  const stamp=timestamps[0]
  if (timestamps.length!==1 || !/^\d{10}$/.test(stamp) || Math.abs(Date.now()/1000-Number(stamp))>300) return false
  const expected=createHmac('sha512',config.paystackWebhook).update(stamp+'.').update(req.rawBody).digest()
  return parts.some((part)=>part.startsWith('v1=whk_') && matches(expected,part.split(':')[1] || ''))
}
payments.post('/webhooks/paystack',async (req,res)=>{
  if (!validSignature(req)) throw problem(401,'invalid_signature','Invalid webhook signature.')
  if (req.body?.event==='charge.success' && typeof req.body.data?.reference==='string') {
    const payment = await Payment.findOne({reference:req.body.data.reference,provider:'paystack'})
    if (payment) await enqueue('verify-payment','webhook:'+payment.reference,{reference:payment.reference})
  }
  res.json({accepted:true})
})
