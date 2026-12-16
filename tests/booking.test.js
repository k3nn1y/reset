import mongoose from 'mongoose'
import request from 'supertest'
import { createHmac, randomUUID } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, test, vi } from 'vitest'
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { app } from '../apps/api/src/app.js'
import { config } from '../apps/api/src/config.js'
import { archiveRetiredServices, seedCatalogue, syncCatalogueUpdates } from '../apps/api/src/catalogue.js'
import { localDate, settle } from '../apps/api/src/booking.js'
import { emailProvider, runJob } from '../apps/api/src/jobs.js'
import { resendTestRecipients } from '../apps/api/src/providers.js'
import bcrypt from 'bcryptjs'
import { seal } from '../apps/api/src/core.js'
import { Appointment, connect, Integration, Job, Lock, Notice, Payment, Schedule, Service, User } from '../apps/api/src/models.js'
let mongo, service, person, date
const api=request(app)
const path='/api/v1'
const contact={name:'Demo Visitor',email:'visitor@example.test'}
const headers=(guest)=>({'Idempotency-Key':randomUUID(),...(guest?{'X-Guest-Token':guest}:{})})
async function times() {
  return (await api.get(path+'/availability').query({serviceId:service._id,specialistId:person._id,date}).expect(200)).body
}
function hold(start,extra={},override={}) {
  return api.post(path+'/appointments/hold').set({...headers(),...override}).send({start,serviceId:service._id,specialistId:person._id,contact,...extra})
}
function checkout(item) {
  return api.post(path+'/appointments/'+item._id+'/payment').set(headers(item.guestToken)).send({})
}
function complete(item,reference) {
  return api.post(path+'/payments/'+reference+'/mock-complete').set(headers(item.guestToken)).send({})
}
async function confirmed(start) {
  const item=(await hold(start).expect(201)).body
  const {reference}=(await checkout(item).expect(200)).body
  await complete(item,reference).expect(200)
  return {item,reference}
}
async function expire(item) {
  const time=new Date(Date.now()-1000)
  await Appointment.updateOne({_id:item._id},{$set:{holdExpiresAt:time}})
  await Lock.updateMany({appointmentId:item._id},{$set:{expiresAt:time}})
}
beforeAll(async()=>{
  if (!process.env.TEST_MONGO_URI) mongo=await MongoMemoryReplSet.create({replSet:{count:1,storageEngine:'wiredTiger'}})
  const base=process.env.TEST_MONGO_URI || mongo.getUri()
  const isolated=base.replace(/^(mongodb(?:\+srv)?:\/\/[^/?]+)(?:\/[^?]*)?(\?.*)?$/,(_all,host,options)=>host+'/reset_test_'+randomUUID().replaceAll('-','')+(options||''))
  await connect(isolated)
  await seedCatalogue()
  service=(await api.get(path+'/services/beard-sculpting').expect(200)).body
  person=(await api.get(path+'/specialists').expect(200)).body.find((entry)=>entry.slug==='timi-adebayo')
  for(let days=3;days<10;days++){
    date=localDate(Date.now()+days*86400_000)
    if ((await times()).length>10) break
  }
})
afterAll(async()=>{
  if (mongoose.connection.readyState===1 && mongoose.connection.name.startsWith('reset_test_')) await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
  await mongo?.stop()
})
test('the contact demo queues one message and sends it only to the Resend simulator',async()=>{
  const key=randomUUID()
  const input={email:'contact@example.test',message:'<b>Fictional enquiry</b>'}
  const submit=(body)=>api.post(path+'/contact').set('Idempotency-Key',key).send(body)
  await submit({...input,email:'visitor@example.com'}).expect(400)
  await submit(input).expect(202,{status:'queued'})
  await submit(input).expect(202,{status:'queued'})
  await submit({...input,message:'Different message'}).expect(409)
  expect(await Job.countDocuments({type:'contact'})).toBe(1)
  const queued=await Job.findOne({type:'contact'})
  expect(JSON.stringify(queued.payload)).not.toContain(input.message)
  const prior={resend:config.resend,sender:config.sender}
  Object.assign(config,{resend:'fixture-only',sender:'onboarding@resend.dev'})
  const fetch=vi.fn().mockResolvedValue({status:200,json:async()=>({id:'fixture-contact-id'})})
  vi.stubGlobal('fetch',fetch)
  try {
    expect(await runJob()).toBe(true)
    const sent=await Job.findById(queued.id)
    expect(sent).toMatchObject({state:'done',emailStatus:'accepted',emailProviderId:'fixture-contact-id'})
    expect(sent.payload).toBeUndefined()
    const [url,options]=fetch.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    const email=JSON.parse(options.body)
    expect(email.to).toEqual(['delivered@resend.dev'])
    expect(email.html).toContain('&lt;b&gt;Fictional enquiry&lt;/b&gt;')
    expect(email.text).toContain(input.email)
    expect(email).not.toHaveProperty('reply_to')
  } finally {
    Object.assign(config,prior)
    vi.unstubAllGlobals()
  }
})

