import mongoose from 'mongoose'
const { Schema } = mongoose
export const oid = Schema.Types.ObjectId
const integer = (min) => ({type:Number,min,validate:Number.isInteger,required:true})
function model(name, fields, indexes = []) {
  const schema = new Schema(fields,{timestamps:true,strict:'throw'})
  for (const [keys, options] of indexes) schema.index(keys, options)
  return mongoose.model(name,schema)
}
export const User = model('User',{email:{type:String,required:true,lowercase:true,trim:true,unique:true},name:{type:String,required:true},password:{type:String,required:true,select:false},role:{type:String,enum:['customer','admin'],default:'customer'},verified:{type:Boolean,default:false}})
export const Token = model('RefreshToken',{hash:{type:String,unique:true},user:oid,family:{type:String,index:true},expiresAt:Date,revokedAt:Date},[[{expiresAt:1},{expireAfterSeconds:0}]])
export const ActionToken = model('ActionToken',{hash:{type:String,unique:true},user:oid,purpose:String,expiresAt:Date},[[{expiresAt:1},{expireAfterSeconds:0}]])
export const Category = model('Category',{name:String,slug:{type:String,unique:true},active:{type:Boolean,default:true}})
export const Service = model('Service',{name:String,slug:{type:String,unique:true},category:oid,description:String,priceKobo:integer(1),durationMinutes:{...integer(15),max:660,validate:(n)=>Number.isInteger(n)&&n%15===0},active:{type:Boolean,default:true}})
export const Specialist = model('Specialist',{name:String,slug:{type:String,unique:true},bio:String,services:[oid],active:{type:Boolean,default:true}})
const hours = new Schema({start:String,end:String},{_id:false})
export const Schedule = model('Schedule',{specialist:{type:oid,unique:true},weekly:[{_id:false,day:Number,hours:[hours],breaks:[hours]}],exceptions:[{_id:false,date:String,hours:[hours],breaks:[hours]}]})
export const Appointment = model('Appointment',{
  customer:{type:oid,index:true},contact:{name:String,email:String},specialist:oid,service:oid,
  snapshot:{name:String,priceKobo:Number,depositKobo:Number,durationMinutes:Number},
  start:Date,end:Date,status:{type:String,enum:['pending_payment','confirmed','completed','cancelled','expired','no_show','payment_review'],index:true},
  holdExpiresAt:Date,guestHash:String,guestExpiresAt:Date,calendarEventId:String,calendarId:String,calendarStatus:String,
  balancePaidAt:Date,version:{type:Number,default:0}
},[[{specialist:1,start:1},{}],[{status:1,holdExpiresAt:1},{}]])
export const Lock = model('SlotLock',{specialistId:oid,slotStart:Date,appointmentId:{type:oid,index:true},expiresAt:Date},[[{specialistId:1,slotStart:1},{unique:true}]])
export const Payment = model('Payment',{appointment:{type:oid,unique:true},reference:{type:String,unique:true},amountKobo:integer(1),currency:{type:String,enum:['NGN']},provider:{type:String,enum:['mock','paystack','studio']},status:{type:String,enum:['pending','paid','failed','abandoned','refund_pending','refunded','review']},checkoutUrl:String,checkoutLeaseUntil:Date,providerTransactionId:String,refundId:String,refundReason:String})
export const Job = model('Job',{type:String,key:{type:String,unique:true},payload:Schema.Types.Mixed,state:{type:String,enum:['queued','running','done','failed'],default:'queued'},attempts:{type:Number,default:0},nextRun:{type:Date,default:Date.now},leaseUntil:Date,leaseId:String,emailStatus:{type:String,enum:['captured','accepted','suppressed']},emailProviderId:String},[[{state:1,nextRun:1,leaseUntil:1},{}]])
export const Integration = model('Integration',{provider:{type:String,unique:true},credentials:String,calendarId:String,connectedAt:Date,needsReconnect:Boolean})
export const Audit = model('AuditLog',{actor:oid,action:String,entity:oid,metadata:Schema.Types.Mixed})
export const Settings = model('Setting',{key:{type:String,unique:true},leadHours:Number,horizonDays:Number,changeHours:Number,refundPolicy:String})
export const Idempotency = model('IdempotencyKey',{scope:String,key:String,hash:String,result:Schema.Types.Mixed,expiresAt:Date},[[{scope:1,key:1},{unique:true}],[{expiresAt:1},{expireAfterSeconds:0}]])
export async function connect(uri) {
  await mongoose.connect(uri)
  await Promise.all(Object.values(mongoose.models).map((entry)=>entry.init()))
  const hello = await mongoose.connection.db.admin().command({hello:1})
  if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('Reset requires a MongoDB replica set')
}

export const Notice = model('Notification',{
  recipient:{type:oid,required:true},key:{type:String,required:true},type:String,title:String,
  link:String,appointment:oid,readAt:{type:Date,default:null}
},[[{recipient:1,key:1},{unique:true}],[{recipient:1,readAt:1,createdAt:-1,_id:-1},{}],[{recipient:1,createdAt:-1,_id:-1},{}]])
