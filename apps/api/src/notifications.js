import { Router } from 'express'
import { z } from 'zod'
import { Notice, User } from './models.js'
import { objectId, parse, requireUser } from './auth.js'
import { problem } from './core.js'

const bookingMessages={
  confirmation:['Appointment confirmed','New confirmed booking'],
  reschedule:['Appointment rescheduled','Booking rescheduled'],
  cancellation:['Appointment cancelled','Booking cancelled'],
  deposit:['Deposit confirmed','Deposit paid'],
  'payment-failed':['Deposit declined','Payment declined'],
  'payment-abandoned':['Checkout cancelled','Checkout abandoned'],
  'payment-review':['Deposit needs review','Payment needs review'],
  'refund-pending':['Refund pending','Refund queued'],
  refund:['Refund confirmed','Refund processed'],
  reminder:['Upcoming appointment']
}

async function write(recipient,type,key,title,link,appointment,session) {
  await Notice.updateOne({recipient,key},{$setOnInsert:{recipient,key,type,title,link,appointment}},{upsert:true,session})
}

export async function adminNotice(type,key,title,link,session=null,appointment=null) {
  const admins=await User.find({role:'admin'},'_id').session(session).lean()
  for (const admin of admins) await write(admin._id,type,key,title,link,appointment,session)
}
export async function bookingNotice(appointment,type,key,session=null) {
  const [customerTitle,adminTitle]=bookingMessages[type]
  const id=appointment.id
  const dedupe=type+':'+key
  if (appointment.customer) {
    await write(appointment.customer,type,dedupe,customerTitle,'/account?appointment='+id,id,session)
  }
  if (adminTitle) await adminNotice(type,dedupe,adminTitle,'/admin/appointments?appointment='+id,session,id)
}

export const notifications=Router()
notifications.use(requireUser)
const listQuery=z.object({
  page:z.coerce.number().int().min(1).max(10000).default(1),
  limit:z.coerce.number().int().min(1).max(50).default(15),
  unread:z.enum(['true','false']).optional()
})
notifications.get('/',async (req,res)=>{
  const {page,limit,unread}=parse(listQuery,req.query)
  const owner={recipient:req.user.sub}
  const filter={...owner,...(unread==='true'?{readAt:null}:{})}
  const [items,total,unreadCount]=await Promise.all([
    Notice.find(filter,'type title link readAt createdAt').sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).lean(),
    Notice.countDocuments(filter),Notice.countDocuments({...owner,readAt:null})
  ])
  res.json({items,page,limit,total,unreadCount})
})
notifications.post('/read-all',async (req,res)=>{
  await Notice.updateMany({recipient:req.user.sub,readAt:null},{$set:{readAt:new Date()}})
  res.json({ok:true})
})
notifications.post('/:id/read',async (req,res)=>{
  const _id=parse(objectId,req.params.id)
  const filter={_id,recipient:req.user.sub}
  const result=await Notice.updateOne({...filter,readAt:null},{$set:{readAt:new Date()}})
  if (!result.matchedCount && !await Notice.exists(filter)) throw problem(404,'not_found','Notification not found.')
  res.json({ok:true})
})
