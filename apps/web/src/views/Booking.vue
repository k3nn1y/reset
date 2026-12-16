<script setup>
import AppForm from '../components/AppForm.vue'
import AppButton from '../components/AppButton.vue'
defineOptions({name:'BookingPage'})
import { computed,onBeforeUnmount,onMounted,onUnmounted,ref,watch } from 'vue'
import { useRoute,useRouter } from 'vue-router'
import BackButton from '../components/BackButton.vue'
import { depositRate,money } from '@reset/contracts'
import { formatDate,formatTime,lagosDate,request,session } from '../api.js'
const route=useRoute()
const router=useRouter()
const draftKey='reset-booking-draft'
const stepHeading=ref(null)
const store=session()
const services=ref([]), people=ref([]), rules=ref(null)
const serviceId=ref(''), specialistId=ref(''), date=ref(lagosDate()), choice=ref(null)
const times=ref([]), contact=ref({name:'',email:''}), appointment=ref(null), checkout=ref(null)
const savedConfirmationUnavailable=ref(false)
const refundNeedsAttention=ref(false)
const paymentStatus=ref(null), checkingPayment=ref(false), releaseNotice=ref(''), statusUnavailable=ref(false)
const busy=ref(false), looking=ref(false), error=ref(''), slotError=ref(''), now=ref(Date.now()), fetched=ref(false)
const service=computed(()=>services.value.find((entry)=>entry._id===serviceId.value))
const eligible=computed(()=>people.value.filter((entry)=>entry.services.includes(serviceId.value)))
const remaining=computed(()=>Math.max(0,Math.ceil((Date.parse(appointment.value?.holdExpiresAt)-now.value)/1000)))
const countdown=computed(()=>Math.floor(remaining.value/60)+':'+String(remaining.value%60).padStart(2,'0'))
const locked=computed(()=>appointment.value?.status==='pending_payment' && remaining.value>0)
const paymentView=computed(()=>{
  if (paymentStatus.value==='refunded') return {title:'Deposit refunded',message:'Your deposit was refunded. You can book a new visit.'}
  if (paymentStatus.value==='refund_pending' && refundNeedsAttention.value) return {title:'Refund under review',message:'The studio needs to check this refund. You can still book another visit.'}
  if (paymentStatus.value==='refund_pending') return {title:'Refund in progress',message:'Track your refund here. You can book another visit while the refund is processed.'}
  if (appointment.value.status==='confirmed') return {title:'Your booking is confirmed',message:'Your deposit was received. The remaining balance is due at the studio.'}
  if (appointment.value.status==='payment_review') return {title:'Payment under review',message:'The studio will check your payment before confirming a booking.'}
  if (paymentStatus.value==='failed') return {title:'Deposit declined',message:'The payment failed and your time was released. Choose a time to try again.'}
  if (appointment.value.status==='cancelled') return paymentStatus.value==='paid' ? {title:'Appointment cancelled',message:'You can choose another time whenever you are ready.'} : {title:'Time released',message:'If Paystack is still open, close that tab.'}
  if (!locked.value) return {title:'Time hold expired',message:'Your time was released. Choose another time to book.'}
  if (checkout.value?.mode==='paystack') return {title:'Waiting for your deposit',message:'Finish your payment in the Paystack tab, then return here. Reset checks for confirmation automatically.'}
  return {title:'Your time is held',message:'Pay the deposit before the timer ends to confirm your booking.'}
})
const canRebook=computed(()=>!locked.value && (appointment.value?.status!=='payment_review' || paymentStatus.value==='refunded'))
const canCheckPayment=computed(()=>checkout.value?.mode==='paystack' &&
  paymentStatus.value!=='refund_pending' && (statusUnavailable.value ||
    (!locked.value && ['pending_payment','expired'].includes(appointment.value?.status) && !['failed','abandoned'].includes(paymentStatus.value))))
