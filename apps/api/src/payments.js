import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { Appointment, Payment } from './models.js'
import { appointmentView, owned, settle } from './booking.js'
import { config } from './config.js'
import { enqueue, mutate, problem } from './core.js'
import { objectId, parse } from './auth.js'
import { paystack } from './providers.js'
export const payments = Router()
payments.post('/appointments/:id/payment',async (req,res)=>{
  parse(objectId,req.params.id)
  const result = await mutate(req,async (session)=>{
    const appointment = await owned(req.params.id,req,session)
    if (appointment.status!=='pending_payment' || appointment.holdExpiresAt<=new Date()) throw problem(409,'hold_expired','Your hold has ended. Choose a new time.')
    let payment = await Payment.findOne({appointment:appointment.id}).session(session)
    if (!payment) [payment] = await Payment.create([{appointment:appointment.id,reference:randomUUID(),amountKobo:appointment.snapshot.depositKobo,currency:'NGN',provider:config.paystack?'paystack':'mock',status:'pending'}],{session})
    if (payment.provider==='paystack') await enqueue('verify-payment','verify-payment:'+payment.reference,{reference:payment.reference},session,new Date(Date.now()+60_000))
    return {reference:payment.reference,mode:payment.provider}
  })
  if (result.mode==='mock') return res.json(result)
  const payment = await Payment.findOne({reference:result.reference})
  const appointment = await Appointment.findById(payment.appointment)
  if (payment.status!=='pending') return res.json(result)
  if (!payment.checkoutUrl) {
    const initialized = await paystack.initialize(payment,appointment.contact.email)
    if (initialized.reference!==payment.reference || !initialized.authorization_url?.startsWith('https://checkout.paystack.com/')) throw problem(502,'payment_provider','The checkout response could not be verified.')
    await Payment.updateOne({_id:payment.id},{$set:{checkoutUrl:initialized.authorization_url}})
    payment.checkoutUrl = initialized.authorization_url
  }
  res.json({...result,checkoutUrl:payment.checkoutUrl})
})
payments.get('/payments/:reference/status',async (req,res)=>{
  let payment = await Payment.findOne({reference:req.params.reference})
  if (!payment) throw problem(404,'not_found','Payment not found.')
  let appointment = await owned(payment.appointment,req)
  if (payment.provider==='paystack' && payment.status==='pending') {
    const verified = await paystack.verify(payment.reference).catch(()=>null)
    if (verified) {
      appointment = await settle(payment.reference,verified)
      payment = await Payment.findById(payment.id)
    }
  }
  res.json({status:payment.status,appointment:appointmentView(appointment)})
})
payments.post('/payments/:reference/mock-complete',async (req,res)=>{
  const payment = await Payment.findOne({reference:req.params.reference,provider:'mock'})
  if (!payment || config.paystack) throw problem(404,'not_found','Mock payment not found.')
  await owned(payment.appointment,req)
  res.json(await settle(payment.reference,{reference:payment.reference,amount:payment.amountKobo,currency:'NGN',status:'success'}))
})
payments.post('/webhooks/paystack',async (req,res)=>{
  const signature = req.get('x-paystack-signature') || ''
  if (!config.paystack || !/^[a-f0-9]{128}$/i.test(signature) || !Buffer.isBuffer(req.rawBody)
    || !timingSafeEqual(createHmac('sha512',config.paystack).update(req.rawBody).digest(),Buffer.from(signature,'hex'))) {
    throw problem(401,'invalid_signature','Invalid webhook signature.')
  }
  if (req.body.event==='charge.success' && typeof req.body.data?.reference==='string') {
    const payment = await Payment.findOne({reference:req.body.data.reference,provider:'paystack'})
    if (payment) await enqueue('verify-payment','webhook:'+payment.reference,{reference:payment.reference})
  }
  res.json({accepted:true})
})
