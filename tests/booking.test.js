import mongoose from 'mongoose'
import request from 'supertest'
import { createHmac, randomUUID } from 'node:crypto'
import { beforeAll, afterAll, expect, test } from 'vitest'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { app } from '../apps/api/src/app.js'
import { config } from '../apps/api/src/config.js'
import { seedCatalogue } from '../apps/api/src/catalogue.js'
import { localDate } from '../apps/api/src/booking.js'
import { Appointment, connect, Job, Lock, Payment } from '../apps/api/src/models.js'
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
  service=(await api.get(path+'/services/signature-haircut').expect(200)).body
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
test('one of two concurrent overlapping holds wins',async()=>{
  const [first,second]=await times()
  const outcomes=await Promise.all([hold(first.start),hold(second.start)])
  expect(outcomes.map((result)=>result.status).sort()).toEqual([201,409])
  const winner=outcomes.find((result)=>result.status===201).body
  expect(winner.snapshot.depositKobo).toBe(150000)
  expect(await Lock.countDocuments({appointmentId:winner._id})).toBe(3)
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
  expect(await Lock.countDocuments({appointmentId:replacement._id,expiresAt:null})).toBe(3)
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
  expect(await Lock.countDocuments({appointmentId:first._id})).toBe(3)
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