const shouldRefreshPayment=computed(()=>checkout.value?.mode==='paystack' &&
  (locked.value || canCheckPayment.value || paymentStatus.value==='refund_pending' ||
    (['cancelled','expired'].includes(appointment.value?.status) && ['abandoned','pending',null].includes(paymentStatus.value))))
const latest=computed(()=>lagosDate(new Date(Date.now()+(rules.value?.horizonDays??30)*86_400_000)))
const price=computed(()=>appointment.value?.snapshot.priceKobo ?? service.value?.priceKobo ?? 0)
const deposit=computed(()=>appointment.value?.snapshot.depositKobo ?? Math.round(price.value*depositRate/100))
let guest, ticker, poller, controller, holdKey, paymentKey, paymentPoll=0, disposed=false
function fill(user) { if (user) contact.value={name:user.name,email:user.email} }
watch(()=>store.user,fill,{immediate:true})
watch(serviceId,()=>{if (!eligible.value.some((entry)=>entry._id===specialistId.value)) specialistId.value=''})
let restoredChoice
watch([serviceId,specialistId,date],()=>{
  const previous=restoredChoice
  restoredChoice=null
  loadTimes(false,previous)
})
function saveDraft() {
  if (appointment.value || !serviceId.value) return
  const selected=choice.value
  sessionStorage.setItem(draftKey,JSON.stringify({
    serviceId:serviceId.value,specialistId:specialistId.value,date:date.value,
    choice:selected?{start:selected.start,specialistId:selected.specialistId}:null
  }))
}
function readDraft() {
  try { return JSON.parse(sessionStorage.getItem(draftKey)) }
  catch { return null }
}
watch(()=>appointment.value?._id,()=>stepHeading.value?.focus(),{flush:'post'})
async function load() {
  await run(async ()=>{
    [services.value,people.value,rules.value]=await Promise.all([request('/services'),request('/specialists'),request('/policy')])
    serviceId.value=services.value.find((entry)=>entry.slug===route.query.service)?._id || (route.query.specialist?people.value.find((person)=>person._id===route.query.specialist)?.services.find((id)=>services.value.some((entry)=>entry._id===id)):'') || ''
    specialistId.value=eligible.value.some((entry)=>entry._id===route.query.specialist)?route.query.specialist:''
    if (!route.query.service && !route.query.specialist && !route.query.payment) {
      const draft=readDraft()
      if (draft && services.value.some((entry)=>entry._id===draft.serviceId)) {
        serviceId.value=draft.serviceId
        specialistId.value=eligible.value.some((entry)=>entry._id===draft.specialistId)?draft.specialistId:''
        if (draft.date>=lagosDate() && draft.date<=latest.value) {
          date.value=draft.date
          restoredChoice=draft.choice
        }
      }
    }
    await restorePayment()
  })
}
async function loadTimes(preserveChoice=false,restored=null) {
  controller?.abort()
  const current=new AbortController()
  controller=current
  const previous=restored ?? (preserveChoice?choice.value:null)
  if (!preserveChoice) {
    choice.value=null
    times.value=[]
  }
  slotError.value=''
  fetched.value=false
  looking.value=false
  holdKey=null
  if (!serviceId.value || !date.value) return
  looking.value=true
  try {
    const query=new URLSearchParams({serviceId:serviceId.value,date:date.value,...(specialistId.value?{specialistId:specialistId.value}:{})})
    const available=await request('/availability?'+query,{signal:current.signal})
    if (current!==controller || disposed) return
    times.value=available
    if (previous) {
      choice.value=available.find((entry)=>entry.start===previous.start && entry.specialistId===previous.specialistId) ?? null
      error.value=choice.value?'':'That time is no longer available. Choose another time.'
    }
    fetched.value=true
  } catch (failure) {
    if (current===controller && failure.name!=='AbortError') slotError.value=failure.message
  }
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
  releaseNotice.value=''
  if (busy.value || looking.value || slotError.value) return
  return run(async ()=>{
    if (!choice.value) return
    holdKey ??= crypto.randomUUID()
    try {
      appointment.value=await request('/appointments/hold',{method:'POST',key:holdKey,body:{serviceId:serviceId.value,specialistId:choice.value.specialistId,start:choice.value.start,contact:contact.value}})
    } catch (failure) {
      if (failure.code!=='slot_unavailable') throw failure
      await loadTimes()
      throw new Error('That time is no longer available. Choose another time.')
    }
    guest=appointment.value.guestToken
    const {guestToken,...safe}=appointment.value
    appointment.value=safe
    sessionStorage.removeItem(draftKey)
    sessionStorage.setItem('reset-checkout',JSON.stringify({guest:guestToken,appointment:safe}))
  })
}
function begin() {
  const tab=rules.value.paymentMode==='paystack'?window.open('about:blank','_blank'):null
  if (tab) tab.opener=null
  return run(async ()=>{
    try {
      paymentKey ??= crypto.randomUUID()
      checkout.value=await request('/appointments/'+appointment.value._id+'/payment',{method:'POST',body:{},guest,key:paymentKey})
      const saved=saveCheckout()
      if (tab && !tab.closed && checkout.value.checkoutUrl) {
        tab.sessionStorage.setItem('reset-checkout',saved)
        tab.location.replace(checkout.value.checkoutUrl)
      } else tab?.close()
      if (checkout.value.mode==='paystack') startPoll()
    } catch (failure) {
      tab?.close()
      throw failure
    }
  })
}
async function release() {
  stopPoll()
  await run(async ()=>{
    appointment.value=await request('/appointments/'+appointment.value._id+'/release',{method:'POST',guest})
    paymentStatus.value=null
    statusUnavailable.value=false
    if (checkout.value) saveCheckout()
    else {
      restart()
      releaseNotice.value='Your time has been released.'
    }
  })
  if (error.value && checkout.value?.mode==='paystack') startPoll()
}
function simulate() {
  return run(async ()=>{
    appointment.value=await request('/payments/'+checkout.value.reference+'/mock-complete',{method:'POST',body:{},guest})
    if (appointment.value.status==='confirmed') paymentStatus.value='paid'
    saveCheckout()
  })
}
function saveCheckout() {
  const saved=JSON.stringify({guest,appointment:appointment.value,checkout:checkout.value,status:paymentStatus.value,refundNeedsAttention:refundNeedsAttention.value})
  sessionStorage.setItem('reset-checkout',saved)
  return saved
}
function acceptPaymentState(result) {
  appointment.value=result.appointment
  paymentStatus.value=result.status
  refundNeedsAttention.value=Boolean(result.refundNeedsAttention)
  saveCheckout()
}
function stopPoll() {
  paymentPoll++
  clearTimeout(poller)
  checkingPayment.value=false
}
function startPoll() {
  if (!checkout.value?.reference || disposed || checkingPayment.value || document.hidden) return
  clearTimeout(poller)
  const reference=checkout.value.reference
  const current=++paymentPoll
  const poll=async ()=>{
    if (document.hidden) return
    checkingPayment.value=true
    try {
      const result=await request('/payments/'+reference+'/status',{guest})
      if (current!==paymentPoll || disposed) return
      statusUnavailable.value=false
      acceptPaymentState(result)
      if (result.status!=='refund_pending' && !(result.status==='pending' && locked.value)) return
    } catch {
      if (current!==paymentPoll || disposed) return
      if (paymentStatus.value!=='refund_pending') {
        statusUnavailable.value=true
        return
      }
    } finally {
      if (current===paymentPoll) checkingPayment.value=false
    }
    poller=setTimeout(poll,paymentStatus.value==='refund_pending'?30_000:4000)
  }
  poll()
}
async function restorePayment() {
  let saved
  try { saved=JSON.parse(sessionStorage.getItem('reset-checkout')) } catch { return }
  if (!saved?.appointment && !route.query.payment) return
  if (route.query.payment && saved?.checkout?.reference!==route.query.payment) {
    error.value='Return to the original Reset booking tab to check your payment status.'
    return
  }
  guest=saved.guest
  const previous=saved.appointment
  if (previous.status==='confirmed') {
    savedConfirmationUnavailable.value=true
    const current=await request('/appointments/'+previous._id,{guest})
    if (disposed) return
    appointment.value=current
    savedConfirmationUnavailable.value=false
  } else appointment.value=previous
  checkout.value=saved.checkout
  refundNeedsAttention.value=Boolean(saved.refundNeedsAttention)
  paymentStatus.value=saved.status ?? (previous.status==='confirmed'?'paid':null)
  saveCheckout()
  if (checkout.value?.mode==='paystack' && (route.query.payment || shouldRefreshPayment.value)) startPoll()
}
function restart() {
  stopPoll()
  paymentStatus.value=null
  statusUnavailable.value=false
  sessionStorage.removeItem('reset-checkout')
  appointment.value=null
  checkout.value=null
  paymentKey=null
  error.value=''
  loadTimes()
}
function selectTime(time) { choice.value=time;holdKey=null;error.value='' }
function refreshOnReturn() {
  if (!document.hidden && !busy.value && shouldRefreshPayment.value) startPoll()
  if (document.visibilityState==='visible' && serviceId.value && date.value && !appointment.value && !busy.value && !looking.value && !holdKey) {
    loadTimes(true)
  }
}
onMounted(()=>{
  load()
  ticker=setInterval(()=>{now.value=Date.now()},1000)
  document.addEventListener('visibilitychange',refreshOnReturn)
  window.addEventListener('focus',refreshOnReturn)
  window.addEventListener('pagehide',saveDraft)
})
onBeforeUnmount(saveDraft)
onUnmounted(()=>{
  disposed=true
  clearInterval(ticker)
  stopPoll()
  controller?.abort()
  document.removeEventListener('visibilitychange',refreshOnReturn)
  window.removeEventListener('focus',refreshOnReturn)
  window.removeEventListener('pagehide',saveDraft)
})
</script>
<template>
  <section class="wrap section interior">
    <BackButton fallback="/services" />
    <h1>Book a visit</h1>
    <p class="notice"><strong>Demo payments only.</strong> Use fictional contact details and test payment information. Times are in West Africa Time.</p>
    <p v-if="error" role="alert" class="error">{{error}}</p>
    <p v-if="releaseNotice" role="status">{{releaseNotice}}</p>
    <p v-if="!rules && busy" role="status">Loading booking options…</p>
    <AppButton v-if="!busy && (!rules || (error && !appointment && savedConfirmationUnavailable))" @click="load">Retry</AppButton>
    <div v-if="rules" class="booking-grid">
      <div class="panel">
        <AppForm v-if="!appointment && !savedConfirmationUnavailable" @submit.prevent="hold">
          <p class="booking-step-label">Step 1 of 2 · Appointment</p>
          <h2 ref="stepHeading" tabindex="-1">Choose your appointment</h2>
          <label>Service<select v-model="serviceId" required><option disabled value="">Select a service</option><option v-for="item in services" :key="item._id" :value="item._id">{{item.name}} · {{item.durationMinutes}} min</option></select></label>
          <label>Specialist<select v-model="specialistId" :disabled="!serviceId"><option value="">Any specialist</option><option v-for="person in eligible" :key="person._id" :value="person._id">{{person.name}}</option></select></label>
          <label>Date<input v-model="date" type="date" :min="lagosDate()" :max="latest" required></label>
          <fieldset v-if="serviceId && date"><legend>Available times (WAT)</legend>
            <p v-if="looking" role="status">Finding times…</p>
            <p v-else-if="slotError" role="alert">{{slotError}} <button class="text-link" type="button" @click="loadTimes(true)">Retry</button></p>
            <p v-else-if="fetched && !times.length">No times available. Try another date or specialist.</p>
            <div v-else class="time-grid"><label v-for="entry in times" :key="entry.start+entry.specialistId" class="time-option"><input :checked="choice===entry" type="radio" name="start" @change="selectTime(entry)"><span>{{formatTime.format(new Date(entry.start))}}<small v-if="!specialistId">{{entry.specialistName}}</small></span></label></div>
          </fieldset>
          <template v-if="choice">
            <h2>Contact details</h2>
            <p v-if="!store.user">Continue as a guest or <RouterLink class="text-link" :to="{path:'/login',query:{next:'/booking'}}">sign in</RouterLink>.</p>
            <label>Name<input v-model.trim="contact.name" minlength="2" maxlength="100" autocomplete="name" required @input="holdKey=null"></label>
            <label>Email<input v-model.trim="contact.email" maxlength="254" type="email" autocomplete="email" :readonly="!!store.user" required @input="holdKey=null"></label>
            <AppButton :disabled="busy || looking || !!slotError" type="submit">{{busy?'Holding your time…':'Hold this time'}}</AppButton>
          </template>
        </AppForm>
        <template v-else-if="appointment">
          <div class="booking-step">
            <p class="booking-step-label">{{locked?'Step 2 of 2 · Deposit':'Booking status'}}</p>
            <h2 ref="stepHeading" tabindex="-1">{{paymentView.title}}</h2>
            <p>{{appointment.snapshot.name}} · {{formatDate.format(new Date(appointment.start))}} WAT</p>
            <p role="status">{{paymentView.message}}</p>
            <template v-if="locked">
              <p>Deposit <strong>{{money(deposit)}}</strong> · Time left <strong>{{countdown}}</strong></p>
              <div class="actions">
                <AppButton v-if="checkout?.mode==='mock'" :disabled="busy" @click="simulate">{{busy?'Confirming…':'Simulate deposit payment'}}</AppButton>
                <AppButton v-else-if="checkout?.checkoutUrl && !busy" :href="checkout.checkoutUrl" target="_blank" rel="noopener noreferrer">Open Paystack</AppButton>
                <AppButton v-else-if="!checkout" :disabled="busy" @click="begin">{{busy?'Preparing payment…':rules.paymentMode==='paystack'?'Pay deposit on Paystack':'Continue to demo deposit'}}</AppButton>
                <button type="button" class="text-link" :disabled="busy" @click="release">Release this time</button>
              </div>
              <p v-if="!checkout && rules.paymentMode==='paystack'" class="text-sm">Paystack opens in a new tab.</p>
            </template>
            <div v-else-if="paymentStatus==='refund_pending'" class="actions">
              <AppButton :href="router.resolve({path:'/booking'}).href" target="_blank" rel="noopener noreferrer">Book another visit (new tab)</AppButton>
            </div>
            <div v-else-if="canRebook" class="actions">
              <AppButton v-if="appointment.status==='confirmed' && store.user" to="/account">View your appointments</AppButton>
              <AppButton v-else-if="appointment.status==='confirmed' && guest" :to="{path:'/manage/'+appointment._id,hash:'#'+guest}">Manage this appointment</AppButton>
              <AppButton :variant="appointment.status==='confirmed'?'text':'primary'" @click="restart">{{appointment.status==='confirmed'?'Book another visit':'Choose a time'}}</AppButton>
            </div>
            <p v-if="statusUnavailable" role="alert">Reset couldn’t check with Paystack. If you’ve already paid, check again before starting another booking.</p>
            <p v-else-if="canCheckPayment && !locked && ['pending_payment','expired','cancelled'].includes(appointment.status)">Already paid? Check this payment before booking again.</p>
            <button v-if="canCheckPayment" class="text-link" :disabled="busy || checkingPayment" @click="startPoll">{{checkingPayment?'Checking…':'Check payment status'}}</button>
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
