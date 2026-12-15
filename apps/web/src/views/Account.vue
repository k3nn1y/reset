<script setup>
import PasswordField from '../components/PasswordField.vue'
import AppForm from '../components/AppForm.vue'
import AppButton from '../components/AppButton.vue'
import AppModal from '../components/AppModal.vue'
defineOptions({name:'AccountPage'})
import { computed,onMounted,ref,watch } from 'vue'
import { useRoute,useRouter } from 'vue-router'
import { readFragment,request,session } from '../api.js'
import AppointmentCard from '../components/AppointmentCard.vue'
import BackButton from '../components/BackButton.vue'
const route=useRoute(),router=useRouter(),store=session()
const type=String(route.name)
const centeredForm=['Sign in','Create account','Forgot password','Reset password'].includes(type)
const emailFromRegistration=window.history.state?.registeredEmail
const registeredEmail=type==='Sign in' && typeof emailFromRegistration==='string'?emailFromRegistration:''
const fields=ref({name:'',email:registeredEmail,password:''}), busy=ref(false), error=ref('')
const message=ref(registeredEmail?'Account created. Sign in with your new password.':'')
const profileOpen=ref(false)
const list=ref([]), single=ref(null), rules=ref(null), page=ref(1), total=ref(0)
const fragment=['Verify email','Reset password','Manage appointment'].includes(type)?readFragment():''
const guestKey=type==='Manage appointment'?'reset-guest:'+route.params.id:null
if (guestKey && fragment) sessionStorage.setItem(guestKey,fragment)
const token=fragment || (guestKey?sessionStorage.getItem(guestKey):'')
const resetToken=ref(type==='Reset password'?(fragment || window.history.state?.passwordResetToken || ''):'')
function saveResetToken(value) {
  resetToken.value=value
  window.history.replaceState({...window.history.state,passwordResetToken:value || null},'')
}
if (type==='Reset password') {
  if (fragment) saveResetToken(fragment)
  watch(()=>route.hash,()=>{
    if (route.name!==type) return
    const newToken=readFragment()
    if (newToken) {
      saveResetToken(newToken)
      error.value=''
      message.value=''
    }
  })
}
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
      await router.replace({path:'/login',query:next==='/account'?{}:{next},state:{registeredEmail:email}})
    } else if(type==='Forgot password') {
      await request('/auth/forgot-password',{method:'POST',body:{email}})
      message.value='If an account uses this email, a reset link was requested through the demo email provider.'
    } else if(type==='Reset password') {
      if (!resetToken.value) return
      try {
        await request('/auth/reset-password',{method:'POST',body:{token:resetToken.value,password}})
      } catch (failure) {
        if (failure.code==='invalid_token') saveResetToken('')
        throw failure
      }
      saveResetToken('')
      fields.value.password=''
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
  <section class="wrap section interior" :class="{'auth-page':centeredForm,'account-page':type==='Your account'}">
    <BackButton v-if="type==='Manage appointment'" :fallback="store.user?'/account':'/booking'" />
    <header v-if="type==='Your account'" class="account-header">
      <h1>{{type}}</h1>
      <div v-if="store.user" class="actions">
        <AppButton to="/booking">Book a visit</AppButton>
        <button type="button" class="account-profile-button" aria-label="Open profile" aria-haspopup="dialog" @click="profileOpen=true">
          <span class="account-profile-icon" aria-hidden="true"></span>
        </button>
      </div>
    </header>
    <h1 v-else>{{type}}</h1>
    <p v-if="error && !profileOpen" class="error" role="alert">{{error}}</p>
    <p v-if="message && !profileOpen" class="notice" role="status">{{message}}</p>
    <template v-if="type==='Your account'">
      <template v-if="store.user">
        <div class="account-visits">
            <RouterLink v-if="route.query.appointment" class="text-link" to="/account">View all appointments</RouterLink>
            <p v-if="busy" role="status">Working…</p>
            <section class="account-appointments" aria-labelledby="upcoming-heading">
              <h2 id="upcoming-heading">Upcoming appointments</h2>
              <p v-if="!busy && !upcoming.length" class="panel account-empty">No upcoming appointments on this page.</p>
              <AppointmentCard v-for="item in upcoming" :key="item._id" :item="item" :rules="rules" @updated="update"/>
            </section>
            <section class="account-appointments" aria-labelledby="history-heading">
              <h2 id="history-heading">Appointment history</h2>
              <p v-if="!busy && !history.length" class="panel account-empty">No past appointments on this page.</p>
              <AppointmentCard v-for="item in history" :key="item._id" :item="item" :rules="rules"/>
            </section>
            <div v-if="total>25" class="actions">
              <button type="button" class="text-link" :disabled="busy || page<=1" @click="page--">Previous</button>
              <span>Page {{page}}</span>
              <button type="button" class="text-link" :disabled="busy || page*25>=total" @click="page++">Next</button>
            </div>
        </div>
        <AppModal v-if="profileOpen" title="Profile" @request-close="!busy && (profileOpen=false)">
          <div class="account-email">
            <p>{{store.user.email}}</p>
            <p>{{store.user.verified?'Email verified':'Email verification needed'}}</p>
            <button v-if="!store.user.verified" type="button" class="text-link" :disabled="busy" @click="verification">Resend verification link</button>
          </div>
          <AppForm id="account-profile-form" class="account-profile-form" @submit.prevent="profile">
            <label>Name<input v-model.trim="fields.name" required minlength="2" maxlength="100" autocomplete="name"></label>
          </AppForm>
          <p v-if="error" class="error" role="alert">{{error}}</p>
          <p v-if="message" class="notice" role="status">{{message}}</p>
          <button type="button" class="text-link" :disabled="busy" @click="signout">Sign out</button>
          <template #actions>
            <AppButton variant="text" :disabled="busy" @click="profileOpen=false">Close</AppButton>
            <AppButton small type="submit" form="account-profile-form" :disabled="busy">Save profile</AppButton>
          </template>
        </AppModal>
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
    <div v-else-if="type==='Reset password' && !resetToken" class="panel compact">
      <RouterLink v-if="message" class="text-link" to="/login">Go to sign in</RouterLink>
      <template v-else>
        <p v-if="!error">Open the password reset link from your email to continue.</p>
        <RouterLink class="text-link" to="/forgot-password">Request a new reset link</RouterLink>
      </template>
    </div>
    <AppForm v-else class="panel compact" :centered="centeredForm" @submit.prevent="submit">
      <p v-if="type==='Create account'">Use fictional details when trying the demo. Passwords need at least 12 characters.</p>
      <label v-if="type==='Create account'">Name<input v-model.trim="fields.name" autocomplete="name" minlength="2" maxlength="100" required></label>
      <label v-if="['Sign in','Create account','Forgot password'].includes(type)">Email<input v-model.trim="fields.email" type="email" autocomplete="email" maxlength="254" required></label>
      <PasswordField v-if="['Sign in','Create account','Reset password'].includes(type)" v-model="fields.password" :autocomplete="type==='Sign in'?'current-password':'new-password'" minlength="12" maxlength="72" required />
      <AppButton :disabled="busy" type="submit">{{busy?'Please wait…':type==='Forgot password'?'Send reset link':type}}</AppButton>
      <p v-if="type==='Sign in'"><RouterLink class="text-link" to="/signup">Create account</RouterLink> · <RouterLink class="text-link" to="/forgot-password">Forgot password</RouterLink></p>
      <p v-else-if="message || ['Create account','Forgot password'].includes(type)"><RouterLink class="text-link" to="/login">Go to sign in</RouterLink></p>
    </AppForm>
  </section>
</template>