test('the worker captures verification, reset and booking lifecycle mail',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'reset-mail-test-'))
  const capture=join(directory,'mail.jsonl')
  const prior={capture:config.capture,resend:config.resend,secure:config.secure}
  Object.assign(config,{capture,resend:undefined,secure:false})
  const credentials={email:'mail-demo@example.test',password:'fictional-password-123'}
  const mail=async()=> (await readFile(capture,'utf8')).trim().split('\n').map((line)=>JSON.parse(line))
  const drain=async()=>{while(await runJob()) { /* Drain due jobs in the isolated test database. */ }}
  const token=(message)=>decodeURIComponent(new URL(message.text.split('\n').at(-1)).hash.slice(1))
  try {
    await api.post(path+'/auth/register').set('Origin',config.origin).send({...credentials,name:'Mail Demo'}).expect(201)
    await drain()
    const [verification]=await mail()
    expect(verification.to).toBe(credentials.email)
    expect(verification.subject).toBe('Verify your Reset email')
    await api.post(path+'/auth/verify-email').send({token:token(verification)}).expect(200)
    await api.post(path+'/auth/forgot-password').send({email:credentials.email}).expect(200)
    await drain()
    const reset=(await mail()).at(-1)
    expect(reset.subject).toBe('Reset your Reset account password')
    await api.post(path+'/auth/reset-password').send({token:token(reset),password:'updated-fictional-password'}).expect(200)

    const {item}=await confirmed((await times())[0].start)
    await drain()
    const bookingMessages=await mail()
    const confirmation=bookingMessages.find((message)=>message.subject==='Your Reset appointment is confirmed')
    expect(bookingMessages.some((message)=>message.subject==='Your Reset deposit is confirmed')).toBe(true)
    expect(confirmation.html).toContain('/manage/')
    const target=(await times())[0]
    const endpoint=path+'/appointments/'+item._id
    await api.post(endpoint+'/reschedule').set(headers(item.guestToken)).send({start:target.start,specialistId:target.specialistId}).expect(200)
    const reminders=await Job.find({type:'reminder','payload.id':item._id}).sort({createdAt:1})
    expect(reminders).toHaveLength(2)
    expect(reminders.map((job)=>job.nextRun.getTime()).sort()).toEqual([Date.parse(target.start)-86_400_000,Date.parse(target.start)-7_200_000])
    expect(await Job.countDocuments({type:'reminder-notice','payload.id':item._id})).toBe(2)
    await Job.updateMany({_id:{$in:reminders.map((job)=>job._id)}},{$set:{nextRun:new Date(0)}})
    await drain()
    const updated=await mail()
    expect(updated.some((message)=>message.subject==='Your Reset appointment has changed')).toBe(true)
    expect(updated.filter((message)=>message.subject==='Your Reset appointment is tomorrow')).toHaveLength(1)
    expect(updated.filter((message)=>message.subject==='Your Reset appointment is in two hours')).toHaveLength(1)
    await api.post(endpoint+'/cancel').set(headers(item.guestToken)).send({}).expect(200)
    await drain()
    expect((await mail()).at(-1).subject).toBe('Your Reset appointment was cancelled')
    expect(await Job.countDocuments({emailStatus:'captured'})).toBe(8)
  } finally {
    Object.assign(config,prior)
    await unlink(capture).catch((error)=>{if(error.code!=='ENOENT')throw error})
    await rmdir(directory)
  }
})

test('Resend test mode accepts only simulator addresses and preserves acceptance status',async()=>{
  const prior={resend:config.resend,sender:config.sender}
  Object.assign(config,{resend:'fixture-only',sender:'onboarding@resend.dev'})
  const fetch=vi.fn().mockResolvedValue({status:200,json:async()=>({id:'fixture-message-id'})})
  vi.stubGlobal('fetch',fetch)
  const message={subject:'Synthetic test',text:'Test',html:'<p>Test</p>',idempotencyKey:'fixture'}
  try {
    expect(await emailProvider.send({...message,to:'person@example.test'})).toEqual({status:'suppressed'})
    expect(fetch).not.toHaveBeenCalled()
    for (const to of resendTestRecipients) {
      expect(await emailProvider.send({...message,to})).toEqual({status:'accepted',providerId:'fixture-message-id'})
    }
    expect(fetch.mock.calls.map(([,options])=>JSON.parse(options.body).to[0])).toEqual(resendTestRecipients)
    expect(fetch.mock.calls.every(([url])=>url==='https://api.resend.com/emails')).toBe(true)
    fetch.mockResolvedValueOnce({status:403,json:async()=>({message:'Provider response'})})
    await expect(emailProvider.send({...message,to:resendTestRecipients[0]})).rejects.toMatchObject({providerStatus:403})
  } finally {
    Object.assign(config,prior)
    vi.unstubAllGlobals()
  }
})

