<script setup>
import AppForm from '../components/AppForm.vue'
import AppButton from '../components/AppButton.vue'
defineOptions({name:'AccountPage'})
import { computed,onMounted,ref,watch } from 'vue'
import { useRoute,useRouter } from 'vue-router'
import { readFragment,request,session } from '../api.js'
import AppointmentCard from '../components/AppointmentCard.vue'
import BackButton from '../components/BackButton.vue'
const route=useRoute(),router=useRouter(),store=session()
const type=String(route.name)
const centeredForm=['Sign in','Create account'].includes(type)
const fields=ref({name:'',email:'',password:''}), busy=ref(false), error=ref(''), message=ref('')
const list=ref([]), single=ref(null), rules=ref(null), page=ref(1), total=ref(0)
const fragment=['Verify email','Reset password','Manage appointment'].includes(type)?readFragment():''
const guestKey=type==='Manage appointment'?'reset-guest:'+route.params.id:null
if (guestKey && fragment) sessionStorage.setItem(guestKey,fragment)
const token=fragment || (guestKey?sessionStorage.getItem(guestKey):'')
const upcoming=computed(()=>list.value.filter((item)=>Date.parse(item.start)>=Date.now() && ['confirmed','pending_payment'].includes(item.status)))
const history=computed(()=>list.value.filter((item)=>!upcoming.value.includes(item)))
const next=typeof route.query.next==='string' && /^\/(?!\/)[a-zA-Z0-9/?&=._-]*$/.test(route.query.next)?route.query.next:'/account'
async function run(task) {
  busy.value=true; error.value='';message.value=''
  try {await task()} catch(failure) {error.value=failure.message} finally {busy.value=false}
}
function fetchList() {
  return run(async()=>{
    if (!store.user) return
    const query=new URLSearchParams({page:page.value,...(route.query.appointment?{appointment:route.query.appointment}:{})})
    const result=await request('/me/appointments?'+query)
    list.value=result.items;total.value=result.total
    rules.value=await request('/policy')
  })
}
function manage() {
  return run(async()=>{
    if (!token) throw new Error('Open Manage this appointment from your booking confirmation. If you used a demo email, use the link shown in Reset.')
    ;[single.value,rules.value]=await Promise.all([request('/appointments/'+route.params.id,{guest:token}),request('/policy')])
  })
}
async function submit() {
  await run(async()=>{
    const {name,email,password}=fields.value
    if (type==='Sign in') {
      store.set(await request('/auth/login',{method:'POST',body:{email,password},publicOnly:true}))
      await router.push(next==='/account' && store.user.role==='admin'?'/admin':next)
    } else if(type==='Create account') {
      await request('/auth/register',{method:'POST',body:{name,email,password},publicOnly:true})
      message.value='Account created. You can sign in now. Verification links are available through the configured demo email tools.'
    } else if(type==='Forgot password') {
      await request('/auth/forgot-password',{method:'POST',body:{email}})
      message.value='If an account uses this email, a reset link was requested through the demo email provider.'
    } else if(type==='Reset password') {
      if(!token) throw new Error('Open the password reset link from your email.')
      await request('/auth/reset-password',{method:'POST',body:{token,password}})
      message.value='Password updated. You can sign in.'
    } else if(type==='Verify email') {
      if(!token) throw new Error('Open the verification link from your email.')
      await request('/auth/verify-email',{method:'POST',body:{token}})
      message.value='Email verified.'
      if (store.user) store.set({user:await request('/me'),accessToken:store.token})
    }
  })
}
function profile() {
  return run(async()=>{store.set({user:await request('/me',{method:'PATCH',body:{name:fields.value.name}}),accessToken:store.token});message.value='Profile saved.'})
}
function signout() {
  return run(async()=>{await request('/auth/logout',{method:'POST',publicOnly:true});store.set(null);await router.push('/login')})
}
function verification() {
  return run(async()=>{await request('/auth/resend-verification',{method:'POST'});message.value='Verification link requested.'})
}
function attach() {
  return run(async()=>{single.value=await request('/appointments/'+route.params.id+'/attach',{method:'POST',body:{},guest:token});await router.push('/account')})
}
function update(item) { list.value=list.value.map((entry)=>entry._id===item._id?item:entry) }
watch(()=>store.user?.id,(id)=>{if (id && type==='Your account') {fields.value.name=store.user.name;fetchList()}},{immediate:true})
watch(page,fetchList)
watch(()=>route.query.appointment,()=>{if(type==='Your account'){if(page.value===1) fetchList();else page.value=1}})
onMounted(()=>{if(type==='Manage appointment') manage()})
</script>
<template>
  <section class="wrap section interior" :class="{'auth-page':centeredForm}">
    <BackButton v-if="type==='Manage appointment'" :fallback="store.user?'/account':'/booking'" />
    <h1>{{type}}</h1>
    <p v-if="error" class="error" role="alert">{{error}}</p>
    <p v-if="message" class="notice" role="status">{{message}}</p>
    <template v-if="type==='Your account'">
      <template v-if="store.user">
        <div class="section-head"><p>{{store.user.email}} · {{store.user.verified?'Verified':'Verification needed'}}</p><button class="text-link" :disabled="busy" @click="signout">Sign out</button></div>
        <AppForm class="panel compact" @submit.prevent="profile"><h2>Profile</h2><label>Name<input v-model.trim="fields.name" required minlength="2" maxlength="100" autocomplete="name"></label><div class="actions"><AppButton small :disabled="busy" type="submit">Save profile</AppButton><button v-if="!store.user.verified" type="button" class="text-link" :disabled="busy" @click="verification">Resend verification link</button></div></AppForm>
        <p v-if="busy" role="status">Loading account information…</p>
        <RouterLink v-if="route.query.appointment" class="text-link" to="/account">View all appointments</RouterLink>
        <h2>Upcoming appointments</h2>
        <p v-if="!upcoming.length">No upcoming appointments on this page. <RouterLink class="text-link" to="/booking">Book a visit</RouterLink>.</p>
        <AppointmentCard v-for="item in upcoming" :key="item._id" :item="item" :rules="rules" @updated="update"/>
        <h2>Appointment history</h2><p v-if="!history.length">No past appointments on this page.</p>
        <AppointmentCard v-for="item in history" :key="item._id" :item="item" :rules="rules"/>
        <div v-if="total>25" class="actions"><button class="text-link" :disabled="busy || page<=1" @click="page--">Previous</button><span>Page {{page}}</span><button class="text-link" :disabled="busy || page*25>=total" @click="page++">Next</button></div>
      </template>
      <p v-else><RouterLink class="text-link" to="/login">Sign in</RouterLink> to view your account.</p>
    </template>
    <template v-else-if="type==='Manage appointment'">
      <p v-if="busy" role="status">Loading appointment…</p>
      <template v-if="single">
        <AppointmentCard :item="single" :guest="token" :rules="rules" @updated="single=$event"/>
        <AppButton small v-if="store.user?.verified && store.user.email===single.contact.email && !single.customer" :disabled="busy" @click="attach">Add to my account</AppButton>
        <p v-else-if="!single.customer">To add this booking to an account, sign in with the same verified email, then reopen this link.</p>
      </template>
      <button v-else-if="token && error" class="text-link" @click="manage">Retry appointment</button>
    </template>
    <AppForm v-else class="panel compact" :centered="centeredForm" @submit.prevent="submit">
      <p v-if="type==='Create account'">Use fictional details when trying the demo. Passwords need at least 12 characters.</p>
      <label v-if="type==='Create account'">Name<input v-model.trim="fields.name" autocomplete="name" minlength="2" maxlength="100" required></label>
      <label v-if="['Sign in','Create account','Forgot password'].includes(type)">Email<input v-model.trim="fields.email" type="email" autocomplete="email" maxlength="254" required></label>
      <label v-if="['Sign in','Create account','Reset password'].includes(type)">Password<input v-model="fields.password" type="password" :autocomplete="type==='Sign in'?'current-password':'new-password'" minlength="12" maxlength="72" required></label>
      <AppButton :disabled="busy" type="submit">{{busy?'Please wait…':type==='Forgot password'?'Send reset link':type}}</AppButton>
      <p v-if="type==='Sign in'"><RouterLink class="text-link" to="/signup">Create account</RouterLink> · <RouterLink class="text-link" to="/forgot-password">Forgot password</RouterLink></p>
      <p v-else-if="message || ['Create account','Forgot password'].includes(type)"><RouterLink class="text-link" to="/login">Go to sign in</RouterLink></p>
    </AppForm>
  </section>
</template>
