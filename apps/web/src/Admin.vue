<script setup>
defineOptions({name:'AdminPage'})
import { computed,onMounted,ref,watch } from 'vue'
import { useRoute,useRouter } from 'vue-router'
import { formatTime,lagosDate,readFragment,request,session } from './api.js'
import { clean,groups } from './admin-fields.js'
import AppointmentCard from './AppointmentCard.vue'
const route=useRoute(),router=useRouter(),store=session()
const sections={'':'Overview',appointments:'Appointments',customers:'Customers',specialists:'Specialists',categories:'Categories',services:'Services',schedules:'Schedules',integrations:'Integrations',settings:'Settings','audit-logs':'Audit log'}
const section=computed(()=>route.params.section||'')
const fields=computed(()=>Object.hasOwn(groups,section.value)?groups[section.value]:[])
const data=ref(null),integrations=ref(null),error=ref(''),notice=ref(''),busy=ref(false),page=ref(1)
const editId=ref(null),form=ref({}),categories=ref([]),services=ref([]),people=ref([]),rules=ref(null)
const calendar=ref(''),calendars=ref([]),scheduleSpec=ref(''),weekly=ref([]),exceptions=ref([])
const create=ref(false),booking=ref({serviceId:'',date:lagosDate(),choice:'',name:'',email:''}),times=ref([])
const writable=computed(()=>integrations.value?.writable)
let sequence=0,timeSequence=0
const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
function scheduleRows(data) {return data.map((row)=>({...row,hours:row.hours || [],breaks:row.breaks || []}))}
function edit(item={}) {editId.value=item._id||'new';form.value=clean(fields.value,item)}
function editSchedule(id) {
  scheduleSpec.value=id
  const record=data.value?.items.find((item)=>item.specialist===id)
  weekly.value=scheduleRows(record?.weekly || [])
  exceptions.value=scheduleRows(record?.exceptions || [])
}
async function fetchData() {
  if (store.user?.role!=='admin') return
  const marker=++sequence
  const active=section.value
  if (!Object.hasOwn(sections,active)) {data.value=null;return}
  busy.value=true;error.value='';notice.value='';data.value=null;editId.value=null;create.value=false;scheduleSpec.value=''
  try {
    const [result,config,policy]=await Promise.all([request('/admin/'+(active || 'analytics')+(active && !['integrations','settings'].includes(active)?'?page='+page.value:'')),request('/admin/integrations'),request('/policy')])
    if (marker!==sequence) return
    data.value=result;integrations.value=config;rules.value=policy;calendar.value=config.calendarId||''
    if (['services','specialists','schedules','appointments'].includes(active)) {
      const refs=await Promise.all([request('/admin/categories?limit=100'),request('/admin/services?limit=100'),request('/admin/specialists?limit=100')])
      if (marker!==sequence) return
      ;[categories.value,services.value,people.value]=refs.map((item)=>item.items)
    }
    if (active==='settings') edit(result)
    if (active==='integrations' && writable.value && config.calendar==='Google connected') calendars.value=await request('/admin/integrations/google/calendars')
  } catch(failure) {if(marker===sequence) error.value=failure.message}
  finally {if(marker===sequence) busy.value=false}
}
watch(section,()=>{if(page.value===1) fetchData();else page.value=1})
watch(page,fetchData)
watch(()=>store.user?.id,()=>{if (!route.query.code) fetchData()},{immediate:true})
async function action(task,{reload=true}={}) {
  busy.value=true;error.value='';notice.value=''
  try {
    await task()
    if (reload) await fetchData()
    if (!error.value) notice.value='Saved.'
  } catch(failure) {error.value=failure.message}
  finally {busy.value=false}
}
function save() {
  const active=section.value
  const isSettings=active==='settings'
  const isNew=editId.value==='new'&&!isSettings
  return action(()=>request('/admin/'+active+(isNew||isSettings?'':'/'+editId.value),{method:isNew?'POST':'PATCH',body:form.value}))
}
function archive(item) {return action(()=>request('/admin/'+section.value+'/'+item._id,{method:'DELETE'}))}
function saveSchedule() {return action(()=>request('/admin/schedules/'+scheduleSpec.value,{method:'PUT',body:{weekly:weekly.value,exceptions:exceptions.value}}))}
async function loadTimes() {
  const serial=++timeSequence
  times.value=[];booking.value.choice=''
  const {serviceId,date}=booking.value
  if(!create.value || !serviceId || !date) return
  try {
    const result=await request('/availability?'+new URLSearchParams({serviceId,date,studio:'true'}))
    if(serial===timeSequence) times.value=result
  } catch(failure) {if(serial===timeSequence) error.value=failure.message}
}
watch([()=>booking.value.serviceId,()=>booking.value.date,create],loadTimes)
function addBooking() {
  const {serviceId,name,email,choice}=booking.value
  const time=times.value.find((item)=>item.start+'|'+item.specialistId===choice)
  if (!time) return
  return action(()=>request('/admin/appointments',{method:'POST',body:{serviceId,start:time.start,specialistId:time.specialistId,contact:{name,email}}}))
}
function update(item) {data.value.items=data.value.items.map((entry)=>entry._id===item._id?item:entry)}
function google(actionName) {
  return action(async()=>{
    const result=await request('/admin/integrations/google/'+actionName,{method:actionName==='calendar'?'PUT':'POST',body:actionName==='calendar'?{calendarId:calendar.value}:{}})
    if(result.url) location.assign(result.url)
  },{reload:actionName!=='connect'})
}
onMounted(async()=>{
  if (section.value!=='integrations' || !route.query.code) return
  const {code,state}=route.query
  readFragment()
  await router.replace('/admin/integrations')
  if (!store.user) await store.restore()
  await action(()=>request('/admin/integrations/google/callback',{method:'POST',body:{code,state}}))
})
</script>
<template>
  <section class="wrap section interior">
    <h1>Studio admin</h1>
    <p v-if="!store.user"><RouterLink class="text-link" to="/login">Sign in</RouterLink> with an administrator account.</p>
    <p v-else-if="store.user.role!=='admin'">Administrator access required.</p>
    <template v-else>
      <div class="section-head"><p>{{integrations && !writable?'Read-only demo workspace':'Studio operations'}}</p><button class="text-link" @click="action(async()=>{await request('/auth/logout',{method:'POST',publicOnly:true});store.set(null);await router.push('/login')},{reload:false})">Sign out</button></div>
      <nav class="chips" aria-label="Admin sections"><RouterLink v-for="(label,key) in sections" :key="key" :to="'/admin'+(key?'/'+key:'')" :aria-current="section===key?'page':undefined">{{label}}</RouterLink></nav>
      <h2>{{Object.hasOwn(sections,section)?sections[section]:'Section not found'}}</h2>
      <p v-if="busy" role="status">Working…</p><p v-if="error" class="error" role="alert">{{error}}</p><p v-if="notice" class="notice" role="status">{{notice}}</p>
      <template v-if="data">
        <template v-if="!section"><div class="people-grid"><article><h3>Customers</h3><p>{{data.customers}}</p></article><article><h3>Failed jobs</h3><p>{{data.failedJobs}}</p></article><article v-for="entry in data.appointments" :key="entry._id"><h3>{{entry._id.replaceAll('_',' ')}}</h3><p>{{entry.count}}</p></article></div></template>
        <template v-else-if="section==='appointments'">
          <button v-if="writable" class="button small" @click="create=!create">{{create?'Close booking form':'Create booking'}}</button>
          <form v-if="create" class="panel fields compact" @submit.prevent="addBooking">
            <label>Service<select v-model="booking.serviceId" required><option value="">Choose service</option><option v-for="item in services.filter((item)=>item.active)" :key="item._id" :value="item._id">{{item.name}}</option></select></label>
            <label>Date<input v-model="booking.date" type="date" :min="lagosDate()" required></label>
            <label>Time (WAT)<select v-model="booking.choice" required><option value="">Choose time</option><option v-for="item in times" :key="item.start+item.specialistId" :value="item.start+'|'+item.specialistId">{{formatTime.format(new Date(item.start))}} · {{item.specialistName}}</option></select></label>
            <label>Name<input v-model.trim="booking.name" required minlength="2"></label><label>Email<input v-model.trim="booking.email" type="email" required></label>
            <button class="button small" :disabled="busy">Create confirmed booking</button>
          </form>
          <AppointmentCard v-for="item in data.items" :key="item._id" :item="item" :rules="rules" admin :can-write="writable" @updated="update"/>
        </template>
        <template v-else-if="section==='schedules'">
          <p>Weekly hours are in WAT. Add a dated exception with empty hours to mark a day off.</p>
          <ul class="admin-list"><li v-for="item in data.items" :key="item._id"><button class="text-link" @click="editSchedule(item.specialist)">{{people.find((person)=>person._id===item.specialist)?.name || item.specialist}}</button><span>{{item.weekly.length}} working days · {{item.exceptions.length}} exceptions</span></li></ul>
          <label v-if="writable">Select specialist<select :value="scheduleSpec" @change="editSchedule($event.target.value)"><option value="">Choose specialist</option><option v-for="person in people" :key="person._id" :value="person._id">{{person.name}}</option></select></label>
          <form v-if="scheduleSpec" class="fields panel" @submit.prevent="saveSchedule">
            <fieldset v-for="(rows,label) in {Weekly:weekly,Exceptions:exceptions}" :key="label"><legend>{{label}}</legend>
              <div v-for="(row,index) in rows" :key="index" class="schedule-row">
                <label v-if="label==='Weekly'">Day<select v-model.number="row.day" :disabled="!writable"><option v-for="(day,i) in days" :key="day" :value="i">{{day}}</option></select></label>
                <label v-else>Date<input v-model="row.date" type="date" required :disabled="!writable"></label>
                <div v-for="kind in ['hours','breaks']" :key="kind"><strong>{{kind==='hours'?'Working hours':'Breaks'}}</strong>
                  <div v-for="(interval,i) in row[kind]" :key="i" class="actions"><label>Start<input v-model="interval.start" type="time" step="900" required :disabled="!writable"></label><label>End<input v-model="interval.end" type="time" step="900" required :disabled="!writable"></label><button v-if="writable" type="button" class="text-link" @click="row[kind].splice(i,1)">Remove interval</button></div>
                  <button v-if="writable" type="button" class="text-link" @click="row[kind].push({start:'09:00',end:'17:00'})">Add {{kind==='hours'?'hours':'break'}}</button>
                </div>
                <button v-if="writable" type="button" class="text-link" @click="rows.splice(index,1)">Remove day</button>
              </div>
              <button v-if="writable" type="button" class="text-link" @click="rows.push({day:0,date:lagosDate(),hours:[],breaks:[]})">Add {{label==='Weekly'?'weekly day':'date exception'}}</button>
            </fieldset>
            <button v-if="writable" class="button small" :disabled="busy">Save schedule</button>
          </form>
        </template>
        <template v-else-if="section==='integrations'">
          <dl class="integration-list"><div><dt>Payments</dt><dd>{{data.payment}}</dd></div><div><dt>Email</dt><dd>{{data.email}}</dd></div><div><dt>Calendar</dt><dd>{{data.calendar}}<span v-if="data.calendarId"> · {{data.calendarId}}</span></dd></div></dl>
          <div v-if="writable" class="actions"><button v-if="data.calendar==='Google disconnected'" class="button small" :disabled="busy" @click="google('connect')">Connect Google Calendar</button><template v-if="data.calendar==='Google connected'"><button class="text-link" :disabled="busy" @click="google('disconnect')">Disconnect Google</button><label>Studio calendar<select v-model="calendar"><option value="">Choose calendar</option><option v-for="entry in calendars" :key="entry.id" :value="entry.id">{{entry.summary}}</option></select></label><button class="button small" :disabled="busy || !calendar" @click="google('calendar')">Save calendar</button></template><button class="text-link" :disabled="busy" @click="google('sync')">Queue calendar sync</button></div>
          <h3>Failed jobs</h3><p v-if="!data.failedJobs.length">No failed jobs.</p><ul class="admin-list"><li v-for="job in data.failedJobs" :key="job._id"><span>{{job.type}}</span><span>{{job.attempts}} attempts</span></li></ul>
        </template>
        <template v-else-if="fields.length">
          <button v-if="writable && section!=='settings'" class="button small" @click="edit()">Add {{section==='categories'?'category':section.slice(0,-1)}}</button>
          <ul v-if="section!=='settings'" class="admin-list"><li v-for="item in data.items" :key="item._id"><span>{{item.name}} · {{item.active?'Active':'Archived'}}</span><div v-if="writable" class="actions"><button class="text-link" @click="edit(item)">Edit</button><button v-if="item.active" class="text-link" @click="archive(item)">Archive</button></div></li></ul>
          <form v-if="editId" class="panel fields compact" @submit.prevent="save">
            <label v-for="field in fields" :key="field.key" :class="{check:field.type==='checkbox'}">{{field.label}}
              <textarea v-if="field.type==='textarea'" v-model="form[field.key]" required :disabled="!writable"/>
              <select v-else-if="field.type==='category'" v-model="form[field.key]" required><option value="">Choose category</option><option v-for="entry in categories" :key="entry._id" :value="entry._id">{{entry.name}}</option></select>
              <select v-else-if="field.type==='services'" v-model="form[field.key]" multiple><option v-for="entry in services" :key="entry._id" :value="entry._id">{{entry.name}}</option></select>
              <input v-else-if="field.type==='checkbox'" v-model="form[field.key]" type="checkbox">
              <input v-else-if="field.type==='number'" v-model.number="form[field.key]" type="number" min="0" required :disabled="!writable">
              <input v-else v-model.trim="form[field.key]" required :disabled="!writable">
            </label>
            <button v-if="writable" class="button small" :disabled="busy">Save changes</button>
          </form>
        </template>
        <ul v-else class="admin-list"><li v-for="item in data.items" :key="item._id"><span>{{section==='customers'?item.name:item.action}}</span><span>{{section==='customers'?item.email+(item.verified?' · Verified':' · Unverified'):new Date(item.createdAt).toLocaleString('en-NG',{timeZone:'Africa/Lagos'})+' WAT'}}</span></li></ul>
        <p v-if="data.items && !data.items.length">No records found.</p>
        <div v-if="data.total>25" class="actions"><button class="text-link" :disabled="busy || page<=1" @click="page--">Previous</button><span>Page {{page}}</span><button class="text-link" :disabled="busy || page*25>=data.total" @click="page++">Next</button></div>
      </template>
      <button v-else-if="error" class="text-link" @click="fetchData">Retry</button>
    </template>
  </section>
</template>