test('one of two concurrent overlapping holds wins',async()=>{
  const [first,second]=await times()
  const outcomes=await Promise.all([hold(first.start),hold(second.start)])
  expect(outcomes.map((result)=>result.status).sort()).toEqual([201,409])
  const winner=outcomes.find((result)=>result.status===201).body
  expect(winner.snapshot.depositKobo).toBe(93750)
  expect(await Lock.countDocuments({appointmentId:winner._id})).toBe(2)
  await expire(winner)
})
test('idempotency replays a hold and rejects changed data',async()=>{
  const [time]=await times()
  const key={'Idempotency-Key':randomUUID()}
  const first=(await hold(time.start,{},key).expect(201)).body
  expect((await hold(time.start,{},key).expect(201)).body._id).toBe(first._id)
  await hold(time.start,{contact:{...contact,name:'Another Visitor'}},key).expect(409)
  await expire(first)
})
test('expired hold is reclaimed, and late payment queues refund without double booking',async()=>{
  const [time]=await times()
  const original=(await hold(time.start).expect(201)).body
  const {reference}=(await checkout(original).expect(200)).body
  await expire(original)
  const {item:replacement}=await confirmed(time.start)
  expect((await complete(original,reference).expect(200)).body.status).toBe('payment_review')
  expect(await Lock.countDocuments({appointmentId:original._id})).toBe(0)
  expect(await Lock.countDocuments({appointmentId:replacement._id,expiresAt:null})).toBe(2)
  expect((await Payment.findOne({reference})).status).toBe('refund_pending')
  expect(await Job.countDocuments({key:'refund:'+reference})).toBe(1)
})
test('duplicate settlement and signed webhook deliveries deduplicate',async()=>{
  const [time]=await times()
  const item=(await hold(time.start).expect(201)).body
  const {reference}=(await checkout(item).expect(200)).body
  const repeated=await Promise.all([complete(item,reference),complete(item,reference)])
  expect(repeated.map((result)=>result.body.status)).toEqual(['confirmed','confirmed'])
  expect(await Job.countDocuments({type:'confirmation','payload.id':item._id})).toBe(1)
  const previous=config.paystack
  config.paystack='sk_test_local_fixture'
  try {
    await Payment.updateOne({reference},{$set:{provider:'paystack'}})
    const raw=JSON.stringify({event:'charge.success',data:{reference}})
    const signature=createHmac('sha512',config.paystack).update(raw).digest('hex')
    const deliver=(value)=>api.post(path+'/webhooks/paystack').set('x-paystack-signature',value).type('json').send(raw)
    await deliver('wrong').expect(401)
    await deliver(signature).expect(200)
    await deliver(signature).expect(200)
    expect(await Job.countDocuments({key:'webhook:'+reference})).toBe(1)
    const priorWebhook=config.paystackWebhook
    config.paystackWebhook='fixture-signing-secret'
    try {
      const send=(stamp)=>{
        const signature=createHmac('sha512',config.paystackWebhook).update(stamp+'.').update(raw).digest('hex')
        return api.post(path+'/webhooks/paystack').set('Paystack-Signature','t='+stamp+',v1=whk_fixture:'+signature).type('json').send(raw)
      }
      const now=Math.floor(Date.now()/1000)
      await send(now-301).expect(401)
      await deliver(signature).expect(401)
      await send(now).expect(200)
      expect(await Job.countDocuments({key:'webhook:'+reference})).toBe(1)
    } finally {config.paystackWebhook=priorWebhook}
  } finally {config.paystack=previous}
})
test('reschedule conflict preserves locks and cancellation releases them',async()=>{
  const {item:first}=await confirmed((await times())[0].start)
  const {item:second}=await confirmed((await times()).at(-1).start)
  const base=path+'/appointments/'+first._id
  await api.get(base).expect(404)
  await api.post(base+'/reschedule').set(headers(first.guestToken)).send({start:second.start,specialistId:second.specialist}).expect(409)
  expect((await Appointment.findById(first._id)).start.toISOString()).toBe(first.start)
  expect(await Lock.countDocuments({appointmentId:first._id})).toBe(2)
  const target=(await times())[0]
  await api.post(base+'/reschedule').set(headers(first.guestToken)).send({start:target.start,specialistId:target.specialistId}).expect(200)
  expect((await Appointment.findById(first._id)).start.toISOString()).toBe(target.start)
  await api.post(base+'/cancel').set(headers(first.guestToken)).send({}).expect(200)
  expect(await Lock.countDocuments({appointmentId:first._id})).toBe(0)
})
test('customer access, verified guest attachment, and refresh reuse',async()=>{
  const {item}=await confirmed((await times())[0].start)
  const credentials={email:contact.email,password:'fictional-password-123'}
  await api.post(path+'/auth/register').set('Origin',config.origin).send({...credentials,name:contact.name}).expect(201)
  const login=await api.post(path+'/auth/login').set('Origin',config.origin).send(credentials).expect(200)
  const auth={Authorization:'Bearer '+login.body.accessToken}
  const endpoint=path+'/appointments/'+item._id
  await api.get(path+'/admin/customers').set(auth).expect(403)
  await api.get(endpoint).set(auth).expect(404)
  await api.post(endpoint+'/attach').set({...auth,...headers(item.guestToken)}).send({}).expect(403)
  await User.updateOne({email:contact.email},{$set:{verified:true}})
  await api.post(endpoint+'/attach').set({...auth,...headers(item.guestToken)}).send({}).expect(200)
  await api.get(endpoint).set(auth).expect(200)
  await api.get(endpoint).set('X-Guest-Token',item.guestToken).expect(404)
  const cookie=login.headers['set-cookie'][0].split(';')[0]
  await api.post(path+'/auth/refresh').set('Cookie',cookie).set('Origin','https://invalid.example').expect(403)
  const rotated=await api.post(path+'/auth/refresh').set('Cookie',cookie).set('Origin',config.origin).expect(200)
  await api.post(path+'/auth/refresh').set('Cookie',cookie).set('Origin',config.origin).expect(401)
  await api.post(path+'/auth/refresh').set('Cookie',rotated.headers['set-cookie'][0].split(';')[0]).set('Origin',config.origin).expect(401)
})

test('restores the standalone haircut with its existing specialist availability',async()=>{
  const haircut=await Service.findOneAndUpdate({slug:'haircut'},{$set:{slug:'signature-haircut',name:'Signature haircut',active:false}})
  await syncCatalogueUpdates()
  const result=await api.get(path+'/services/haircut').expect(200)
  expect(result.body).toMatchObject({_id:haircut.id,name:'Haircut',durationMinutes:45,priceKobo:600000})
  const available=await api.get(path+'/availability').query({serviceId:haircut.id,specialistId:person._id,date}).expect(200)
  expect(available.body.length).toBeGreaterThan(0)
})
test('retired services are archived and excluded from the public catalogue',async()=>{
  const legacy=await Service.create({slug:'signature-haircut',name:'Signature haircut',active:true,category:service.category,priceKobo:600000,durationMinutes:45})
  await archiveRetiredServices()
  await archiveRetiredServices()
  expect((await Service.findById(legacy.id)).active).toBe(false)
  await api.get(path+'/services/'+legacy.slug).expect(404)
  const result=await api.get(path+'/services').expect(200)
  expect(result.body.map((entry)=>entry.slug)).not.toContain(legacy.slug)
})

async function signInFixture(role) {
  const email=randomUUID()+'@example.test'
  const password='fixture-password-long'
  const user=await User.create({name:'Notification Fixture',email,password:await bcrypt.hash(password,4),role,verified:true})
  const reply=await api.post(path+'/auth/login').set('Origin',config.origin).send({email,password}).expect(200)
  return {user,auth:{Authorization:'Bearer '+reply.body.accessToken}}
}

