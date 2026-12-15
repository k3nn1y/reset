<script setup>
defineOptions({name:'ServicePage'})
import { onMounted,ref } from 'vue'
import { useRoute } from 'vue-router'
import { money } from '@reset/contracts'
import AppButton from '../components/AppButton.vue'
import { request } from '../api.js'

const route=useRoute()
const detail=ref(null)
const error=ref(''),loading=ref(false)
async function load() {
  error.value=''
  loading.value=true
  try { detail.value=await request('/services/'+encodeURIComponent(route.params.slug)) }
  catch (failure) { error.value=failure.message }
  finally { loading.value=false }
}
onMounted(load)
</script>

<template>
  <section class="wrap section interior">
    <RouterLink class="text-link" to="/services">← All services</RouterLink>
    <template v-if="detail"><h1>{{detail.name}}</h1><p class="lede">{{detail.description}}</p><p>{{detail.durationMinutes}} min · {{money(detail.priceKobo)}}</p><AppButton :to="{path:'/booking',query:{service:detail.slug}}">Book this service ↗</AppButton></template>
    <p v-if="loading" role="status">Loading…</p>
    <p v-if="error" class="notice" role="status">{{error}} <button class="text-link" @click="load">Retry</button></p>
  </section>
</template>
