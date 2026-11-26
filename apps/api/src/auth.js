import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { ActionToken, Token, User } from './models.js'
import { config } from './config.js'
import { digest, enqueue, hours, problem, seal, secret, transaction } from './core.js'
export const email = z.email().max(254).transform((value)=>value.toLowerCase())
export const name = z.string().trim().min(2).max(100)
const password = z.string().min(12).refine((value)=>Buffer.byteLength(value)<=72)
export const objectId = z.string().regex(/^[a-f0-9]{24}$/i)
export function parse(schema,value) {
  const result = schema.safeParse(value)
  if (!result.success) throw problem(400,'invalid_input',result.error.issues.map((issue)=>[issue.path.join('.'),issue.message].filter(Boolean).join(' ')).join('; '))
  return result.data
}
export const userView = ({id,email,name,role,verified})=>({id,email,name,role,verified})
const unauthorized = ()=>problem(401,'unauthorized','Sign in to continue.')
export async function sessionUser(req,_res,next) {
  const value = req.get('Authorization')
  if (value) {
    try { req.user = jwt.verify(value.replace(/^Bearer /,''),config.jwt,{algorithms:['HS256'],issuer:'reset'}); }
    catch { throw unauthorized() }
    const current = await User.findById(req.user.sub)
    if (!current || !await Token.exists({user:current.id,family:req.user.family,revokedAt:null,expiresAt:{$gt:new Date()}})) throw unauthorized()
    req.user = {...req.user,...userView(current)}
  }
  next()
}
export function requireUser(req,_res,next) {
  if (!req.user) throw unauthorized()
  next()
}
export function requireAdmin(req,_res,next) {
  if (req.user?.role!=='admin') throw problem(403,'admin_required','Administrator access required.')
  next()
}
export function requireAdminWrites(req,_res,next) {
  if (!config.adminWrites) throw problem(403,'read_only','This demo administrator is read-only.')
  next()
}
const cookie = {httpOnly:true,secure:config.secure,sameSite:'strict',path:'/api/v1/auth'}
async function issue(user,family,session=null) {
  const raw = secret()
  await Token.create([{hash:digest(raw),user:user.id,family,expiresAt:new Date(Date.now()+hours(24*14))}],{session})
  return raw
}
function reply(res,user,family,raw) {
  res.cookie('reset_refresh',raw,{...cookie,maxAge:hours(24*14)})
  return res.json({accessToken:jwt.sign({sub:user.id,family},config.jwt,{expiresIn:'10m',issuer:'reset'}),user:userView(user)})
}
function cookieOrigin(req,_res,next) {
  if (req.get('Origin')!==config.origin) throw problem(403,'invalid_origin','Request origin is not allowed.')
  next()
}
export async function actionToken(user,purpose,session) {
  const raw = secret()
  await ActionToken.deleteMany({user:user.id,purpose},{session})
  await ActionToken.create([{hash:digest(raw),user:user.id,purpose,expiresAt:new Date(Date.now()+hours(purpose==='reset'?1:24))}],{session})
  await enqueue(purpose,purpose+':'+digest(raw),{id:user.id,token:seal(raw)},session)
}
const credentials = z.object({email,password})
const auth = Router()
const dummyHash = bcrypt.hashSync('reset-timing-placeholder',12)
auth.use(rateLimit({windowMs:minutes(15),limit:35,handler:(_req,_res,next)=>next(problem(429,'rate_limited','Try again later.'))}))
function minutes(n) { return n*60_000 }
auth.post('/register',cookieOrigin,async (req,res)=>{
  const input = parse(credentials.extend({name}),req.body)
  const hashed = await bcrypt.hash(input.password,12)
  await transaction(async (session)=>{
    if (await User.exists({email:input.email}).session(session)) throw problem(409,'email_exists','An account already uses that email.')
    const [user] = await User.create([{...input,password:hashed}],{session})
    await actionToken(user,'verification',session)
  })
  res.status(201).json({created:true})
})
auth.post('/login',cookieOrigin,async (req,res)=>{
  const input = parse(credentials,req.body)
  const user = await User.findOne({email:input.email}).select('+password')
  const matches = await bcrypt.compare(input.password,user?.password ?? dummyHash)
  if (!user || !matches) throw problem(401,'invalid_credentials','Email or password is incorrect.')
  const family = randomUUID()
  reply(res,user,family,await issue(user,family))
})
auth.post('/refresh',cookieOrigin,async (req,res)=>{
  if (!req.cookies.reset_refresh) throw unauthorized()
  const result = await transaction(async (session)=>{
    const token = await Token.findOne({hash:digest(req.cookies.reset_refresh)}).session(session)
    if (!token || token.expiresAt<=new Date()) return null
    if (token.revokedAt) {
      await Token.updateMany({family:token.family,revokedAt:null},{$set:{revokedAt:new Date()}},{session})
      return null
    }
    const user = await User.findById(token.user).session(session)
    if (!user) return null
    token.revokedAt = new Date()
    await token.save({session})
    return {user,family:token.family,raw:await issue(user,token.family,session)}
  })
  if (!result) { res.clearCookie('reset_refresh',cookie); throw unauthorized() }
  reply(res,result.user,result.family,result.raw)
})
auth.post('/logout',cookieOrigin,async (req,res)=>{
  const raw = req.cookies.reset_refresh
  const token = raw && await Token.findOne({hash:digest(raw)})
  if (token) await Token.updateMany({family:token.family,revokedAt:null},{$set:{revokedAt:new Date()}})
  res.clearCookie('reset_refresh',cookie).json({signedOut:true})
})
auth.post('/forgot-password',async (req,res)=>{
  const input = parse(z.object({email}),req.body)
  await transaction(async (session)=>{
    const user = await User.findOne({email:input.email}).session(session)
    if (user) await actionToken(user,'reset',session)
  })
  res.json({accepted:true})
})
auth.post('/resend-verification',requireUser,async (req,res)=>{
  await transaction(async (session)=>{
    const user = await User.findById(req.user.sub).session(session)
    if (!user.verified) await actionToken(user,'verification',session)
  })
  res.json({accepted:true})
})
for (const [path,purpose,schema] of [
  ['verify-email','verification',z.object({token:z.string().min(32).max(128)})],
  ['reset-password','reset',z.object({token:z.string().min(32).max(128),password})]
]) {
  auth.post('/'+path,async (req,res)=>{
    const input = parse(schema,req.body)
    const hashed = input.password ? await bcrypt.hash(input.password,12) : null
    await transaction(async (session)=>{
      const token = await ActionToken.findOneAndDelete({hash:digest(input.token),purpose,expiresAt:{$gt:new Date()}},{session})
      if (!token) throw problem(400,'invalid_token','This link is invalid or has expired.')
      await User.updateOne({_id:token.user},{$set:hashed?{password:hashed}:{verified:true}},{session})
      if (hashed) await Token.updateMany({user:token.user,revokedAt:null},{$set:{revokedAt:new Date()}},{session})
    })
    res.json({accepted:true})
  })
}
export { auth }