test('Paystack initialization and verification bind the amount and currency and release a declined hold',async()=>{
  const original=config.paystack
  config.paystack='fixture-only'
  let providerStatus='abandoned'
  const fetch=vi.fn(async (url,options)=>{
    if (url.endsWith('/initialize')) {
      const {reference,amount,currency}=JSON.parse(options.body)
      expect(amount).toBe(93750)
      expect(currency).toBe('NGN')
      return new Response(JSON.stringify({status:true,data:{reference,authorization_url:'https://checkout.paystack.com/fixture'}}))
    }
    const reference=url.split('/').at(-1)
    return new Response(JSON.stringify({status:true,data:{status:providerStatus,reference,amount:93750,currency:'NGN',domain:'test'}}))
  })
  vi.stubGlobal('fetch',fetch)
  try {
    const time=(await times())[0]
    const held=(await hold(time.start).expect(201)).body
    const first=(await checkout(held).expect(200)).body
    const duplicate=(await checkout(held).expect(200)).body
    expect(duplicate).toEqual(first)
    expect(fetch).toHaveBeenCalledTimes(1)
    const endpoint=path+'/payments/'+first.reference+'/status'
    const waiting=(await api.get(endpoint).set(headers(held.guestToken)).expect(200)).body
    expect(waiting.status).toBe('pending')
    expect(waiting.appointment.status).toBe('pending_payment')
    expect(await Lock.countDocuments({appointmentId:held._id})).toBeGreaterThan(0)
    const jobKey='verify-payment:'+first.reference
    await Job.updateOne({key:jobKey},{$set:{nextRun:new Date(0)}})
    expect(await runJob()).toBe(true)
    expect((await Job.findOne({key:jobKey})).state).toBe('queued')
    expect((await Payment.findOne({reference:first.reference})).status).toBe('pending')
    expect(await Lock.countDocuments({appointmentId:held._id})).toBeGreaterThan(0)
    providerStatus='failed'
    const failure=(await api.get(endpoint).set(headers(held.guestToken)).expect(200)).body
    expect(failure.status).toBe('failed')
    expect(failure.appointment.status).toBe('expired')
    expect(await Lock.countDocuments({appointmentId:held._id})).toBe(0)
    const replacement=(await hold(time.start).expect(201)).body
    const second=(await checkout(replacement).expect(200)).body
    const abandoned=await api.post(path+'/payments/'+second.reference+'/abandon').set(headers(replacement.guestToken)).expect(200)
    expect(abandoned.body.status).toBe('abandoned')
    const invalid=await settle(second.reference,{status:'success',reference:second.reference,amount:93751,currency:'NGN',domain:'test'})
    expect(invalid.status).toBe('payment_review')
    expect((await Payment.findOne({reference:second.reference})).status).toBe('review')
  } finally {
    config.paystack=original
    vi.unstubAllGlobals()
  }
})

test('notifications are generated from booking settlement and private read states',async()=>{
  const customer=await signInFixture('customer')
  const other=await signInFixture('customer')
  const admin=await signInFixture('admin')
  const [time]=await times()
  const input={serviceId:service._id,specialistId:person._id,start:time.start,contact:{name:customer.user.name,email:customer.user.email}}
  const held=(await api.post(path+'/appointments/hold').set({...headers(),...customer.auth}).send(input).expect(201)).body
  const ref=(await api.post(path+'/appointments/'+held._id+'/payment').set({...headers(),...customer.auth}).send({}).expect(200)).body.reference
  for(let index=0;index<2;index++) await api.post(path+'/payments/'+ref+'/mock-complete').set(customer.auth).send({}).expect(200)
  const base=path+'/notifications'
  await api.get(base).expect(401)
  const mine=(await api.get(base).set(customer.auth).expect(200)).body
  expect(mine.unreadCount).toBe(2)
  expect(mine.items.map((item)=>item.type).sort()).toEqual(['confirmation','deposit'])
  expect((await api.get(base+'?limit=1&page=2').set(customer.auth).expect(200)).body.items).toHaveLength(1)
  expect((await api.get(base).set(other.auth).expect(200)).body.items).toEqual([])
  expect((await api.get(base).set(admin.auth).expect(200)).body.items.map((item)=>item.type).sort()).toEqual(['confirmation','deposit'])
  await api.post(base+'/'+mine.items[0]._id+'/read').set(other.auth).expect(404)
  await api.post(base+'/'+mine.items[0]._id+'/read').set(customer.auth).expect(200)
  expect((await api.get(base+'?unread=true').set(customer.auth).expect(200)).body.total).toBe(1)
  await api.post(base+'/read-all').set(customer.auth).expect(200)
  expect((await api.get(base).set(customer.auth).expect(200)).body.unreadCount).toBe(0)
  expect((await api.get(base).set(admin.auth).expect(200)).body.unreadCount).toBe(2)
  expect(await Notice.countDocuments({appointment:held._id})).toBe(4)
  const noticeJob=await Job.findOne({type:'reminder-notice','payload.id':held._id})
  await Job.updateOne({_id:noticeJob.id},{$set:{nextRun:new Date(0)}})
  expect(await runJob()).toBe(true)
  expect((await api.get(base+'?unread=true').set(customer.auth).expect(200)).body.items[0].type).toBe('reminder')
  await api.post(path+'/appointments/'+held._id+'/cancel').set({...headers(),...customer.auth}).send({}).expect(200)
  expect(await Job.countDocuments({type:{$in:['reminder','reminder-notice']},state:'queued','payload.id':held._id})).toBe(0)
})

