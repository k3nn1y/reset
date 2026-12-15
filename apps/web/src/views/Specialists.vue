<script setup>
defineOptions({name:'SpecialistsPage'})
import { onMounted,ref } from 'vue'
import { request } from '../api.js'

const people=ref([])
const error=ref(''),loading=ref(false)
async function load() {
  error.value=''
  loading.value=true
  try { people.value=await request('/specialists') }
  catch (failure) { error.value=failure.message }
  finally { loading.value=false }
}
onMounted(load)
</script>

<template>
  <section class="wrap section interior">
    <h1>Specialists</h1><p class="lede">Meet the fictional practitioners featured in this studio demonstration.</p>
    <div class="people-grid">
      <article v-for="person in people" :key="person._id">
        <div class="specialist-heading">
          <span class="specialist-avatar" aria-hidden="true"></span>
          <h3>{{person.name}}</h3>
        </div>
        <p>{{person.bio}}</p>
        <RouterLink class="text-link" :to="{path:'/booking',query:{specialist:person._id}}">See availability ↗</RouterLink>
      </article>
    </div>
    <p v-if="loading" role="status">Loading…</p>
    <p v-if="error" class="notice" role="status">{{error}} <button class="text-link" @click="load">Retry</button></p>
  </section>
</template>
