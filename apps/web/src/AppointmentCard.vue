<script setup>
import { ref,watch } from 'vue'
import { money } from '@reset/contracts'
import { formatDate,formatTime,labels,lagosDate,request } from './api.js'
const props=defineProps({item:{type:Object,required:true},guest:String,admin:Boolean,canWrite:Boolean,rules:Object})
const emit=defineEmits(['updated'])
const mode=ref(''), date=ref(lagosDate()), times=ref([]), busy=ref(false), error=ref(''), selected=ref('')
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
    <div class="section-head"><h3>{{item.snapshot.name}}</h3><strong>{{labels[item.status] || item.status}}</strong></div>
    <p>{{formatDate.format(new Date(item.start))}} WAT · {{item.snapshot.durationMinutes}} min</p>
    <p v-if="admin">{{item.contact.name}} · {{item.contact.email}} · Calendar {{item.calendarStatus || 'pending'}}</p>
    <p>{{money(item.snapshot.priceKobo)}} total · {{money(item.snapshot.depositKobo)}} deposit<span v-if="item.balancePaidAt"> · Studio balance recorded</span></p>
    <div v-if="item.status==='confirmed' && (admin?canWrite:Date.parse(item.start)-Date.now()>=(rules?.changeHours??24)*3_600_000)" class="actions">
      <button class="text-link" :disabled="busy" @click="mode=mode==='reschedule'?'':'reschedule'">Reschedule</button>
      <button class="text-link" :disabled="busy" @click="mode=mode==='cancel'?'':'cancel'">Cancel appointment</button>
    </div>
    <p v-else-if="item.status==='confirmed' && !admin">Late changes require studio review.</p>
    <div v-if="admin && canWrite && ['confirmed','completed'].includes(item.status)" class="actions">
      <button v-if="!item.balancePaidAt" class="text-link" :disabled="busy" @click="change('balance')">Record balance paid</button>
      <template v-if="item.status==='confirmed' && new Date(item.start)<=new Date()"><button class="text-link" :disabled="busy" @click="change('completed')">Mark completed</button><button class="text-link" :disabled="busy" @click="change('no_show')">Mark no show</button></template>
    </div>
    <p v-if="admin && item.paymentStatus">Deposit {{item.paymentStatus.replaceAll('_',' ')}}</p>
    <button v-if="admin && canWrite && item.status==='cancelled' && item.paymentStatus==='paid'" class="text-link" :disabled="busy" @click="mode=mode==='refund'?'':'refund'">Refund test deposit</button>
    <div v-if="mode==='refund'"><p>Queue a full test deposit refund?</p><button type="button" class="button small" :disabled="busy" @click="change('refund')">Queue refund</button></div>
    <div v-if="mode==='cancel'"><p>Cancel this appointment? {{rules?.refundPolicy}}</p><button class="button small" :disabled="busy" @click="change('cancel')">Confirm cancellation</button></div>
    <form v-if="mode==='reschedule'" class="fields" @submit.prevent="change('reschedule')">
      <label>New date<input v-model="date" type="date" :min="lagosDate()" required></label>
      <label>New time (WAT)<select v-model="selected" required><option value="">{{busy?'Loading…':times.length?'Choose a time':'No times available'}}</option><option v-for="entry in times" :key="entry.start+entry.specialistId" :value="entry.start+'|'+entry.specialistId">{{formatTime.format(new Date(entry.start))}} · {{entry.specialistName}}</option></select></label>
      <button class="button small" :disabled="busy || !selected">Confirm new time</button>
    </form>
    <p v-if="error" class="error" role="alert">{{error}}</p>
  </article>
</template>
