import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import { randomUUID } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { config } from './config.js'
import { Appointment, Category, Service, Specialist, User, Payment } from './models.js'
import { auth, email, name, objectId, parse, requireUser, sessionUser, userView } from './auth.js'
import { admin, bookingSchema, list, targetSchema } from './admin.js'
import { appointmentView, attachGuest, availability, changeBooking, createBooking, owned, rescheduleAvailability } from './booking.js'
import { enqueue, mutate, policy, problem, seal } from './core.js'
import { payments } from './payments.js'
import { notifications } from './notifications.js'
export const app=express()
app.disable('x-powered-by')
app.use((req,res,next)=>{
  req.id=randomUUID()
  res.set('X-Request-Id',req.id)
  if (process.env.NODE_ENV!=='test') res.on('finish',()=>console.log(JSON.stringify({requestId:req.id,method:req.method,status:res.statusCode})))
  next()
})
app.use(helmet())
app.use(cors({origin:config.origin,credentials:true}))
app.use((req,res,next)=>{
  if (req.get('Origin') && req.get('Origin')!==config.origin) throw problem(403,'invalid_origin','Request origin is not allowed.')
  res.set('Cache-Control','no-store')
  next()
})
app.use(rateLimit({windowMs:60_000,limit:180,handler:(_req,_res,next)=>next(problem(429,'rate_limited','Try again later.'))}))
app.use(express.json({limit:'64kb',verify:(req,_res,buffer)=>{if(req.path==='/api/v1/webhooks/paystack') req.rawBody=buffer}}))
app.use(cookieParser())
const api=express.Router()
app.use('/api/v1',api)
api.get('/health',(_req,res)=>res.json({ok:true}))
const demoContact=z.object({
  email:email.refine((value)=>value.endsWith('.test'),'Use a fictional email address ending in .test.'),
  message:z.string().trim().min(1).max(1000)
})
const contactLimit=rateLimit({
  windowMs:15*60_000,
  limit:6,
  handler:(_req,_res,next)=>next(problem(429,'rate_limited','Too many demo messages. Try again later.'))
})
api.post('/contact',contactLimit,async (req,res)=>{
  req.body=parse(demoContact,req.body)
  const result=await mutate(req,async (session)=>{
    if (config.secure && !config.resend) return {status:'simulated'}
    await enqueue('contact','contact:'+randomUUID(),{submission:seal(JSON.stringify(req.body))},session)
    return {status:'queued'}
  })
  res.status(result.status==='queued'?202:200).json(result)
})
api.use(sessionUser)
api.use('/auth',auth)
api.use('/notifications',notifications)
api.get('/categories',async (_req,res)=>res.json(await Category.find({active:true}).sort({createdAt:1}).lean()))
api.get('/services',async (req,res)=>{
  const category=parse(z.string().max(120).optional(),req.query.category)
  const groups=await Category.find({active:true,...(category?{slug:category}:{})}).lean()
  res.json(await Service.find({active:true,category:{$in:groups.map((item)=>item._id)}}).sort({createdAt:1,_id:1}).lean())
})
api.get('/services/:slug',async (req,res)=>{
  const service=await Service.findOne({slug:req.params.slug,active:true}).lean()
  if (!service || !await Category.exists({_id:service.category,active:true})) throw problem(404,'not_found','Service not found.')
  res.json(service)
})
api.get('/specialists',async (_req,res)=>res.json(await Specialist.find({active:true}).sort({createdAt:1}).lean()))
api.get('/policy',async (_req,res)=>{
  const {leadHours,horizonDays,changeHours,refundPolicy}=await policy()
  res.json({leadHours,horizonDays,changeHours,refundPolicy,paymentMode:config.paystack?'paystack':'mock'})
})
api.get('/availability',async (req,res)=>{
  const {appointmentId,studio,...query}=parse(z.object({serviceId:objectId,specialistId:objectId.optional(),date:z.iso.date(),appointmentId:objectId.optional(),studio:z.literal('true').optional()}),req.query)
  const admin=req.user?.role==='admin' && config.adminWrites
  if (appointmentId) return res.json(await rescheduleAvailability(await owned(appointmentId,req,null,admin && Boolean(studio)),query,admin && Boolean(studio)))
  res.json(await availability(query,admin && Boolean(studio)))
})
api.get('/me',requireUser,async (req,res)=>res.json(userView(req.user)))
api.patch('/me',requireUser,async (req,res)=>{
  req.body=parse(z.object({name}),req.body)
  res.json(await mutate(req,async (session)=>userView(await User.findByIdAndUpdate(req.user.sub,{$set:req.body},{session,returnDocument:'after',runValidators:true}))))
})
api.get('/me/appointments',requireUser,async (req,res)=>{
  const filter={customer:req.user.sub,...(req.query.appointment?{_id:parse(objectId,req.query.appointment)}:{})}
  const result=await list(Appointment,req.query,filter)
  const refunds=await Payment.find({
    appointment:{$in:result.items.map((item)=>item._id)},status:{$in:['refund_pending','refunded']}
  },'appointment status').lean()
  const statusByAppointment=new Map(refunds.map((payment)=>[String(payment.appointment),payment.status]))
  res.json({...result,items:result.items.map((item)=>({...appointmentView(item),paymentStatus:statusByAppointment.get(String(item._id))}))})
})
api.post('/appointments/hold',async (req,res)=>{
  req.body=parse(bookingSchema,req.body)
  if (req.user && req.user.email!==req.body.contact.email) throw problem(400,'contact_email','Use your account email for appointments.')
  res.status(201).json(await mutate(req,(session)=>createBooking(req.body,req.user,session)))
})
api.get('/appointments/:id',async (req,res)=>res.json(appointmentView(await owned(parse(objectId,req.params.id),req))))
api.post('/appointments/:id/attach',requireUser,async (req,res)=>{
  parse(objectId,req.params.id)
  res.json(await mutate(req,(session)=>attachGuest(req,session)))
})
for (const kind of ['cancel','reschedule']) api.post('/appointments/:id/'+kind,async (req,res)=>{
  parse(objectId,req.params.id)
  req.body=parse(kind==='reschedule'?targetSchema:z.object({}),req.body??{})
  res.json(await mutate(req,(session)=>changeBooking(req,session,kind)))
})
api.use(payments)
api.use('/admin',admin)
app.use((_req,_res,next)=>next(problem(404,'not_found','Endpoint not found.')))
app.use((error,req,res,_next)=>{
  const status=error.code===11000?409:error.status||500
  const code=error.code===11000?'duplicate':typeof error.code==='string' && status<500?error.code:status>=500?'server_error':'invalid_request'
  if (status>=500) console.error(JSON.stringify({requestId:req.id,name:error.name,status}))
  res.status(status).json({error:{code,message:status>=500?(status===502?'A provider is temporarily unavailable.':'Something went wrong.'):error.code===11000?'This record already exists.':status===400&&error.type?'Invalid JSON request.':error.message,requestId:req.id}})
})
