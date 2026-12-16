<script setup>
import AppForm from '../components/AppForm.vue'
import AppButton from '../components/AppButton.vue'
defineOptions({name:'AdminPage'})
import { computed,onMounted,onUnmounted,ref,watch } from 'vue'
import { useRoute,useRouter } from 'vue-router'
import { formatTime,lagosDate,readFragment,request,session } from '../api.js'
import { clean,groups } from '../admin-fields.js'
import AppointmentCard from '../components/AppointmentCard.vue'
import AppModal from '../components/AppModal.vue'
const route=useRoute(),router=useRouter(),store=session()
const sections={'':'Overview',appointments:'Appointments',customers:'Customers',specialists:'Specialists',categories:'Categories',services:'Services',schedules:'Schedules',integrations:'Integrations',settings:'Settings','audit-logs':'Audit log'}
const appointmentFilters={all:'All appointments',active:'Active',completed:'Completed',cancelled:'Cancelled',expired:'Expired holds',no_show:'No-shows',payment_review:'Late payments & reviews'}
const appointmentFilter=computed(()=>Object.hasOwn(appointmentFilters,route.query.status)?route.query.status:'all')
const section=computed(()=>route.params.section||'')
const fields=computed(()=>Object.hasOwn(groups,section.value)?groups[section.value]:[])
const data=ref(null),integrations=ref(null),error=ref(''),notice=ref(''),busy=ref(false),page=ref(1)
const editId=ref(null),form=ref({}),categories=ref([]),services=ref([]),people=ref([]),rules=ref(null)
const calendar=ref(''),calendars=ref([]),scheduleSpec=ref(''),weekly=ref([]),exceptions=ref([])
const create=ref(false),booking=ref({serviceId:'',date:lagosDate(),choice:'',name:'',email:''}),times=ref([])
const writable=computed(()=>integrations.value?.writable)
const savedCalendarName=computed(()=>{
  const id=integrations.value?.calendarId
  return calendars.value.find((entry)=>entry.id===id)?.summary || id || ''
})
const scheduleDialog=ref(null),discardDialog=ref(null),discardTarget=ref('')
let scheduleBaseline='',catalogueBaseline=''
const scheduleDraft=()=>JSON.stringify({weekly:weekly.value,exceptions:exceptions.value})
function keepEditing() {
  discardDialog.value?.close()
  discardTarget.value=''
}
function discardChanges() {
  const target=discardTarget.value
  keepEditing()
  if (target==='schedule') closeSchedule(true)
  else closeServiceEditor(true)
}
const serviceDialog=ref(null),deleteDialog=ref(null),deleteTarget=ref(null)
const catalogueActions=computed(()=>['services','categories'].includes(section.value))
const recordType=computed(()=>section.value==='categories'?'category':'service')
const serviceModal=computed(()=>catalogueActions.value && Boolean(editId.value))
function closeSchedule(force=false) {
  if (busy.value) return
  if (force!==true && scheduleDraft()!==scheduleBaseline) {
    discardTarget.value='schedule'
    return
  }
  scheduleDialog.value?.close()
  scheduleSpec.value=''
  error.value=''
}
function closeDeleteDialog() {
  deleteDialog.value?.close()
  deleteTarget.value=null
  error.value=''
}
function closeServiceEditor(force=false) {
  if (busy.value) return
  if (force!==true && JSON.stringify(form.value)!==catalogueBaseline) {
    discardTarget.value='catalogue'
    return
  }
  serviceDialog.value?.close()
  editId.value=null
  error.value=''
}
let sequence=0,timeSequence=0
const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
function scheduleRows(data) {return data.map((row)=>({...row,hours:(row.hours || []).map((interval)=>({...interval})),breaks:(row.breaks || []).map((interval)=>({...interval}))}))}
function edit(item={}) {
  editId.value=item._id||'new'
  const values=section.value==='services'?{...item,priceNaira:(item.priceKobo??0)/100}:item
  form.value=clean(fields.value,values)
  catalogueBaseline=JSON.stringify(form.value)
}
function editSchedule(id) {
  scheduleSpec.value=id
  const record=data.value?.items.find((item)=>item.specialist===id)
  weekly.value=scheduleRows(record?.weekly || [])
  exceptions.value=scheduleRows(record?.exceptions || [])
  scheduleBaseline=scheduleDraft()
}
function listQuery(active) {
  const query=new URLSearchParams({page:page.value})
  if (active==='appointments') {
    if (route.query.appointment) query.set('appointment',route.query.appointment)
    else query.set('status',appointmentFilter.value)
  }
  return query
}
let refundPoll,refundRequest
async function refreshPendingRefunds() {
  const current=data.value
  if (document.hidden || busy.value || refundRequest || section.value!=='appointments' ||
      store.user?.role!=='admin' || !current?.items?.some((item)=>item.paymentStatus==='refund_pending')) return
  const controller=new AbortController()
  refundRequest=controller
  try {
    const result=await request('/admin/appointments?'+listQuery('appointments'),{signal:controller.signal})
    if (controller.signal.aborted || data.value!==current || section.value!=='appointments' || store.user?.role!=='admin') return
    const latestById=new Map(result.items.map((item)=>[item._id,item]))
    current.items=current.items.map((item)=>{
      const latest=latestById.get(item._id)
      if (item.paymentStatus!=='refund_pending' || !latest) return item
      const {paymentStatus,refundNeedsAttention,refundId}=latest
      return {...item,paymentStatus,refundNeedsAttention,refundId}
    })
  } catch { /* Keep the current view and retry on the next refresh. */ }
  finally { refundRequest=null }
}
async function fetchData() {
  if (store.user?.role!=='admin') return
  const marker=++sequence
  const active=section.value
  if (!Object.hasOwn(sections,active)) {data.value=null;return}
  busy.value=true;error.value='';notice.value='';data.value=null;editId.value=null;create.value=false;scheduleSpec.value=''
  try {
    const query=listQuery(active)
    const [result,config,policy]=await Promise.all([request('/admin/'+(active || 'analytics')+'?'+query),request('/admin/integrations'),request('/policy')])
    if (marker!==sequence) return
    if (active==='appointments' && page.value>1 && !result.items.length) {
      page.value=Math.max(1,Math.min(page.value-1,Math.ceil(result.total/result.limit)))
      return
    }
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
watch([section,()=>route.query.appointment,appointmentFilter],()=>{if(page.value===1) fetchData();else page.value=1})
watch(page,fetchData)
watch(()=>store.user?.id,()=>{if (!route.query.code) fetchData()},{immediate:true})
async function action(task,{reload=true,success='Saved.'}={}) {
  busy.value=true;error.value='';notice.value=''
  try {
    await task()
    if (reload) await fetchData()
    if (!error.value) notice.value=success
  } catch(failure) {error.value=failure.message}
  finally {busy.value=false}
}
function save() {
  const active=section.value
  const isSettings=active==='settings'
  const isNew=editId.value==='new'&&!isSettings
  const {priceNaira,...values}=form.value
  const body=active==='services'?{...values,priceKobo:Math.round(priceNaira*100)}:form.value
  return action(()=>request('/admin/'+active+(isNew||isSettings?'':'/'+editId.value),{method:isNew?'POST':'PATCH',body}))
}
function confirmCatalogueActionFor(item,kind) {
  error.value=''
  deleteTarget.value={item,kind}
}
function confirmCatalogueAction() {
  const {item,kind}=deleteTarget.value
  const endpoint='/admin/'+section.value+'/'+item._id+(kind==='delete'?'/permanent':'')
  return action(async ()=>{
    await request(endpoint,{method:'DELETE'})
    closeDeleteDialog()
  })
}
function restore(item) {
  return action(()=>request('/admin/'+section.value+'/'+item._id,{method:'PATCH',body:{active:true}}))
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
function update() { return fetchData() }
function google(actionName) {
  if (actionName==='connect') {
    const tab=window.open('', '_blank')
    if (!tab) {
      error.value='Allow pop-ups for Reset, then try connecting Google Calendar again.'
      return
    }
    tab.opener=null
    return action(async()=>{
      try {
        const {url}=await request('/admin/integrations/google/connect',{method:'POST',body:{}})
        tab.location.replace(url)
      } catch (failure) {
        tab.close()
        throw failure
      }
    },{reload:false})
  }
  if (actionName==='calendar') {
    return action(async ()=>{
      const result=await request('/admin/integrations/google/calendar',{method:'PUT',body:{calendarId:calendar.value}})
      data.value.calendarId=result.calendarId
      integrations.value.calendarId=result.calendarId
      calendar.value=result.calendarId
    },{reload:false,success:'Studio calendar saved.'})
  }
  return action(()=>request('/admin/integrations/google/'+actionName,{method:'POST',body:{}}))
}
onMounted(()=>{
  refundPoll=setInterval(refreshPendingRefunds,15_000)
  document.addEventListener('visibilitychange',refreshPendingRefunds)
  window.addEventListener('focus',refreshPendingRefunds)
})
onUnmounted(()=>{
  clearInterval(refundPoll)
  refundRequest?.abort()
  document.removeEventListener('visibilitychange',refreshPendingRefunds)
  window.removeEventListener('focus',refreshPendingRefunds)
})
onMounted(async()=>{
  if (section.value!=='integrations') return
  if (route.query.error) {
    await router.replace('/admin/integrations')
    error.value='Google Calendar connection was cancelled or declined.'
    return
  }
  if (!route.query.code) return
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
      <nav v-if="section==='appointments' && !route.query.appointment" class="chips" aria-label="Appointment status">
        <RouterLink v-for="(label,status) in appointmentFilters" :key="status" v-slot="{href,navigate}" :to="{path:'/admin/appointments',query:status==='all'?{}:{status}}" custom>
          <a :href="href" :aria-current="appointmentFilter===status?'page':undefined" @click="navigate">{{label}}</a>
        </RouterLink>
      </nav>
      <p v-if="busy" role="status">Working…</p><p v-if="error" class="error" role="alert">{{error}}</p><p v-if="notice" class="notice" role="status">{{notice}}</p>
      <template v-if="data">
        <template v-if="!section"><div class="people-grid"><article><h3>Customers</h3><p>{{data.customers}}</p></article><article><h3>Failed jobs</h3><p>{{data.failedJobs}}</p></article><article v-for="entry in data.appointments" :key="entry._id"><h3>{{entry._id.replaceAll('_',' ')}}</h3><p>{{entry.count}}</p></article></div></template>
        <template v-else-if="section==='appointments'">
          <RouterLink v-if="route.query.appointment" class="text-link" to="/admin/appointments">View all appointments</RouterLink>
          <AppButton small v-if="writable" @click="create=!create">{{create?'Close booking form':'Create booking'}}</AppButton>
          <AppForm v-if="create" class="panel compact" @submit.prevent="addBooking">
            <label>Service<select v-model="booking.serviceId" required><option value="">Choose service</option><option v-for="item in services.filter((item)=>item.active)" :key="item._id" :value="item._id">{{item.name}}</option></select></label>
            <label>Date<input v-model="booking.date" type="date" :min="lagosDate()" required></label>
            <label>Time (WAT)<select v-model="booking.choice" required><option value="">Choose time</option><option v-for="item in times" :key="item.start+item.specialistId" :value="item.start+'|'+item.specialistId">{{formatTime.format(new Date(item.start))}} · {{item.specialistName}}</option></select></label>
            <label>Name<input v-model.trim="booking.name" required minlength="2"></label><label>Email<input v-model.trim="booking.email" type="email" required></label>
            <AppButton small :disabled="busy" type="submit">Create confirmed booking</AppButton>
          </AppForm>
          <p v-if="!data.items.length">No appointments{{appointmentFilter==='all'?'':' in this view'}}.</p>
          <AppointmentCard v-for="item in data.items" :key="item._id" :item="item" :rules="rules" admin :can-write="writable" @updated="update"/>
        </template>
        <template v-else-if="section==='schedules'">
          <p>Weekly hours are in WAT. Add a dated exception with empty hours to mark a day off.</p>
          <ul class="admin-list"><li v-for="item in data.items" :key="item._id"><button class="text-link" type="button" aria-haspopup="dialog" @click="editSchedule(item.specialist)">{{people.find((person)=>person._id===item.specialist)?.name || item.specialist}}</button><span>{{item.weekly.length}} working days · {{item.exceptions.length}} exceptions</span></li></ul>
          <label v-if="writable">Select specialist<select :value="scheduleSpec" @change="editSchedule($event.target.value)"><option value="">Choose specialist</option><option v-for="person in people" :key="person._id" :value="person._id">{{person.name}}</option></select></label>
          <AppModal v-if="scheduleSpec" ref="scheduleDialog" :title="'Schedule · '+(people.find((person)=>person._id===scheduleSpec)?.name || 'Specialist')" wide @request-close="closeSchedule">
            <AppForm class="panel" @submit.prevent="saveSchedule">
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
              <p v-if="error" class="error" role="alert">{{error}}</p>
              <div class="actions modal-actions">
                <button class="text-link" type="button" :disabled="busy" @click="closeSchedule">{{writable?'Cancel':'Close'}}</button>
                <AppButton small v-if="writable" :disabled="busy" type="submit">Save schedule</AppButton>
              </div>
            </AppForm>
          </AppModal>
        </template>
        <template v-else-if="section==='integrations'">
          <dl class="integration-list"><div><dt>Payments</dt><dd>{{data.payment}}</dd></div><div><dt>Email</dt><dd>{{data.email}}</dd></div><div><dt>Calendar</dt><dd>{{data.calendar}}</dd></div><div v-if="savedCalendarName"><dt>Saved studio calendar</dt><dd>{{savedCalendarName}}</dd></div></dl>
          <div v-if="writable" class="actions"><AppButton small v-if="['Google disconnected','Google reconnect required'].includes(data.calendar)" :disabled="busy" @click="google('connect')">{{data.calendar==='Google reconnect required'?'Reconnect Google Calendar':'Connect Google Calendar'}}</AppButton><template v-if="data.calendar==='Google connected'"><button class="text-link" :disabled="busy" @click="google('disconnect')">Disconnect Google</button><label>Studio calendar<select v-model="calendar" :disabled="busy"><option value="">Choose calendar</option><option v-for="entry in calendars" :key="entry.id" :value="entry.id">{{entry.summary}}</option></select></label><AppButton small v-if="calendar && calendar!==data.calendarId" :disabled="busy" @click="google('calendar')">{{busy?'Saving…':'Save calendar'}}</AppButton></template><button v-if="data.calendarId && data.calendar==='Google connected'" class="text-link" :disabled="busy" @click="google('sync')">Queue calendar sync</button></div>
          <ul v-if="data.calendarSync?.length" class="admin-list" aria-label="Upcoming calendar sync status">
            <li v-for="entry in data.calendarSync" :key="entry._id"><span>{{entry._id}}</span><span>{{entry.count}}</span></li>
          </ul>
          <h3>Failed jobs</h3><p v-if="!data.failedJobs.length">No failed jobs.</p><ul class="admin-list"><li v-for="job in data.failedJobs" :key="job._id"><span>{{job.type}}</span><span>{{job.attempts}} attempts</span></li></ul>
        </template>
        <template v-else-if="fields.length">
          <AppButton small v-if="writable && section!=='settings'" :aria-haspopup="catalogueActions?'dialog':undefined" @click="edit()">Add {{section==='categories'?'category':section.slice(0,-1)}}</AppButton>
          <ul v-if="section!=='settings'" class="admin-list">
            <li v-for="item in data.items" :key="item._id">
              <span>{{item.name}} · {{item.active?'Active':'Archived'}}<small v-if="section==='categories'" class="block">{{item.activeServices}} active · {{item.archivedServices}} archived services</small></span>
              <div v-if="writable" class="actions">
                <button class="text-link" type="button" :aria-haspopup="catalogueActions?'dialog':undefined" @click="edit(item)">Edit</button>
                <button v-if="item.active" class="text-link" type="button" @click="section==='categories'?confirmCatalogueActionFor(item,'archive'):archive(item)">Archive</button>
                <button v-if="catalogueActions && !item.active" class="text-link" type="button" :disabled="busy" @click="restore(item)">Restore</button>
                <button v-if="catalogueActions" class="text-link" type="button" aria-haspopup="dialog" :disabled="busy" @click="confirmCatalogueActionFor(item,'delete')">Delete</button>
              </div>
            </li>
          </ul>
          <component :is="serviceModal?AppModal:'div'" v-if="editId" ref="serviceDialog" :title="serviceModal?(editId==='new'?'Add ':'Edit ')+recordType:undefined" @request-close="closeServiceEditor">
          <AppForm class="panel compact" @submit.prevent="save">
            <label v-for="field in fields" :key="field.key" :class="{check:field.type==='checkbox'}">{{field.label}}
              <textarea v-if="field.type==='textarea'" v-model="form[field.key]" required :disabled="!writable"/>
              <select v-else-if="field.type==='category'" v-model="form[field.key]" required><option value="">Choose category</option><option v-for="entry in categories" :key="entry._id" :value="entry._id">{{entry.name}}</option></select>
              <select v-else-if="field.type==='services'" v-model="form[field.key]" multiple><option v-for="entry in services" :key="entry._id" :value="entry._id">{{entry.name}}</option></select>
              <input v-else-if="field.type==='checkbox'" v-model="form[field.key]" type="checkbox">
              <input v-else-if="field.type==='number'" v-model.number="form[field.key]" type="number" :min="field.min ?? 0" :max="field.max" :step="field.step ?? 1" required :disabled="!writable">
              <input v-else v-model.trim="form[field.key]" required :disabled="!writable">
            </label>
            <p v-if="serviceModal && error" class="error" role="alert">{{error}}</p>
            <div v-if="writable" class="actions" :class="{'modal-actions':serviceModal}">
              <button v-if="serviceModal" type="button" class="text-link" :disabled="busy" @click="closeServiceEditor">Cancel</button>
              <AppButton small :disabled="busy" type="submit">{{serviceModal && editId==='new'?'Create '+recordType:'Save changes'}}</AppButton>
            </div>
          </AppForm>
          </component>
          <AppModal v-if="deleteTarget" ref="deleteDialog" :title="(deleteTarget.kind==='archive'?'Archive ':'Delete ')+recordType+'?'" @request-close="!busy && closeDeleteDialog()">
            <p>{{deleteTarget.kind==='archive'?'Archive':'Permanently delete'}} <strong>{{deleteTarget.item.name}}</strong>?</p>
            <p v-if="error" class="error" role="alert">{{error}}</p>
            <template #actions>
              <button class="text-link" type="button" autofocus :disabled="busy" @click="closeDeleteDialog">Cancel</button>
              <AppButton small type="button" :disabled="busy" @click="confirmCatalogueAction">{{busy?'Working…':(deleteTarget.kind==='archive'?'Archive ':'Delete ')+recordType}}</AppButton>
            </template>
          </AppModal>
        </template>
        <ul v-else class="admin-list"><li v-for="item in data.items" :key="item._id"><span>{{section==='customers'?item.name:item.action}}</span><span>{{section==='customers'?item.email+(item.verified?' · Verified':' · Unverified'):new Date(item.createdAt).toLocaleString('en-NG',{timeZone:'Africa/Lagos'})+' WAT'}}</span></li></ul>
        <p v-if="data.items && !data.items.length">No records found.</p>
        <div v-if="data.total>25" class="actions"><button class="text-link" :disabled="busy || page<=1" @click="page--">Previous</button><span>Page {{page}}</span><button class="text-link" :disabled="busy || page*25>=data.total" @click="page++">Next</button></div>
      </template>
      <button v-else-if="error" class="text-link" @click="fetchData">Retry</button>
    </template>
    <AppModal v-if="discardTarget" ref="discardDialog" title="Discard unsaved changes?" @request-close="keepEditing">
      <p>Your edits will be lost if you close this form.</p>
      <template #actions>
        <button class="text-link" type="button" @click="discardChanges">Discard changes</button>
        <AppButton small type="button" autofocus @click="keepEditing">Keep editing</AppButton>
      </template>
    </AppModal>
  </section>
</template>
