import { Router } from 'express'
import { z } from 'zod'
import { slug } from '@reset/contracts'
import { Appointment, Audit, Category, Integration, Job, Payment, Schedule, Service, Settings, Specialist, User } from './models.js'
import { appointmentView, audit, changeBooking, createBooking, owned, paymentNotice } from './booking.js'
import { email, name, objectId, parse, requireAdmin, requireAdminWrites } from './auth.js'
import { digest, enqueue, hours, mutate, policy, problem, seal, secret, transaction, unseal } from './core.js'
import { config } from './config.js'
import { googleRequest, googleScopes, googleToken } from './providers.js'
export const contactSchema = z.object({name,email})
export const targetSchema = z.object({start:z.iso.datetime({offset:true}),specialistId:objectId.optional()})
export const bookingSchema = targetSchema.extend({serviceId:objectId,contact:contactSchema})
const listSchema=z.object({page:z.coerce.number().int().min(1).max(10000).default(1),limit:z.coerce.number().int().min(1).max(100).default(25)})
export async function list(model,query,filter={},projection=null,sort={createdAt:-1,_id:-1}) {
  const {page,limit}=parse(listSchema,query)
  const [items,total]=await Promise.all([model.find(filter,projection).sort(sort).skip((page-1)*limit).limit(limit).lean(),model.countDocuments(filter)])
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
const appointmentFilters=z.enum(['all','active','completed','cancelled','expired','no_show','payment_review']).default('all')
admin.get('/appointments',async (req,res)=>{
  const status=parse(appointmentFilters,req.query.status)
  const now=new Date()
  const filters={
    all:{},
    active:{$or:[{status:'confirmed'},{status:'pending_payment',holdExpiresAt:{$gt:now}}]},
    completed:{status:'completed'},
    cancelled:{status:'cancelled'},
    expired:{$or:[{status:'expired'},{status:'pending_payment',holdExpiresAt:{$lte:now}}]},
    no_show:{status:'no_show'},
    payment_review:{status:'payment_review'}
  }
  const filter=req.query.appointment?{_id:parse(objectId,req.query.appointment)}:filters[status]
  const result=await list(Appointment,req.query,filter,null,{start:1,_id:1})
  const payments=await Payment.find({appointment:{$in:result.items.map((item)=>item._id)}},'appointment status reference refundReason refundId').lean()
  const pendingKeys=payments.filter((payment)=>payment.status==='refund_pending').map((payment)=>'refund:'+payment.reference)
  const failedRefunds=pendingKeys.length?await Job.find({key:{$in:pendingKeys},state:'failed'},'key').lean():[]
  const failedKeys=new Set(failedRefunds.map(({key})=>key))
  const byAppointment=new Map(payments.map((payment)=>[String(payment.appointment),payment]))
  res.json({...result,items:result.items.map((item)=>{
    const payment=byAppointment.get(String(item._id))
    return {
      ...appointmentView(item),paymentStatus:payment?.status,refundReason:payment?.refundReason,
      paymentReference:payment?.reference,refundId:payment?.refundId,
      refundNeedsAttention:failedKeys.has('refund:'+payment?.reference)
    }
  })})
})
admin.post('/appointments/:id/refund',async (req,res)=>{
  parse(objectId,req.params.id)
  req.body={}
  res.status(202).json(await mutate(req,async (session)=>{
    const appointment=await owned(req.params.id,req,session,true)
    const payment=await Payment.findOne({appointment:appointment.id}).session(session)
    if (appointment.status!=='cancelled' || !['paid','refund_pending','refunded'].includes(payment?.status)) {
      throw problem(409,'refund_unavailable','Only paid deposits on cancelled appointments can be refunded.')
    }
    if (payment.status==='paid') {
      if (payment.provider==='paystack' && !config.paystack) throw problem(409,'refund_unavailable','Configure Paystack test mode before refunding this deposit.')
      payment.status='refund_pending'
      await payment.save({session})
      await enqueue('refund','refund:'+payment.reference,{reference:payment.reference},session)
      await paymentNotice(appointment,'refund-pending',payment.reference,session)
      await audit(req.user,'appointment.refund',appointment,session,{amountKobo:payment.amountKobo})
    }
    return {...appointmentView(appointment),paymentStatus:payment.status}
  }))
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
  admin.get('/'+route,async (req,res)=>{
    const result=await list(model,req.query)
    if (route==='categories') {
      const counts=await Service.aggregate([
        {$match:{category:{$in:result.items.map((item)=>item._id)}}},
        {$group:{_id:'$category',active:{$sum:{$cond:['$active',1,0]}},archived:{$sum:{$cond:['$active',0,1]}}}}
      ])
      const byCategory=new Map(counts.map((count)=>[String(count._id),count]))
      result.items=result.items.map((item)=>({...item,activeServices:byCategory.get(String(item._id))?.active??0,archivedServices:byCategory.get(String(item._id))?.archived??0}))
    }
    res.json(result)
  })
  for (const method of ['post','patch','delete']) admin[method]('/'+route+(method==='post'?'':'/:id'),async (req,res)=>{
    const id=req.params.id && parse(objectId,req.params.id)
    req.body=method==='delete'?{active:false}:parse(method==='patch'?schema.partial():schema,req.body)
    if (req.body.name && !/^[\p{L}\p{N}][\p{L}\p{N} &'’-]*$/u.test(req.body.name)) throw problem(400,'invalid_name','Use letters, numbers, spaces or common name punctuation.')
    res.status(method==='post'?201:200).json(await mutate(req,async (session)=>{
      const data={...req.body,...(method==='post'?{slug:slug(req.body.name)}:{})}
      if (route==='categories') {
        if (data.name && await Category.exists({name:data.name,...(id?{_id:{$ne:id}}:{})}).collation({locale:'en',strength:2}).session(session)) {
          throw problem(409,'duplicate_category','A category with this name already exists.')
        }
        if (id && data.active===false && await Service.exists({category:id,active:true}).session(session)) {
          throw problem(409,'category_has_active_services','Move or archive the active services before archiving this category.')
        }
      }
      if (route==='services' && (data.category || data.active===true)) {
        const previous=id?await Service.findById(id).session(session):null
        if (id && !previous) throw problem(404,'not_found','Service not found.')
        const categoryId=data.category ?? previous?.category
        const active=data.active ?? previous?.active ?? true
        // Serialize service changes with category archival and deletion.
        const category=await Category.findOneAndUpdate({_id:categoryId},{$inc:{__v:1}},{session})
        if (!category) throw problem(400,'invalid_category','Choose an existing category.')
        if (active && !category.active) throw problem(409,'category_archived','Restore the category or choose an active category first.')
      }
      if (data.services) {
        // Serialize specialist assignments with permanent service deletion.
        const linked=await Service.updateMany({_id:{$in:data.services}},{$inc:{__v:1}},{session})
        if (linked.matchedCount!==new Set(data.services).size) throw problem(400,'invalid_service','Choose existing services.')
      }
      const item=id?await model.findByIdAndUpdate(id,{$set:data},{returnDocument:'after',runValidators:true,session}):(await model.create([data],{session}))[0]
      if (!item) throw problem(404,'not_found','Record not found.')
      await audit(req.user,route+'.'+method,item,session)
      return item
    }))
  })
}
admin.delete('/services/:id/permanent',async (req,res)=>{
  const id=parse(objectId,req.params.id)
  req.body={}
  res.json(await mutate(req,async (session)=>{
    const service=await Service.findById(id).session(session)
    if (!service) throw problem(404,'not_found','Service not found.')
    if (await Appointment.exists({service:id}).session(session) || await Specialist.exists({services:id}).session(session)) {
      throw problem(409,'service_in_use','This service is linked to appointments or specialists. Keep it archived.')
    }
    await Service.deleteOne({_id:id},{session})
    await audit(req.user,'services.permanent-delete',service,session,{name:service.name})
    return {deleted:true}
  }))
})

admin.delete('/categories/:id/permanent',async (req,res)=>{
  const id=parse(objectId,req.params.id)
  req.body={}
  res.json(await mutate(req,async (session)=>{
    const category=await Category.findById(id).session(session)
    if (!category) throw problem(404,'not_found','Category not found.')
    if (await Service.exists({category:id}).session(session)) {
      throw problem(409,'category_in_use','Move all services, including archived services, before deleting this category.')
    }
    await Category.deleteOne({_id:id},{session})
    await audit(req.user,'categories.permanent-delete',category,session,{name:category.name})
    return {deleted:true}
  }))
})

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
  const [integration,jobs,sync]=await Promise.all([
    Integration.findOne({provider:'google'}).select('-credentials').lean(),
    Job.find({state:'failed'},'type state attempts updatedAt').sort({updatedAt:-1}).limit(25),
    Appointment.aggregate([{$match:{end:{$gte:new Date()},status:{$in:['confirmed','cancelled']}}},{$group:{_id:{$ifNull:['$calendarStatus','pending']},count:{$sum:1}}}])
  ])
  res.json({payment:config.paystack?'Paystack test':'Local mock',email:config.resend?'Resend test destinations':config.secure?'Disabled':'Local capture',calendar:integration?.needsReconnect?'Google reconnect required':integration?.connectedAt?'Google connected':config.googleId?'Google disconnected':'Local mock',calendarSync:sync,calendarId:integration?.calendarId,failedJobs:jobs,writable:config.adminWrites})
})
admin.get('/integrations/google/status',async (_req,res)=>{
  const item=await Integration.findOne({provider:'google'}).select('calendarId connectedAt needsReconnect')
  res.json({mode:config.googleId?'google':'mock',connected:Boolean(item?.connectedAt && !item.needsReconnect),needsReconnect:Boolean(item?.needsReconnect),calendarId:item?.calendarId})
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
    const item=await Integration.findOneAndUpdate({provider:'google'},{$set:{credentials:seal(token.refresh_token),connectedAt:new Date(),needsReconnect:false}},{upsert:true,returnDocument:'after',session})
    await audit(req.user,'google.connect',item,session)
  })
  res.json({connected:true})
})
async function calendarList() {
  const item=await Integration.findOne({provider:'google'})
  if (!item?.credentials) throw problem(409,'calendar_disconnected','Connect Google Calendar first.')
  const token=await googleToken({grant_type:'refresh_token',refresh_token:unseal(item.credentials)}).catch(async (error)=>{
    if (!error.reconnect) throw error
    await Integration.updateOne({_id:item.id,credentials:item.credentials},{$set:{needsReconnect:true}})
    throw problem(409,'calendar_reconnect','Google Calendar access expired. Refresh this page and reconnect.')
  })
  const calendars=[]
  let pageToken
  do {
    const query=new URLSearchParams({minAccessRole:'owner',...(pageToken?{pageToken}:{})})
    const response=await googleRequest(token.access_token,'users/me/calendarList?'+query)
    if (response.status!==200) throw problem(502,'calendar_provider','Calendars could not be retrieved.')
    calendars.push(...(response.data.items??[]).filter((entry)=>entry.accessRole==='owner').map(({id,summary})=>({id,summary})))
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
    if (item.calendarId && item.calendarId!==updated.calendarId) {
      await Appointment.updateMany({calendarEventId:{$exists:true},calendarStatus:'synced',calendarId:null},{$set:{calendarId:item.calendarId}},{session})
    }
    await audit(req.user,'google.select',item,session)
    const queued=await queueCalendar(req,session)
    return {calendarId:updated.calendarId,queued}
  }))
})
admin.post('/integrations/google/disconnect',async (req,res)=>{
  res.json(await mutate(req,async (session)=>{
    const item=await Integration.findOneAndDelete({provider:'google'},{session})
    if (item) {
      await enqueue('google-revoke','google-revoke:'+digest(item.credentials),{credentials:item.credentials},session)
      await audit(req.user,'google.disconnect',item,session)
    }
    return {connected:false}
  }))
})
async function queueCalendar(req,session) {
  const items=await Appointment.find({status:{$in:['confirmed','cancelled']},end:{$gte:new Date()}}).sort({start:1}).limit(500).session(session)
  for (const item of items) await enqueue('calendar','reconcile:'+req.get('Idempotency-Key')+':'+item.id,{id:item.id},session)
  return items.length
}
admin.post('/integrations/google/sync',async (req,res)=>{
  res.json(await mutate(req,async (session)=>{
    const queued=await queueCalendar(req,session)
    await Audit.create([{actor:req.user.sub,action:'google.sync',metadata:{queued}}],{session})
    return {queued}
  }))
})
