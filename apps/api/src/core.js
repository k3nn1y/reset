import mongoose from 'mongoose'
import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { config } from './config.js'
import { Idempotency, Job, Settings } from './models.js'
export const minutes = (n) => n * 60_000
export const hours = (n) => minutes(60*n)
export const digest = (text) => createHash('sha256').update(text).digest('hex')
export const secret = () => randomBytes(32).toString('base64url')
export function problem(status,code,message) {
  return Object.assign(new Error(message),{status,code})
}
export const conflict = () => problem(409,'slot_unavailable','That time is no longer available.')
export function seal(value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',config.encryption,iv)
  return Buffer.concat([iv,cipher.update(value),cipher.final(),cipher.getAuthTag()]).toString('base64url')
}
export function unseal(value) {
  const data = Buffer.from(value,'base64url')
  if (data.length<28) throw new Error('Invalid encrypted payload')
  const decipher = createDecipheriv('aes-256-gcm',config.encryption,data.subarray(0,12),{authTagLength:16})
  decipher.setAuthTag(data.subarray(-16))
  return Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString()
}
export async function transaction(run) {
  for (let attempt=0; attempt<5; attempt++) {
    const session = await mongoose.startSession()
    session.startTransaction()
    try {
      const result = await run(session)
      for (let commitAttempt=0; ; commitAttempt++) {
        try { await session.commitTransaction(); return result }
        catch (error) {
          if (commitAttempt>=4 || !error.hasErrorLabel?.('UnknownTransactionCommitResult')) throw error
        }
      }
    } catch (error) {
      if (session.inTransaction()) await session.abortTransaction()
      if (attempt===4 || (error.code!==11000 && !error.hasErrorLabel?.('TransientTransactionError'))) throw error
      await new Promise((resolve)=>setTimeout(resolve,10*(attempt+1)))
    } finally {
      await session.endSession()
    }
  }
}
export function enqueue(type,key,payload,session=null,nextRun=new Date()) {
  return Job.updateOne({key},{$setOnInsert:{type,key,payload,nextRun}},{upsert:true,session})
}
export const defaults = {leadHours:2,horizonDays:30,changeHours:24,refundPolicy:'Changes are free with at least 24 hours’ notice. Late changes require studio review. Deposit refunds are reviewed under this provisional demo policy.'}
export async function policy(session=null) {
  const saved = await Settings.findOne({key:'booking'}).session(session).lean()
  return saved ? {...defaults,...saved} : defaults
}
export async function mutate(req, operation) {
  const key = req.get('Idempotency-Key')
  if (!key || !/^[A-Za-z0-9_-]{12,100}$/.test(key)) throw problem(400,'idempotency_required','Supply an Idempotency-Key for this action.')
  const scope = [req.method,req.baseUrl,req.path,req.user?.sub || digest(req.get('X-Guest-Token') || 'guest')].join(':')
  const hash = digest(JSON.stringify(req.body ?? {}))
  return transaction(async (session)=>{
    const prior = await Idempotency.findOne({scope,key}).session(session)
    if (prior && prior.expiresAt > new Date()) {
      if (prior.hash!==hash) throw problem(409,'idempotency_mismatch','This key was already used with different details.')
      return JSON.parse(unseal(prior.result))
    }
    if (prior) await prior.deleteOne({session})
    const result = await operation(session)
    await Idempotency.create([{scope,key,hash,result:seal(JSON.stringify(result)),expiresAt:new Date(Date.now()+hours(24))}],{session})
    return result
  })
}
