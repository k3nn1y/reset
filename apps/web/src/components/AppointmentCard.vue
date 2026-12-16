<script setup>
import AppForm from './AppForm.vue'
import AppButton from './AppButton.vue'
import { computed,ref,watch } from 'vue'
import { money } from '@reset/contracts'
import AppModal from './AppModal.vue'
import { formatDate,formatTime,labels,lagosDate,request } from '../api.js'
const props=defineProps({item:{type:Object,required:true},guest:String,admin:Boolean,canWrite:Boolean,rules:Object})
const emit=defineEmits(['updated'])
const mode=ref(''), date=ref(lagosDate()), times=ref([]), busy=ref(false), error=ref(''), selected=ref('')
const canChange=computed(()=>props.item.status==='confirmed' &&
  (props.admin?props.canWrite:Date.parse(props.item.start)-Date.now()>=(props.rules?.changeHours??24)*3_600_000))
const heading=computed(()=>{
  const {status,paymentStatus}=props.item
  if (status==='payment_review' && ['refund_pending','refunded'].includes(paymentStatus)) return 'Booking closed'
  return labels[status] || status
})
const canCancel=computed(()=>canChange.value && !props.item.balancePaidAt)
const canRefund=computed(()=>props.admin && props.canWrite && props.item.status==='cancelled' && props.item.paymentStatus==='paid')
function closeConfirmation() {
  if (busy.value) return
  error.value=''
  mode.value=''
}
const refundReasons={
  checkout_cancelled:'Payment arrived after checkout was cancelled.',
  appointment_started:'Payment was verified after the appointment start time.',
  slot_unavailable:'The original time could no longer be booked.'
}
const base=()=> (props.admin?'/admin':'')+'/appointments/'+props.item._id
let sequence=0
async function load() {
  if (!date.value || mode.value!=='reschedule') return
  const id=++sequence
  times.value=[]
  selected.value=''
  error.value=''
  busy.value=true
  try {
    const result=await request('/availability?'+new URLSearchParams({serviceId:props.item.service,date:date.value,appointmentId:props.item._id,...(props.admin?{studio:'true'}:{})}),{guest:props.guest})
    if (id===sequence) times.value=result
  } catch(failure) { if(id===sequence) error.value=failure.message }
  finally { if(id===sequence) busy.value=false }
}
watch([mode,date],load)
async function change(kind) {
  busy.value=true
  error.value=''
  const chosen=times.value.find((entry)=>entry.start+'|'+entry.specialistId===selected.value)
  try {
    let endpoint=base()+'/'+kind,method='POST',body={}
    if (kind==='reschedule') body={start:chosen.start,specialistId:chosen.specialistId}
    if (['balance','completed','no_show'].includes(kind)) {
      endpoint=base();method='PATCH';body=kind==='balance'?{balancePaid:true}:{status:kind}
    }
    const result=await request(endpoint,{method,body,guest:props.guest})
    mode.value=''
    emit('updated',result)
  } catch(failure) { error.value=failure.message }
  finally {busy.value=false}
}
</script>
<template>
  <article class="panel appointment">
    <header v-if="admin" class="appointment-heading section-head">
      <div>
        <h3>{{item.contact?.name || 'Guest booking'}}</h3>
        <p class="appointment-service">{{item.snapshot.name}}</p>
      </div>
      <strong class="appointment-status">{{heading}}</strong>
    </header>
    <div v-else class="section-head"><h3>{{item.snapshot.name}}</h3><strong>{{heading}}</strong></div>
    <p><time :datetime="item.start">{{formatDate.format(new Date(item.start))}} WAT</time> · {{item.snapshot.durationMinutes}} min</p>
    <div v-if="admin" class="appointment-details">
      <p v-if="item.contact?.email">{{item.contact.email}}</p>
      <p>Calendar {{item.calendarStatus || 'pending'}}</p>
    </div>
    <p>{{money(item.snapshot.priceKobo)}} total · {{money(item.snapshot.depositKobo)}} deposit<span v-if="item.balancePaidAt"> · Studio balance recorded</span></p>
    <div v-if="canChange" class="actions">
      <button class="text-link" :disabled="busy" @click="mode=mode==='reschedule'?'':'reschedule'">Reschedule</button>
      <button v-if="canCancel" type="button" class="text-link" :disabled="busy" aria-haspopup="dialog" @click="error='';mode='cancel'">Cancel appointment</button>
    </div>
    <p v-else-if="item.status==='confirmed' && !item.balancePaidAt && !admin">Late changes require studio review.</p>
    <div v-if="admin && canWrite && ['confirmed','completed'].includes(item.status)" class="actions">
      <button v-if="!item.balancePaidAt" class="text-link" :disabled="busy" @click="change('balance')">Record balance paid</button>
      <template v-if="item.status==='confirmed' && new Date(item.start)<=new Date()"><button class="text-link" :disabled="busy" @click="change('completed')">Mark completed</button><button class="text-link" :disabled="busy" @click="change('no_show')">Mark no show</button></template>
    </div>
    <p v-if="item.paymentStatus">{{item.refundNeedsAttention?'Deposit refund needs attention':'Deposit '+item.paymentStatus.replaceAll('_',' ')}}</p>
    <p v-if="admin && refundReasons[item.refundReason]">{{refundReasons[item.refundReason]}}</p>
    <details v-if="admin && item.paymentReference && ['refund_pending','refunded'].includes(item.paymentStatus)">
      <summary>Payment and refund references</summary>
      <p class="break-all">Payment {{item.paymentReference}}</p>
      <p v-if="item.refundId">Refund {{item.refundId}}</p>
    </details>
    <AppButton v-if="canRefund" small :disabled="busy" aria-haspopup="dialog" @click="error='';mode='refund'">Refund test deposit</AppButton>
    <AppModal v-if="canRefund && mode==='refund'" title="Refund the test deposit?" @request-close="closeConfirmation">
      <p>Return {{money(item.snapshot.depositKobo)}} to the customer’s original test payment method?</p>
      <p v-if="error" class="error" role="alert">{{error}}</p>
      <template #actions>
        <AppButton variant="text" :disabled="busy" autofocus @click="closeConfirmation">No</AppButton>
        <AppButton small :disabled="busy" @click="change('refund')">{{busy?'Requesting refund…':'Yes'}}</AppButton>
      </template>
    </AppModal>
    <AppModal v-if="canCancel && mode==='cancel'" title="Cancel this appointment?" @request-close="closeConfirmation">
      <p>{{item.snapshot.name}} · {{formatDate.format(new Date(item.start))}} WAT</p>
      <p v-if="rules?.refundPolicy">{{rules.refundPolicy}}</p>
      <p v-if="error" class="error" role="alert">{{error}}</p>
      <template #actions>
        <AppButton variant="text" :disabled="busy" autofocus @click="closeConfirmation">Keep appointment</AppButton>
        <AppButton small :disabled="busy" @click="change('cancel')">{{busy?'Cancelling…':'Confirm cancellation'}}</AppButton>
      </template>
    </AppModal>
    <AppForm v-if="canChange && mode==='reschedule'" @submit.prevent="change('reschedule')">
      <label>New date<input v-model="date" type="date" :min="lagosDate()" required></label>
      <label>New time (WAT)<select v-model="selected" required><option value="">{{busy?'Loading…':times.length?'Choose a time':'No times available'}}</option><option v-for="entry in times" :key="entry.start+entry.specialistId" :value="entry.start+'|'+entry.specialistId">{{formatTime.format(new Date(entry.start))}} · {{entry.specialistName}}</option></select></label>
      <AppButton small :disabled="busy || !selected" type="submit">Confirm new time</AppButton>
    </AppForm>
    <p v-if="error && !['refund','cancel'].includes(mode)" class="error" role="alert">{{error}}</p>
  </article>
</template>
