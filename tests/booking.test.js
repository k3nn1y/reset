import mongoose from 'mongoose'
import request from 'supertest'
import { createHmac, randomUUID } from 'node:crypto'
import { beforeAll, afterAll, expect, test, vi } from 'vitest'
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { app } from '../apps/api/src/app.js'
import { config } from '../apps/api/src/config.js'
import { archiveRetiredServices, seedCatalogue, syncCatalogueUpdates } from '../apps/api/src/catalogue.js'
import { localDate } from '../apps/api/src/booking.js'
import { emailProvider, runJob } from '../apps/api/src/jobs.js'
import { resendTestRecipients } from '../apps/api/src/providers.js'
import { Appointment, connect, Job, Lock, Payment, Service } from '../apps/api/src/models.js'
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
    const confirmation=(await mail()).at(-1)
    expect(confirmation.subject).toBe('Your Reset appointment is confirmed')
    expect(confirmation.html).toContain('/manage/')
    const target=(await times())[0]
    const endpoint=path+'/appointments/'+item._id
    await api.post(endpoint+'/reschedule').set(headers(item.guestToken)).send({start:target.start,specialistId:target.specialistId}).expect(200)
    const reminders=await Job.find({type:'reminder','payload.id':item._id}).sort({createdAt:1})
    expect(reminders).toHaveLength(2)
    expect(reminders[1].nextRun.getTime()).toBe(Date.parse(target.start)-86_400_000)
    await Job.updateMany({_id:{$in:reminders.map((job)=>job._id)}},{$set:{nextRun:new Date(0)}})
    await drain()
    const updated=await mail()
    expect(updated.some((message)=>message.subject==='Your Reset appointment has changed')).toBe(true)
    expect(updated.filter((message)=>message.subject==='Your Reset appointment is tomorrow')).toHaveLength(1)
    await api.post(endpoint+'/cancel').set(headers(item.guestToken)).send({}).expect(200)
    await drain()
    expect((await mail()).at(-1).subject).toBe('Your Reset appointment was cancelled')
    expect(await Job.countDocuments({emailStatus:'captured'})).toBe(6)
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
  const {User}=await import('../apps/api/src/models.js')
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
