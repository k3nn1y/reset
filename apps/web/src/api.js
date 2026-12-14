import { defineStore } from 'pinia'
import { ref } from 'vue'
import { timezone } from '@reset/contracts'
const root=import.meta.env.VITE_API_BASE || '/api/v1'
export const session=defineStore('session',()=>{
  const user=ref(null)
  const token=ref(null)
  let refreshing
  function set(data) { user.value=data?.user??null; token.value=data?.accessToken??null }
  async function restore() {
    refreshing ??= request('/auth/refresh',{method:'POST',publicOnly:true}).then(set).catch(()=>set(null)).finally(()=>{refreshing=null})
    await refreshing
  }
  return {user,token,set,restore}
})
const connectionMessage='Reset couldn’t reach the studio service. Please try again in a moment.'
const retryDelays=[250,500,1000]
export async function request(path,{method='GET',body,guest,key,publicOnly=false,signal,retried=false}={}) {
  const store=session()
  const headers={Accept:'application/json'}
  if (body!==undefined) headers['Content-Type']='application/json'
  if (store.token && !publicOnly) headers.Authorization='Bearer '+store.token
  if (guest) headers['X-Guest-Token']=guest
  if (!['GET','HEAD'].includes(method)) headers['Idempotency-Key']=key || crypto.randomUUID()
  const payload=body===undefined?undefined:JSON.stringify(body)
  const safeToRepeat=['GET','HEAD'].includes(method) || (method==='POST' && path==='/appointments/hold')
  let response,result
  for (let attempt=0;;attempt++) {
    signal?.throwIfAborted()
    try {
      response=await fetch(root+path,{method,headers,credentials:'include',body:payload,signal})
      result=await response.json().catch((error)=>{
        signal?.throwIfAborted()
        if (!(error instanceof SyntaxError)) throw error
        return null
      })
    } catch (error) {
      if (error.name==='AbortError' || signal?.aborted) throw error
      response=null
      result=null
    }
    const code=response?.status===503?result?.error?.code:null
    const retry=code==='api_not_listening' || (safeToRepeat && (!response || code==='api_connection_interrupted'))
    if (!retry || attempt===retryDelays.length) break
    await new Promise((resolve)=>setTimeout(resolve,retryDelays[attempt]))
  }
  if (!response) throw new Error(connectionMessage)
  if (response.status===401 && headers.Authorization && !retried) {
    await store.restore()
    if (store.token) return request(path,{method,body,guest,key:headers['Idempotency-Key'],signal,publicOnly:false,retried:true})
  }
  if (!response.ok || result===null) throw Object.assign(new Error(result?.error?.message || connectionMessage),{code:result?.error?.code,status:response.status})
  return result
}
export const formatDate=new Intl.DateTimeFormat('en-NG',{dateStyle:'full',timeStyle:'short',timeZone:timezone})
export const formatTime=new Intl.DateTimeFormat('en-NG',{timeStyle:'short',timeZone:timezone})
export const lagosDate=(date=new Date())=>new Intl.DateTimeFormat('sv-SE',{timeZone:timezone,dateStyle:'short'}).format(date)
export const labels={pending_payment:'Awaiting deposit',confirmed:'Confirmed',completed:'Completed',cancelled:'Cancelled',expired:'Hold expired',no_show:'No show',payment_review:'Payment under review'}
export function readFragment() {
  let token=''
  try { token=decodeURIComponent(location.hash.slice(1)) } catch { /* Ignore malformed fragments. */ }
  if (token) history.replaceState(history.state,'',location.pathname+location.search)
  return token
}
