<script setup>
defineOptions({name:'NotificationCenter'})
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { formatDate, request, session } from '../api.js'

const props=defineProps({compact:Boolean})
const account=session()
const route=useRoute()
const open=ref(false),unreadOnly=ref(false),page=ref(1)
const result=ref(null),loading=ref(false),saving=ref(false),error=ref('')
const bell=ref(null)
const active=computed(()=>Boolean(account.user))
let timer,sequence=0

async function load(quiet=false) {
  if (!active.value) return
  const own=++sequence
  if (!quiet) loading.value=true
  try {
    const data=await request('/notifications?'+new URLSearchParams({
      page:page.value,limit:props.compact?5:15,...(unreadOnly.value?{unread:'true'}:{})
    }))
    if (own===sequence) { result.value=data;error.value='' }
  } catch (failure) {
    if (own===sequence && !quiet) error.value=failure.message
  } finally {
    if (own===sequence) loading.value=false
  }
}
function close(restore=false) {
  open.value=false
  if (restore) bell.value?.focus()
}
function toggle() {
  open.value=!open.value
  if (open.value) load()
}
async function read(item) {
  if (saving.value || item?.readAt) return
  saving.value=true
  try {
    await request(item?'/notifications/'+item._id+'/read':'/notifications/read-all',{method:'POST'})
    if (!item && unreadOnly.value) page.value=1
    await load()
  } catch(failure) { error.value=failure.message }
  finally { saving.value=false }
}
function filter() {
  if (page.value===1) load()
  else page.value=1
}
watch(()=>account.user?.id,()=>{
  clearInterval(timer)
  sequence++
  result.value=null
  error.value=''
  loading.value=false
  close()
  page.value=1
  if (active.value) {
    load(props.compact)
    if (props.compact) timer=setInterval(()=>{if (!document.hidden && !loading.value && !saving.value) load(true)},30_000)
  }
},{immediate:true})
watch(()=>route.fullPath,()=>{
  close()
  if (props.compact && !loading.value && !saving.value) load(true)
})
watch(page,()=>load())
onUnmounted(()=>{sequence++;clearInterval(timer)})
</script>

<template>
  <div v-if="compact && active" class="notification-menu" @keydown.esc.stop="close(true)">
    <button ref="bell" type="button" class="notification-bell" :aria-label="'Notifications, '+(result?.unreadCount??0)+' unread'" :aria-expanded="open" aria-controls="notification-panel" @click="toggle">
      <span class="notification-bell-icon" aria-hidden="true"></span>
      <span v-if="result?.unreadCount" class="notification-count" aria-hidden="true">{{result.unreadCount>99?'99+':result.unreadCount}}</span>
    </button>
    <section v-if="open" id="notification-panel" class="notification-panel panel" aria-label="Recent notifications">
      <div class="section-head">
        <h2>Notifications</h2>
        <button v-if="result?.unreadCount" type="button" class="text-link" :disabled="saving" @click="read()">Mark all read</button>
      </div>
      <p v-if="loading" role="status">Loading notifications…</p>
      <p v-if="error" role="alert">{{error}}</p>
      <p v-else-if="!loading && !result?.items.length">No notifications yet.</p>
      <ul v-if="result?.items.length" class="notification-list">
        <li v-for="item in result.items" :key="item._id">
          <div>
            <RouterLink class="text-link" :to="item.link" @click="read(item)">{{item.title}}</RouterLink>
            <time :datetime="item.createdAt">{{formatDate.format(new Date(item.createdAt))}}</time>
          </div>
          <button v-if="!item.readAt" type="button" class="text-link" :aria-label="'Mark as read: '+item.title" :disabled="saving" @click="read(item)">Mark read</button>
        </li>
      </ul>
      <RouterLink class="text-link" to="/notifications">View notification history</RouterLink>
    </section>
  </div>
  <section v-else-if="!compact" class="wrap section interior">
    <h1>Notifications</h1>
    <p v-if="!active"><RouterLink class="text-link" to="/login">Sign in</RouterLink> to see your notifications.</p>
    <template v-else>
      <div class="actions">
        <label><input v-model="unreadOnly" type="checkbox" @change="filter"> Unread only</label>
        <button v-if="result?.unreadCount" type="button" class="text-link" :disabled="saving" @click="read()">Mark all read</button>
      </div>
      <p v-if="loading" role="status">Loading notifications…</p>
      <p v-if="error" role="alert">{{error}} <button type="button" class="text-link" @click="load()">Retry</button></p>
      <p v-else-if="!loading && !result?.items.length">{{unreadOnly?'No unread notifications on this page.':'No notifications yet.'}}</p>
      <ul v-if="result?.items.length" class="notification-list">
        <li v-for="item in result.items" :key="item._id">
          <div>
            <RouterLink class="text-link" :to="item.link" @click="read(item)">{{item.title}}</RouterLink>
            <time :datetime="item.createdAt">{{formatDate.format(new Date(item.createdAt))}}</time>
          </div>
          <button v-if="!item.readAt" type="button" class="text-link" :aria-label="'Mark as read: '+item.title" :disabled="saving" @click="read(item)">Mark read</button>
        </li>
      </ul>
      <div v-if="page>1 || result?.total>page*15" class="actions">
        <button class="text-link" type="button" :disabled="loading || page===1" @click="page--">Previous</button>
        <span>Page {{page}}</span>
        <button class="text-link" type="button" :disabled="loading || page*15>=result?.total" @click="page++">Next</button>
      </div>
    </template>
  </section>
</template>