test('calendar jobs recover expired leases, reconcile duplicates, update and delete independently of booking',async()=>{
  const prior=config.googleId
  config.googleId='fixture-client'
  const calendarId='reset-test-calendar'
  await Integration.create({provider:'google',credentials:seal('fixture-refresh'),calendarId,connectedAt:new Date()})
  let phase='create'
  const calls=[]
  const fetch=vi.fn(async (url,options)=>{
    if (url.includes('oauth2.googleapis.com/token')) {
      if (phase==='revoked') return new Response(JSON.stringify({error:'invalid_grant'}),{status:400})
      return new Response(JSON.stringify({access_token:'fixture-token'}))
    }
    calls.push({url,method:options.method,body:options.body?JSON.parse(options.body):null})
    if (phase==='create' && options.method==='PATCH' && calls.length===1) return new Response('{}',{status:404})
    if (phase==='create' && options.method==='POST') return new Response('{}',{status:409})
    if (options.method==='DELETE') return new Response(null,{status:204})
    return new Response('{}')
  })
  vi.stubGlobal('fetch',fetch)
  try {
    const {item}=await confirmed((await times())[0].start)
    const job=await Job.findOne({type:'calendar','payload.id':item._id})
    await Job.updateOne({_id:job.id},{$set:{state:'running',leaseUntil:new Date(0),nextRun:new Date(0)}})
    expect(await runJob()).toBe(true)
    expect(calls.map((call)=>call.method)).toEqual(['PATCH','POST','PATCH'])
    const eventId=calls[1].body.id
    expect((await Appointment.findById(item._id)).calendarEventId).toBe(eventId)
    const endpoint=path+'/appointments/'+item._id
    const next=(await times())[0]
    phase='update'
    await api.post(endpoint+'/reschedule').set(headers(item.guestToken)).send({start:next.start,specialistId:person._id}).expect(200)
    const updated=await Job.findOne({type:'calendar',state:'queued','payload.id':item._id})
    await Job.updateOne({_id:updated.id},{$set:{nextRun:new Date(0)}})
    await runJob()
    expect(calls.at(-1).method).toBe('PATCH')
    expect(calls.at(-1).body.start.dateTime).toBe(next.start)
    phase='revoked'
    const retry=await Job.create({type:'calendar',key:'fixture-revoke:'+item._id,payload:{id:item._id},nextRun:new Date(0)})
    await runJob()
    expect((await Job.findById(retry.id)).state).toBe('queued')
    expect((await Integration.findOne({provider:'google'})).needsReconnect).toBe(true)
    expect((await Appointment.findById(item._id)).status).toBe('confirmed')
    expect(await Notice.exists({type:'calendar-failure',appointment:item._id})).toBeTruthy()
    await Integration.updateOne({provider:'google'},{$set:{needsReconnect:false}})
    phase='delete'
    await api.post(endpoint+'/cancel').set(headers(item.guestToken)).send({}).expect(200)
    const cancelled=await Job.findOne({type:'calendar',state:'queued','payload.id':item._id,key:{$ne:retry.key}})
    await Job.updateOne({_id:cancelled.id},{$set:{nextRun:new Date(0)}})
    await runJob()
    expect(calls.at(-1).method).toBe('DELETE')
    expect(calls.at(-1).url.endsWith('/'+eventId)).toBe(true)
  } finally {
    config.googleId=prior
    vi.unstubAllGlobals()
  }
})

test('a test refund dispatch is idempotent, verifies provider records, and sends a simulator confirmation',async()=>{
  const admin=await signInFixture('admin')
  const {item,reference}=await confirmed((await times())[0].start)
  await api.post(path+'/appointments/'+item._id+'/cancel').set(headers(item.guestToken)).send({}).expect(200)
  await Payment.updateOne({reference},{$set:{provider:'paystack',providerTransactionId:'77'}})
  await Appointment.updateOne({_id:item._id},{$set:{'contact.email':'delivered@resend.dev'}})
  const prior={adminWrites:config.adminWrites,paystack:config.paystack,resend:config.resend}
  Object.assign(config,{adminWrites:true,paystack:'fixture-only',resend:'fixture-only'})
  let refundStatus='pending'
  const fetch=vi.fn(async (url,options)=>{
    if (url==='https://api.resend.com/emails') {
      const message=JSON.parse(options.body)
      expect(message.to).toEqual(['delivered@resend.dev'])
      expect(message.subject).toBe('Your Reset refund is confirmed')
      expect(message.text).toContain('Refunded to your original payment method')
      return new Response(JSON.stringify({id:'fixture-email'}))
    }
    if (options.method==='POST') {
      expect(JSON.parse(options.body).transaction).toBe(reference)
      return new Response(JSON.stringify({status:true,data:{id:42}}))
    }
    expect(url.endsWith('/refund/42')).toBe(true)
    return new Response(JSON.stringify({status:true,data:{id:42,transaction:77,domain:'test',amount:93750,currency:'NGN',status:refundStatus}}))
  })
  vi.stubGlobal('fetch',fetch)
  try {
    const endpoint=path+'/admin/appointments/'+item._id+'/refund'
    for(let index=0;index<2;index++) await api.post(endpoint).set({...headers(),...admin.auth}).send({}).expect(202)
    const job=await Job.findOne({type:'refund','payload.reference':reference})
    const ready=()=>Job.updateOne({_id:job.id},{$set:{nextRun:new Date(0)}})
    await ready()
    await runJob()
    expect((await Payment.findOne({reference})).status).toBe('refund_pending')
    refundStatus='processed'
    await ready()
    await runJob()
    expect((await Payment.findOne({reference})).status).toBe('refunded')
    expect(fetch.mock.calls.filter(([,options])=>options.method==='POST')).toHaveLength(1)
    expect(await Job.exists({type:'refund',state:'done',_id:job.id})).toBeTruthy()
    const mailKey='refund-confirmation:'+reference
    expect(await Job.exists({type:'refund-confirmation',key:mailKey,state:'queued'})).toBeTruthy()
    await Job.updateOne({key:mailKey},{$set:{nextRun:new Date(0)}})
    await runJob()
    expect(await Job.exists({key:mailKey,state:'done',emailStatus:'accepted',emailProviderId:'fixture-email'})).toBeTruthy()
    expect(await Notice.exists({type:'refund',appointment:item._id,recipient:admin.user.id})).toBeTruthy()
  } finally {
    Object.assign(config,prior)
    vi.unstubAllGlobals()
  }
})

