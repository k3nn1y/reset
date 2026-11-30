import { Router } from 'express'
import { z } from 'zod'
import { slug } from '@reset/contracts'
import { Appointment, Audit, Category, Integration, Job, Schedule, Service, Settings, Specialist, User } from './models.js'
import { appointmentView, audit, changeBooking, createBooking, owned } from './booking.js'
import { email, name, objectId, parse, requireAdmin, requireAdminWrites } from './auth.js'
import { digest, enqueue, hours, mutate, policy, problem, seal, secret, transaction, unseal } from './core.js'
import { config } from './config.js'
import { googleRequest, googleScopes, googleToken } from './providers.js'
export const contactSchema = z.object({name,email})
export const targetSchema = z.object({start:z.iso.datetime({offset:true}),specialistId:objectId.optional()})
export const bookingSchema = targetSchema.extend({serviceId:objectId,contact:contactSchema})
const listSchema=z.object({page:z.coerce.number().int().min(1).max(10000).default(1),limit:z.coerce.number().int().min(1).max(100).default(25)})
export async function list(model,query,filter={},projection=null) {
  const {page,limit}=parse(listSchema,query)
  const [items,total]=await Promise.all([model.find(filter,projection).sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).lean(),model.countDocuments(filter)])
  return {items,total,page,limit}
}
export const admin=Router()
admin.use(requireAdmin)
admin.use((req,_res,next)=> ['GET','HEAD','OPTIONS'].includes(req.method)?next():requireAdminWrites(req,_res,next))
admin.get('/analytics',async (_req,res)=>{
  const [appointments,customers,issues]=await Promise.all([
    Appointment.aggregate([{$group:{_id:'$status',count:{$sum:1}}}]),User.countDocuments({role:'customer'}),Job.countDocuments({state:'failed'})
  ])
  res.json({appointments,customers,failedJobs:issues})
})
admin.get('/appointments',async (req,res)=>{
  const result=await list(Appointment,req.query)
  res.json({...result,items:result.items.map(appointmentView)})
})
admin.get('/customers',async (req,res)=>res.json(await list(User,req.query,{role:'customer'},'name email verified createdAt')))
admin.get('/audit-logs',async (req,res)=>res.json(await list(Audit,req.query)))
admin.post('/appointments',async (req,res)=>{
  req.body=parse(bookingSchema,req.body)
  res.status(201).json(await mutate(req,(session)=>createBooking(req.body,req.user,session,true)))
})
for (const kind of ['cancel','reschedule']) admin.post('/appointments/:id/'+kind,async (req,res)=>{
  parse(objectId,req.params.id)
  req.body=parse(kind==='reschedule'?targetSchema:z.object({}),req.body??{})
  res.json(await mutate(req,(session)=>changeBooking(req,session,kind,true)))
})
admin.patch('/appointments/:id',async (req,res)=>{
  parse(objectId,req.params.id)
  req.body=parse(z.object({status:z.enum(['completed','no_show']).optional(),balancePaid:z.literal(true).optional()}).refine((data)=>data.status||data.balancePaid),req.body)
  res.json(await mutate(req,async (session)=>{
    const appointment=await owned(req.params.id,req,session,true)
    if (!['confirmed','completed'].includes(appointment.status) || (req.body.status && (appointment.status!=='confirmed' || appointment.start>new Date()))) {
      throw problem(409,'invalid_transition','The appointment cannot be updated in its current state.')
    }
    if (req.body.status) appointment.status=req.body.status
    if (req.body.balancePaid && !appointment.balancePaidAt) appointment.balancePaidAt=new Date()
    if (req.body.status) appointment.version++
    await appointment.save({session})
    await audit(req.user,'appointment.update',appointment,session,req.body)
    return appointmentView(appointment)
  }))
})
const catalogue = [
  ['categories',Category,z.object({name,active:z.boolean().optional()})],
  ['services',Service,z.object({name,description:z.string().trim().min(5).max(1000),category:objectId,priceKobo:z.number().int().min(4).max(100000000),durationMinutes:z.number().int().min(15).max(660).multipleOf(15),active:z.boolean().optional()})],
  ['specialists',Specialist,z.object({name,bio:z.string().trim().min(5).max(1000),services:z.array(objectId).max(100),active:z.boolean().optional()})]
]
for (const [route,model,schema] of catalogue) {
  admin.get('/'+route,async (req,res)=>res.json(await list(model,req.query)))
  for (const method of ['post','patch','delete']) admin[method]('/'+route+(method==='post'?'':'/:id'),async (req,res)=>{
    const id=req.params.id && parse(objectId,req.params.id)
    req.body=method==='delete'?{active:false}:parse(method==='patch'?schema.partial():schema,req.body)
    if (req.body.name && !/^[\p{L}\p{N}][\p{L}\p{N} &'’-]*$/u.test(req.body.name)) throw problem(400,'invalid_name','Use letters, numbers, spaces or common name punctuation.')
    res.status(method==='post'?201:200).json(await mutate(req,async (session)=>{
      const data={...req.body,...(method==='post'?{slug:slug(req.body.name)}:{})}
      if (data.category && !await Category.exists({_id:data.category}).session(session)) throw problem(400,'invalid_category','Choose an existing category.')
      if (data.services && await Service.countDocuments({_id:{$in:data.services}}).session(session)!==new Set(data.services).size) throw problem(400,'invalid_service','Choose existing services.')
      const item=id?await model.findByIdAndUpdate(id,{$set:data},{returnDocument:'after',runValidators:true,session}):(await model.create([data],{session}))[0]
      if (!item) throw problem(404,'not_found','Record not found.')
      await audit(req.user,route+'.'+method,item,session)
      return item
    }))
  })
}
const time=z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/)
const range=z.object({start:time,end:time}).refine(({start,end})=>start<end)
const intervals=z.object({hours:z.array(range).max(8),breaks:z.array(range).max(8).default([])})
const scheduleSchema=z.object({
  weekly:z.array(intervals.extend({day:z.number().int().min(0).max(6)})).max(7).refine((rows)=>new Set(rows.map((row)=>row.day)).size===rows.length),
  exceptions:z.array(intervals.extend({date:z.iso.date()})).max(366).refine((rows)=>new Set(rows.map((row)=>row.date)).size===rows.length)
})
admin.get('/schedules',async (req,res)=>res.json(await list(Schedule,req.query)))
admin.put('/schedules/:id',async (req,res)=>{
  const specialist=parse(objectId,req.params.id)
  req.body=parse(scheduleSchema,req.body)
  res.json(await mutate(req,async (session)=>{
    if (!await Specialist.exists({_id:specialist}).session(session)) throw problem(404,'not_found','Specialist not found.')
    const schedule=await Schedule.findOneAndUpdate({specialist},{$set:req.body},{upsert:true,returnDocument:'after',runValidators:true,session})
    await audit(req.user,'schedule.update',schedule,session)
    return schedule
  }))
})
admin.get('/settings',async (_req,res)=>res.json(await policy()))
admin.patch('/settings',async (req,res)=>{
  req.body=parse(z.object({leadHours:z.number().int().min(0).max(72),horizonDays:z.number().int().min(1).max(90),changeHours:z.number().int().min(0).max(168),refundPolicy:z.string().trim().min(10).max(1000)}),req.body)
  res.json(await mutate(req,async (session)=>{
    const settings=await Settings.findOneAndUpdate({key:'booking'},{$set:req.body},{upsert:true,returnDocument:'after',runValidators:true,session})
    await audit(req.user,'settings.update',settings,session)
    return settings
  }))
})
admin.get('/integrations',async (_req,res)=>{
  const [integration,jobs]=await Promise.all([Integration.findOne({provider:'google'}).select('-credentials').lean(),Job.find({state:'failed'},'type state attempts updatedAt').sort({updatedAt:-1}).limit(25)])
  res.json({payment:config.paystack?'Paystack test':'Local mock',email:config.resend?'Resend test destinations':config.secure?'Disabled':'Local capture',calendar:integration?.connectedAt?'Google connected':config.googleId?'Google disconnected':'Local mock',calendarId:integration?.calendarId,failedJobs:jobs,writable:config.adminWrites})
})
admin.get('/integrations/google/status',async (_req,res)=>{
  const item=await Integration.findOne({provider:'google'}).select('calendarId connectedAt')
  res.json({mode:config.googleId?'google':'mock',connected:Boolean(item?.connectedAt),calendarId:item?.calendarId})
})
admin.post('/integrations/google/connect',async (req,res)=>{
  if (!config.googleId || !config.googleSecret || !config.googleCallback) throw problem(409,'mock_mode','Google is in local mock mode.')
  res.json(await mutate(req,async (session)=>{
    const state=secret()
    const scope='google:'+req.user.sub+':'+req.user.family
    const { Idempotency }=await import('./models.js')
    await Idempotency.create([{scope,key:digest(state),hash:digest(state),expiresAt:new Date(Date.now()+hours(1/6))}],{session})
    const url=new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search=new URLSearchParams({client_id:config.googleId,redirect_uri:config.googleCallback,response_type:'code',access_type:'offline',prompt:'consent',scope:googleScopes.join(' '),state})
    return {url:String(url)}
  }))
})
admin.post('/integrations/google/callback',async (req,res)=>{
  const {code,state}=parse(z.object({code:z.string().min(1).max(2000),state:z.string().min(32).max(128)}),req.body)
  const { Idempotency }=await import('./models.js')
  const nonce=await Idempotency.findOneAndDelete({scope:'google:'+req.user.sub+':'+req.user.family,key:digest(state),expiresAt:{$gt:new Date()}})
  if (!nonce) throw problem(400,'invalid_state','The Google connection session expired.')
  const token=await googleToken({code,grant_type:'authorization_code',redirect_uri:config.googleCallback})
  if (!token.refresh_token) throw problem(502,'calendar_provider','Google did not return offline calendar access.')
  await transaction(async (session)=>{
    const item=await Integration.findOneAndUpdate({provider:'google'},{$set:{credentials:seal(token.refresh_token),connectedAt:new Date()},$unset:{calendarId:1}},{upsert:true,returnDocument:'after',session})
    await audit(req.user,'google.connect',item,session)
  })
  res.json({connected:true})
})
async function calendarList() {
  const item=await Integration.findOne({provider:'google'})
  if (!item?.credentials) throw problem(409,'calendar_disconnected','Connect Google Calendar first.')
  const token=await googleToken({grant_type:'refresh_token',refresh_token:unseal(item.credentials)})
  const calendars=[]
  let pageToken
  do {
    const query=new URLSearchParams({minAccessRole:'writer',...(pageToken?{pageToken}:{})})
    const response=await googleRequest(token.access_token,'users/me/calendarList?'+query)
    if (response.status!==200) throw problem(502,'calendar_provider','Calendars could not be retrieved.')
    calendars.push(...(response.data.items??[]).map(({id,summary})=>({id,summary})))
    pageToken=response.data.nextPageToken
  } while(pageToken)
  return {item,calendars}
}
admin.get('/integrations/google/calendars',requireAdminWrites,async (_req,res)=>res.json((await calendarList()).calendars))
admin.put('/integrations/google/calendar',async (req,res)=>{
  req.body=parse(z.object({calendarId:z.string().min(1).max(500)}),req.body)
  const {item,calendars}=await calendarList()
  if (!calendars.some((entry)=>entry.id===req.body.calendarId)) throw problem(400,'invalid_calendar','Choose an available studio calendar.')
  res.json(await mutate(req,async (session)=>{
    const updated=await Integration.findOneAndUpdate({_id:item.id,credentials:item.credentials},{$set:{calendarId:req.body.calendarId}},{returnDocument:'after',session})
    if (!updated) throw problem(409,'calendar_disconnected','Reconnect Google Calendar.')
    await audit(req.user,'google.select',item,session)
    return {calendarId:updated.calendarId}
  }))
})
admin.post('/integrations/google/disconnect',async (req,res)=>{
  res.json(await mutate(req,async (session)=>{
    const item=await Integration.findOneAndDelete({provider:'google'},{session})
    if (item) {
      await enqueue('google-revoke','google-revoke:'+item.id,{credentials:item.credentials},session)
      await audit(req.user,'google.disconnect',item,session)
    }
    return {connected:false}
  }))
})
admin.post('/integrations/google/sync',async (req,res)=>{
  res.json(await mutate(req,async (session)=>{
    const items=await Appointment.find({status:{$in:['confirmed','cancelled']},end:{$gte:new Date()}}).sort({start:1}).limit(500).session(session)
    for (const item of items) await enqueue('calendar','reconcile:'+req.get('Idempotency-Key')+':'+item.id,{id:item.id},session)
    await Audit.create([{actor:req.user.sub,action:'google.sync',metadata:{queued:items.length}}],{session})
    return {queued:items.length}
  }))
})
