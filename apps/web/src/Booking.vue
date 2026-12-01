<script setup>
defineOptions({name:'BookingPage'})
import { computed,onMounted,onUnmounted,ref,watch } from 'vue'
import { useRoute } from 'vue-router'
import BackButton from './BackButton.vue'
import { depositRate,money } from '@reset/contracts'
import { formatDate,formatTime,labels,lagosDate,request,session } from './api.js'
const route=useRoute()
const store=session()
const services=ref([]), people=ref([]), rules=ref(null)
const serviceId=ref(''), specialistId=ref(''), date=ref(lagosDate()), choice=ref(null)
const times=ref([]), contact=ref({name:'',email:''}), appointment=ref(null), checkout=ref(null)
const paymentStatus=ref(null), checkingPayment=ref(false)
const busy=ref(false), looking=ref(false), error=ref(''), slotError=ref(''), now=ref(Date.now()), fetched=ref(false)
const service=computed(()=>services.value.find((entry)=>entry._id===serviceId.value))
const eligible=computed(()=>people.value.filter((entry)=>entry.services.includes(serviceId.value)))
const remaining=computed(()=>Math.max(0,Math.ceil((Date.parse(appointment.value?.holdExpiresAt)-now.value)/1000)))
const countdown=computed(()=>Math.floor(remaining.value/60)+':'+String(remaining.value%60).padStart(2,'0'))
const locked=computed(()=>appointment.value?.status==='pending_payment' && remaining.value>0)
const latest=computed(()=>lagosDate(new Date(Date.now()+(rules.value?.horizonDays??30)*86_400_000)))
const price=computed(()=>appointment.value?.snapshot.priceKobo ?? service.value?.priceKobo ?? 0)
const deposit=computed(()=>appointment.value?.snapshot.depositKobo ?? Math.round(price.value*depositRate/100))
let guest, ticker, poller, controller, holdKey, paymentKey, paymentPoll=0, disposed=false
function fill(user) { if (user) contact.value={name:user.name,email:user.email} }
watch(()=>store.user,fill,{immediate:true})
watch(serviceId,()=>{if (!eligible.value.some((entry)=>entry._id===specialistId.value)) specialistId.value=''})
watch([serviceId,specialistId,date],loadTimes)
async function load() {
  await run(async ()=>{
    [services.value,people.value,rules.value]=await Promise.all([request('/services'),request('/specialists'),request('/policy')])
    serviceId.value=services.value.find((entry)=>entry.slug===route.query.service)?._id || (route.query.specialist?people.value.find((person)=>person._id===route.query.specialist)?.services.find((id)=>services.value.some((entry)=>entry._id===id)):'') || ''
    specialistId.value=eligible.value.some((entry)=>entry._id===route.query.specialist)?route.query.specialist:''
    restorePayment()
  })
}
async function loadTimes() {
  controller?.abort()
  const current=new AbortController()
  controller=current
  choice.value=null
  times.value=[]
  slotError.value=''
  fetched.value=false
  looking.value=false
  holdKey=null
  if (!serviceId.value || !date.value) return
  looking.value=true
  try {
    const query=new URLSearchParams({serviceId:serviceId.value,date:date.value,...(specialistId.value?{specialistId:specialistId.value}:{})})
    times.value=await request('/availability?'+query,{signal:current.signal})
    fetched.value=true
  } catch (failure) { if (failure.name!=='AbortError') slotError.value=failure.message }
  finally { if(current===controller) looking.value=false }
}
async function run(task) {
  busy.value=true
  error.value=''
  try { await task() }
  catch(failure) { error.value=failure.message }
  finally { busy.value=false }
}
function hold() {
  return run(async ()=>{
    if (!choice.value) return
    holdKey ??= crypto.randomUUID()
    try {
      appointment.value=await request('/appointments/hold',{method:'POST',key:holdKey,body:{serviceId:serviceId.value,specialistId:choice.value.specialistId,start:choice.value.start,contact:contact.value}})
    } catch (failure) { if (failure.code==='slot_unavailable') await loadTimes(); throw failure }
    guest=appointment.value.guestToken
    const {guestToken,...safe}=appointment.value
    appointment.value=safe
    sessionStorage.setItem('reset-checkout',JSON.stringify({guest:guestToken,appointment:safe}))
  })
}
function begin() {
  return run(async ()=>{
    paymentKey ??= crypto.randomUUID()
    checkout.value=await request('/appointments/'+appointment.value._id+'/payment',{method:'POST',body:{},guest,key:paymentKey})
    sessionStorage.setItem('reset-checkout',JSON.stringify({guest,appointment:appointment.value,checkout:checkout.value}))
    if (checkout.value.checkoutUrl) location.assign(checkout.value.checkoutUrl)
    else if (checkout.value.mode==='paystack') startPoll()
  })
}
function simulate() {
  return run(async ()=>{
    appointment.value=await request('/payments/'+checkout.value.reference+'/mock-complete',{method:'POST',body:{},guest})
    finishCheckout()
  })
}
function finishCheckout() {
  if (guest) sessionStorage.setItem('reset-checkout',JSON.stringify({guest,appointment:appointment.value,checkout:checkout.value}))
  else sessionStorage.removeItem('reset-checkout')
}
function acceptPaymentState(result) {
  appointment.value=result.appointment
  paymentStatus.value=result.status
  if (result.status==='paid') finishCheckout()
}
function stopPoll() {
  paymentPoll++
  clearTimeout(poller)
  checkingPayment.value=false
}
function startPoll() {
  if (!checkout.value?.reference || disposed || checkingPayment.value) return
  clearTimeout(poller)
  const reference=checkout.value.reference
  const current=++paymentPoll
  const poll=async ()=>{
    checkingPayment.value=true
    try {
      const result=await request('/payments/'+reference+'/status',{guest})
      if (current!==paymentPoll || disposed) return
      acceptPaymentState(result)
      if (!['pending','refund_pending'].includes(result.status) || (result.status==='pending' && appointment.value.status==='expired')) return
    } catch(failure) {
      if (current!==paymentPoll || disposed) return
      error.value=failure.message
      return
    } finally {
      if (current===paymentPoll) checkingPayment.value=false
    }
    poller=setTimeout(poll,4000)
  }
  poll()
}
function abandon() {
  stopPoll()
  return run(async ()=>{
    const result=await request('/payments/'+checkout.value.reference+'/abandon',{method:'POST',guest})
    acceptPaymentState(result)
  })
}
function restorePayment() {
  let saved
  try { saved=JSON.parse(sessionStorage.getItem('reset-checkout')) } catch { return }
  if (!saved?.appointment) return
  if (route.query.payment && saved.checkout?.reference!==route.query.payment) {
    error.value='This payment is not associated with this browser session.'
    return
  }
  guest=saved.guest
  appointment.value=saved.appointment
  checkout.value=saved.checkout
  if (route.query.payment && checkout.value?.mode==='paystack' && appointment.value.status!=='confirmed') startPoll()
}
function restart() {
  stopPoll()
  paymentStatus.value=null
  sessionStorage.removeItem('reset-checkout')
  appointment.value=null
  checkout.value=null
  paymentKey=null
  error.value=''
  loadTimes()
}
function selectTime(time) { choice.value=time;holdKey=null }
onMounted(()=>{load();ticker=setInterval(()=>{now.value=Date.now()},1000)})
onUnmounted(()=>{disposed=true;clearInterval(ticker);stopPoll();controller?.abort()})
</script>
<template>
  <section class="wrap section interior">
    <BackButton fallback="/services" />
    <h1>Book a visit</h1>
    <p class="notice"><strong>Demo payments only.</strong> Use fictional contact details and test payment information. Times are in West Africa Time.</p>
    <p v-if="error" role="alert" class="error">{{error}}</p>
    <p v-if="!rules && busy" role="status">Loading booking options…</p>
    <button v-if="!rules && !busy" class="button" @click="load">Retry</button>
    <div v-if="rules" class="booking-grid">
      <div class="panel">
        <form v-if="!appointment" class="fields" @submit.prevent="hold">
          <h2>Choose your appointment</h2>
          <label>Service<select v-model="serviceId" required><option disabled value="">Select a service</option><option v-for="item in services" :key="item._id" :value="item._id">{{item.name}} · {{item.durationMinutes}} min</option></select></label>
          <label>Specialist<select v-model="specialistId" :disabled="!serviceId"><option value="">Any specialist</option><option v-for="person in eligible" :key="person._id" :value="person._id">{{person.name}}</option></select></label>
          <label>Date<input v-model="date" type="date" :min="lagosDate()" :max="latest" required></label>
          <fieldset v-if="serviceId && date"><legend>Available times (WAT)</legend>
            <p v-if="looking" role="status">Finding times…</p>
            <p v-else-if="slotError" role="alert">{{slotError}} <button class="text-link" type="button" @click="loadTimes">Retry</button></p>
            <p v-else-if="fetched && !times.length">No times available. Try another date or specialist.</p>
            <div v-else class="time-grid"><label v-for="entry in times" :key="entry.start+entry.specialistId" class="time-option"><input :checked="choice===entry" type="radio" name="start" @change="selectTime(entry)"><span>{{formatTime.format(new Date(entry.start))}}<small v-if="!specialistId">{{entry.specialistName}}</small></span></label></div>
          </fieldset>
          <template v-if="choice">
            <h2>Contact details</h2>
            <p v-if="!store.user">Continue as a guest or <RouterLink class="text-link" :to="{path:'/login',query:{next:'/booking'}}">sign in</RouterLink>.</p>
            <label>Name<input v-model.trim="contact.name" minlength="2" maxlength="100" autocomplete="name" required @input="holdKey=null"></label>
            <label>Email<input v-model.trim="contact.email" maxlength="254" type="email" autocomplete="email" :readonly="!!store.user" required @input="holdKey=null"></label>
            <button class="button" :disabled="busy">{{busy?'Holding your time…':'Hold this time'}}</button>
          </template>
        </form>
        <template v-else>
          <h2>{{paymentStatus==='failed'?'Deposit declined':paymentStatus==='abandoned'?'Checkout cancelled':appointment.status==='pending_payment'&&!remaining?'Hold expired':labels[appointment.status]}}</h2>
          <p>{{appointment.snapshot.name}} · {{formatDate.format(new Date(appointment.start))}} WAT</p>
          <template v-if="locked">
            <p>Your time is held for <strong>{{countdown}}</strong>. Confirmation follows server verification.</p>
            <button v-if="checkout?.mode==='mock'" class="button" :disabled="busy" @click="simulate">{{busy?'Verifying…':'Simulate deposit payment'}}</button>
            <button v-else class="button" :disabled="busy" @click="begin">{{busy?'Preparing checkout…':'Continue to demo deposit'}}</button>
            <button v-if="checkout?.mode==='paystack'" class="text-link" :disabled="busy || checkingPayment" @click="startPoll">{{checkingPayment?'Checking…':'Check payment status'}}</button>
          </template>
          <button v-if="locked && checkout?.reference" type="button" class="text-link" :disabled="busy" @click="abandon">Cancel checkout</button>
          <p v-if="paymentStatus==='failed'" role="status">The test payment was declined. Choose another time to try again.</p>
          <p v-if="paymentStatus==='abandoned'" role="status">Your hold was released. If a payment was already submitted, check its status.</p>
          <p v-if="paymentStatus==='refunded'" role="status">Your test deposit refund has been confirmed.</p>
          <p v-else-if="paymentStatus==='refund_pending'" role="status">Your test deposit refund is being processed.</p>
          <p v-if="appointment.status==='confirmed'" role="status">Your appointment is confirmed. The remaining balance is due at the studio in this demo.</p>
          <p v-if="appointment.status==='payment_review'" role="status">Your payment is under review. The studio will reconcile the transaction.</p>
          <p v-if="!['failed','abandoned'].includes(paymentStatus) && (appointment.status==='expired' || (appointment.status==='pending_payment'&&!remaining))">Choose another time to continue. If you already paid, check the payment status before trying again.</p>
          <button v-if="!locked && checkout?.mode==='paystack' && (['expired','pending_payment'].includes(appointment.status) || paymentStatus==='refund_pending')" class="text-link" :disabled="checkingPayment" @click="startPoll">{{checkingPayment?'Checking…':'Check payment status'}}</button>
          <div v-if="!locked" class="actions">
            <RouterLink v-if="appointment.status==='confirmed' && store.user" class="text-link" to="/account">View your appointments</RouterLink>
            <RouterLink v-else-if="appointment.status==='confirmed' && guest" class="text-link" :to="{path:'/manage/'+appointment._id,hash:'#'+guest}">Manage this appointment</RouterLink>
            <button v-if="!locked" class="text-link" @click="restart">{{appointment.status==='confirmed'?'Book another visit':'Choose another time'}}</button>
          </div>
        </template>
      </div>
      <aside class="panel summary">
        <h2>Booking summary</h2>
        <p v-if="service || appointment">{{appointment?.snapshot.name || service.name}}</p>
        <p v-else>Choose a service to see your total.</p>
        <p v-if="choice && !appointment">{{formatDate.format(new Date(choice.start))}} WAT · {{choice.specialistName}}</p>
        <dl v-if="price"><div><dt>Total</dt><dd>{{money(price)}}</dd></div><div><dt>Deposit (25%)</dt><dd>{{money(deposit)}}</dd></div><div><dt>Balance at studio</dt><dd>{{money(price-deposit)}}</dd></div></dl>
        <p>{{rules.refundPolicy}}</p>
      </aside>
    </div>
  </section>
</template>