test('administrator OAuth state is single-use and selection is limited to owned calendars',async()=>{
  const admin=await signInFixture('admin')
  const prior={adminWrites:config.adminWrites,googleId:config.googleId,googleSecret:config.googleSecret,googleCallback:config.googleCallback}
  Object.assign(config,{adminWrites:true,googleId:'fixture-client',googleSecret:'fixture-secret',googleCallback:'http://localhost:5173/admin/integrations'})
  const fetch=vi.fn(async (url,options)=>{
    if (url.includes('oauth2.googleapis.com/token')) {
      const callback=options.body.get('grant_type')==='authorization_code'
      return new Response(JSON.stringify(callback?{refresh_token:'fixture-oauth-refresh'}:{access_token:'fixture-calendar-token'}))
    }
    if (url.includes('oauth2.googleapis.com/revoke')) return new Response(null,{status:200})
    expect(url).toContain('minAccessRole=owner')
    return new Response(JSON.stringify({items:[{id:'dedicated-test',summary:'Reset Test',accessRole:'owner'},{id:'shared',summary:'Shared',accessRole:'writer'}]}))
  })
  vi.stubGlobal('fetch',fetch)
  const base=path+'/admin/integrations/google'
  const write=()=>({...headers(),...admin.auth})
  try {
    const connection=(await api.post(base+'/connect').set(write()).send({}).expect(200)).body
    const requestUrl=new URL(connection.url)
    expect(requestUrl.searchParams.get('scope').split(' ')).toEqual([
      'https://www.googleapis.com/auth/calendar.events.owned',
      'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
    ])
    const callback={code:'fixture-code',state:requestUrl.searchParams.get('state')}
    await api.post(base+'/callback').set(admin.auth).send(callback).expect(200)
    await api.post(base+'/callback').set(admin.auth).send(callback).expect(400)
    await api.get(base+'/calendars').set(admin.auth).expect(200,[{id:'dedicated-test',summary:'Reset Test'}])
    await api.put(base+'/calendar').set(write()).send({calendarId:'shared'}).expect(400)
    await api.put(base+'/calendar').set(write()).send({calendarId:'dedicated-test'}).expect(200)
    await api.get(base+'/status').set(admin.auth).expect(200,{mode:'google',connected:true,needsReconnect:false,calendarId:'dedicated-test'})
    await api.post(base+'/disconnect').set(write()).send({}).expect(200,{connected:false})
    const revoke=await Job.findOne({type:'google-revoke'})
    await Job.updateOne({_id:revoke.id},{$set:{nextRun:new Date(0)}})
    expect(await runJob()).toBe(true)
    expect((await Job.findById(revoke.id)).state).toBe('done')
  } finally {
    Object.assign(config,prior)
    vi.unstubAllGlobals()
  }
})

test('terminal job failures notify administrators once after the lease is recovered',async()=>{
  const admin=await signInFixture('admin')
  const job=await Job.create({type:'contact',key:randomUUID(),payload:{submission:'invalid-ciphertext'},state:'running',attempts:7,leaseUntil:new Date(0),nextRun:new Date(0)})
  expect(await runJob()).toBe(true)
  const failed=await Job.findById(job.id)
  expect(failed.state).toBe('failed')
  expect(failed.leaseUntil).toBeUndefined()
  expect(await Notice.countDocuments({type:'job-failure',key:job.id,recipient:admin.user.id})).toBe(1)
})

test('admin can permanently delete only services without references',async()=>{
  const admin=await signInFixture('admin')
  const previous=config.adminWrites
  config.adminWrites=true
  const fixture=await Service.create({slug:'delete-fixture',name:'Delete Fixture',category:service.category,priceKobo:100000,durationMinutes:30,active:true})
  const linked=await Service.create({slug:'linked-delete-fixture',name:'Linked Delete Fixture',category:service.category,priceKobo:100000,durationMinutes:30,active:false})
  try {
    await mongoose.model('Specialist').updateOne({_id:person._id},{$addToSet:{services:linked._id}})
    const endpoint=(item)=>path+'/admin/services/'+item.id+'/permanent'
    const authorization=()=>({...headers(),...admin.auth})
    await api.delete(endpoint(linked)).set(authorization()).expect(409)
    await api.delete(endpoint(fixture)).set(authorization()).expect(200,{deleted:true})
    expect(await Service.findById(fixture.id)).toBeNull()
    expect(await Service.exists({_id:linked.id,active:false})).toBeTruthy()
  } finally {config.adminWrites=previous}
})

test('category lifecycle protects active and archived services and supports restoring them separately',async()=>{
  const admin=await signInFixture('admin')
  const prior=config.adminWrites
  config.adminWrites=true
  const auth=()=>({...headers(),...admin.auth})
  const categories=path+'/admin/categories'
  const services=path+'/admin/services'
  try {
    const {body:category}=await api.post(categories).set(auth()).send({name:'Category Fixture'}).expect(201)
    await api.post(categories).set(auth()).send({name:'category fixture'}).expect(409)
    const categoryUrl=categories+'/'+category._id
    const renamed=(await api.patch(categoryUrl).set(auth()).send({name:'Updated Category Fixture'}).expect(200)).body
    expect(renamed.slug).toBe(category.slug)
    const {body:item}=await api.post(services).set(auth()).send({name:'Category Service Fixture',category:category._id,description:'A fixture service',priceKobo:100000,durationMinutes:30}).expect(201)
    const serviceUrl=services+'/'+item._id
    await api.delete(categoryUrl).set(auth()).expect(409)
    await api.delete(serviceUrl).set(auth()).expect(200)
    await api.delete(categoryUrl).set(auth()).expect(200)
    await api.delete(categoryUrl+'/permanent').set(auth()).expect(409)
    await api.patch(serviceUrl).set(auth()).send({active:true}).expect(409)
    await api.patch(categoryUrl).set(auth()).send({active:true}).expect(200)
    expect((await Service.findById(item._id)).active).toBe(false)
    const listed=(await api.get(categories).set(admin.auth).expect(200)).body.items.find((entry)=>entry._id===category._id)
    expect(listed).toMatchObject({activeServices:0,archivedServices:1})
    await api.patch(serviceUrl).set(auth()).send({active:true}).expect(200)
    await api.delete(serviceUrl+'/permanent').set(auth()).expect(200)
    await api.delete(categoryUrl+'/permanent').set(auth()).expect(200,{deleted:true})
  } finally {config.adminWrites=prior}
})

test('a guest can release a hold before payment and make the time available again',async()=>{
  const [time]=await times()
  const item=(await hold(time.start).expect(201)).body
  const endpoint=path+'/appointments/'+item._id+'/release'
  await api.post(endpoint).set(headers()).expect(404)
  const key=headers(item.guestToken)
  const released=await api.post(endpoint).set(key).expect(200)
  expect(released.body.status).toBe('cancelled')
  expect((await api.post(endpoint).set(key).expect(200)).body).toEqual(released.body)
  expect(await Lock.countDocuments({appointmentId:item._id})).toBe(0)
  await checkout(item).expect(409)
  const replacement=(await hold(time.start).expect(201)).body
  const {reference}=(await checkout(replacement).expect(200)).body
  await api.post(path+'/appointments/'+replacement._id+'/release').set(headers(replacement.guestToken)).expect(200)
  expect((await complete(replacement,reference).expect(200)).body.status).toBe('payment_review')
  expect((await Payment.findOne({reference})).status).toBe('refund_pending')
})

test('recording the studio balance prevents cancellation',async()=>{
  const admin=await signInFixture('admin')
  const {item}=await confirmed((await times())[0].start)
  const previous=config.adminWrites
  config.adminWrites=true
  try {
    const endpoint=path+'/admin/appointments/'+item._id
    const paid=await api.patch(endpoint).set({...headers(),...admin.auth}).send({balancePaid:true}).expect(200)
    expect(paid.body.balancePaidAt).toBeTruthy()
    await api.post(endpoint+'/cancel').set({...headers(),...admin.auth}).send({}).expect(409)
    await api.post(path+'/appointments/'+item._id+'/cancel').set(headers(item.guestToken)).send({}).expect(409)
    expect((await Appointment.findById(item._id)).status).toBe('confirmed')
  } finally {
    config.adminWrites=previous
  }
})

test('admin appointment filters and pagination use scheduled time',async()=>{
  const admin=await signInFixture('admin')
  const base=Date.now()
  const fixture=(status,start,holdExpiresAt)=>({status,start:new Date(base+start),holdExpiresAt})
  const [later,expired,first,activeHold,cancelled,completed,noShow,review]=await Appointment.create([
    fixture('confirmed',172_800_000),
    fixture('pending_payment',86_400_000,new Date(base-1000)),
    fixture('confirmed',-86_400_000),
    fixture('pending_payment',86_400_000,new Date(base+60_000)),
    fixture('cancelled',259_200_000),
    fixture('completed',345_600_000),
    fixture('no_show',432_000_000),
    fixture('payment_review',518_400_000)
  ])
  const endpoint=path+'/admin/appointments'
  const get=(query)=>api.get(endpoint).set(admin.auth).query(query)
  const all=(await get({status:'all',limit:100}).expect(200)).body.items
  const starts=all.map((item)=>Date.parse(item.start))
  expect(starts).toEqual([...starts].sort((a,b)=>a-b))
  const earliest=(await get({status:'active',limit:1,page:1}).expect(200)).body
  expect(earliest.items[0]._id).toBe(first.id)
  const active=(await get({status:'active',limit:100}).expect(200)).body.items.map((item)=>item._id)
  expect(active).toEqual(expect.arrayContaining([first.id,later.id,activeHold.id]))
  expect(active).not.toContain(expired.id)
  for (const [status,item] of Object.entries({expired,cancelled,completed,no_show:noShow,payment_review:review})) {
    const filtered=(await get({status}).expect(200)).body.items
    expect(filtered.find((entry)=>entry._id===item.id)?.status).toBe(status)
  }
  const linked=(await get({appointment:cancelled.id,status:'active'}).expect(200)).body.items
  expect(linked.map((item)=>item._id)).toEqual([cancelled.id])
  await get({status:'invalid'}).expect(400)
})

describe('late payment and refund recovery',()=>{
  // Start a fresh request-rate window for these scenarios.
  beforeAll(()=>vi.setSystemTime(Date.now()+61_000))
  afterAll(()=>vi.useRealTimers())

  for (const scenario of ['available','reserved','booked','released','cancelled after expiry','started','schedule changed']) {
    test('late Paystack payment with slot '+scenario,async()=>{
      const [time]=await times()
      const item=(await hold(time.start).expect(201)).body
      const {reference}=(await checkout(item).expect(200)).body
      await Payment.updateOne({reference},{$set:{provider:'paystack'}})
      await expire(item)
      let replacement,previousExceptions
      if (scenario==='reserved' || scenario==='booked') {
        replacement=scenario==='reserved'?(await hold(time.start).expect(201)).body:(await confirmed(time.start)).item
      }
      if (scenario==='released') await api.post(path+'/appointments/'+item._id+'/release').set(headers(item.guestToken)).expect(200)
      if (scenario==='cancelled after expiry') {
        await Appointment.updateOne({_id:item._id},{$set:{status:'expired'}})
        await api.post(path+'/payments/'+reference+'/abandon').set(headers(item.guestToken)).expect(200)
      }
      if (scenario==='started') await Appointment.updateOne({_id:item._id},{$set:{start:new Date(Date.now()-60_000)}})
      if (scenario==='schedule changed') {
        const schedule=await Schedule.findOne({specialist:person._id}).lean()
        previousExceptions=schedule.exceptions
        await Schedule.updateOne({_id:schedule._id},{$set:{exceptions:[{date,hours:[],breaks:[]}]}})
      }
      const success={status:'success',domain:'test',reference,amount:item.snapshot.depositKobo,currency:'NGN',id:55}
      try {
        const results=await Promise.all([settle(reference,success),settle(reference,success)])
        const payment=await Payment.findOne({reference})
        const expected={released:'checkout_cancelled','cancelled after expiry':'checkout_cancelled',started:'appointment_started'}[scenario] || 'slot_unavailable'
        if (scenario==='available') {
          expect(results.every((result)=>result.status==='confirmed')).toBe(true)
          expect(payment.status).toBe('paid')
          expect(await Lock.countDocuments({appointmentId:item._id,expiresAt:null})).toBe(item.snapshot.durationMinutes/15)
        } else {
          expect(results.every((result)=>result.status==='payment_review')).toBe(true)
          expect(payment).toMatchObject({status:'refund_pending',refundReason:expected})
          expect(await Job.countDocuments({key:'refund:'+reference})).toBe(1)
          expect(await Job.countDocuments({key:'refund-pending:'+reference})).toBe(1)
          expect(await Lock.countDocuments({appointmentId:item._id})).toBe(0)
          if (replacement) expect(await Lock.countDocuments({appointmentId:replacement._id})).toBe(replacement.snapshot.durationMinutes/15)
        }
      } finally {
        if (previousExceptions) await Schedule.updateOne({specialist:person._id},{$set:{exceptions:previousExceptions}})
      }
    })
  }

  test('only one late payer can reclaim the same expired slot',async()=>{
    const [time]=await times()
    async function expiredCheckout() {
      const item=(await hold(time.start).expect(201)).body
      const {reference}=(await checkout(item).expect(200)).body
      await expire(item)
      return {reference,status:'success',amount:item.snapshot.depositKobo,currency:'NGN'}
    }
    const first=await expiredCheckout()
    const second=await expiredCheckout()
    const results=await Promise.all([settle(first.reference,first),settle(second.reference,second)])
    expect(results.map(({status})=>status).sort()).toEqual(['confirmed','payment_review'])
    expect(await Job.countDocuments({key:{$in:[first,second].map(({reference})=>'refund:'+reference)}})).toBe(1)
  })

  test('automatic refund recovers from a rejected dispatch and a lost response with one provider refund',async()=>{
    const [time]=await times()
    const item=(await hold(time.start).expect(201)).body
    const {reference}=(await checkout(item).expect(200)).body
    await Payment.updateOne({reference},{$set:{provider:'paystack'}})
    await api.post(path+'/appointments/'+item._id+'/release').set(headers(item.guestToken)).expect(200)
    const verifyKey='verify-payment:'+reference
    await Job.create({type:'verify-payment',key:verifyKey,payload:{reference},nextRun:new Date(0)})
    let verifiedStatus='abandoned'
    const refundReference='reset-'+reference
    const refund={id:42,reference:refundReference,transaction:77,amount:item.snapshot.depositKobo,currency:'NGN',domain:'test',status:'processed'}
    let sends=0
    const original=config.paystack
    config.paystack='fixture-only'
    vi.stubGlobal('fetch',vi.fn(async (url,options)=>{
      if (url.endsWith('/transaction/verify/'+reference)) {
        return new Response(JSON.stringify({status:true,data:{...refund,id:77,reference,status:verifiedStatus}}))
      }
      if (options.method==='POST') {
        expect(JSON.parse(options.body)).toEqual({transaction:reference,amount:item.snapshot.depositKobo,currency:'NGN',reference:refundReference})
        sends++
        if (sends===1) return new Response(JSON.stringify({status:false}),{status:503})
        if (sends===2) throw new Error('Connection lost after provider accepted refund')
        return new Response(JSON.stringify({status:false}),{status:409})
      }
      if (url.endsWith('/refund?reference='+refundReference)) return new Response(JSON.stringify({status:true,data:[refund]}))
      expect(url.endsWith('/refund/42')).toBe(true)
      return new Response(JSON.stringify({status:true,data:refund}))
    }))
    try {
      await runJob()
      expect(await Job.exists({key:verifyKey,state:'queued'})).toBeTruthy()
      verifiedStatus='success'
      await Job.updateOne({key:verifyKey},{$set:{nextRun:new Date(0)}})
      await runJob()
      expect(await Job.exists({key:verifyKey,state:'done'})).toBeTruthy()
      const key='refund:'+reference
      for (const expected of ['refund_pending','refund_pending','refunded']) {
        await Job.updateOne({key},{$set:{nextRun:new Date(0)}})
        expect(await runJob()).toBe(true)
        expect((await Payment.findOne({reference})).status).toBe(expected)
      }
      expect(sends).toBe(3)
      expect(await Job.exists({key,state:'done'})).toBeTruthy()
      expect(await Job.countDocuments({key:'refund-confirmation:'+reference})).toBe(1)
    } finally {
      config.paystack=original
      vi.unstubAllGlobals()
    }
  })

  test('refund processed webhook verifies the existing refund without submitting another',async()=>{
    const [time]=await times()
    const item=(await hold(time.start).expect(201)).body
    const {reference}=(await checkout(item).expect(200)).body
    await Payment.updateOne({reference},{$set:{provider:'paystack'}})
    await api.post(path+'/appointments/'+item._id+'/release').set(headers(item.guestToken)).expect(200)
    await settle(reference,{reference,status:'success',amount:item.snapshot.depositKobo,currency:'NGN',domain:'test',id:77})
    const prior={paystack:config.paystack,paystackWebhook:config.paystackWebhook}
    Object.assign(config,{paystack:'fixture-only',paystackWebhook:null})
    const refund={id:42,reference:'reset-'+reference,transaction:77,domain:'test',currency:'NGN',amount:item.snapshot.depositKobo,status:'processed'}
    let providerStatus='processing'
    const fetch=vi.fn(async (url,options)=>{
      expect(options.method).toBe('GET')
      if (url.endsWith('/refund?reference='+refund.reference)) return new Response(JSON.stringify({status:true,data:[refund]}))
      expect(url.endsWith('/refund/42')).toBe(true)
      return new Response(JSON.stringify({status:true,data:{...refund,status:providerStatus}}))
    })
    vi.stubGlobal('fetch',fetch)
    try {
      const raw=JSON.stringify({event:'refund.processed',data:{transaction_reference:reference,refund_reference:refund.reference,domain:'test'}})
      const signature=createHmac('sha512',config.paystack).update(raw).digest('hex')
      const deliver=(value)=>api.post(path+'/webhooks/paystack').set('x-paystack-signature',value).type('json').send(raw)
      const key='refund-webhook:'+reference
      await deliver('0'.repeat(128)).expect(401)
      expect(await Job.exists({key})).toBeNull()
      await Promise.all([deliver(signature).expect(200),deliver(signature).expect(200)])
      expect(await Job.countDocuments({key})).toBe(1)
      await Job.updateOne({key},{$set:{nextRun:new Date(0)}})
      await runJob()
      expect(await Payment.exists({reference,status:'refund_pending'})).toBeTruthy()
      providerStatus='processed'
      await Job.updateOne({key},{$set:{nextRun:new Date(0)}})
      await runJob()
      expect(await Payment.exists({reference,status:'refunded',refundId:'42'})).toBeTruthy()
      await deliver(signature).expect(200)
      await Job.updateOne({key:'refund:'+reference},{$set:{nextRun:new Date(0)}})
      await runJob()
      expect(fetch).toHaveBeenCalledTimes(3)
      expect(await Job.countDocuments({key:'refund-confirmation:'+reference})).toBe(1)
    } finally {
      Object.assign(config,prior)
      vi.unstubAllGlobals()
    }
  })
})
