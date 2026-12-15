<script setup>
defineOptions({name:'ServicesPage'})
import { computed,onMounted,ref } from 'vue'
import { money } from '@reset/contracts'
import { useCatalogue } from '../useCatalogue.js'
import { useRoute } from 'vue-router'

const route=useRoute()
const {groups,services,loadCatalogue:loadPage}=useCatalogue()
const filter=computed(()=>route.query.category || '')
const shown=computed(()=>services.value.filter((item)=>!filter.value || groups.value.find((group)=>group._id===item.category)?.slug===filter.value))
const error=ref(''),loading=ref(false)
async function load() {
  error.value=''
  loading.value=true
  try { await loadPage() }
  catch (failure) { error.value=failure.message }
  finally { loading.value=false }
}
onMounted(load)
</script>

<template>
  <section class="wrap section interior">
    <p class="eyebrow">Grooming and wellness</p><h1>Services</h1><p class="lede">Explore the menu by category. Prices are in naira and include the full treatment.</p>
    <nav class="chips" aria-label="Service categories"><RouterLink to="/services" :aria-current="!filter?'page':undefined">All services</RouterLink><RouterLink v-for="group in groups" :key="group.slug" :to="{path:'/services',query:{category:group.slug}}" :aria-current="filter===group.slug?'page':undefined">{{group.name}}</RouterLink></nav>
    <ul class="menu-list"><li v-for="item in shown" :key="item.slug"><RouterLink :to="'/services/'+item.slug"><span>{{item.name}}</span><small>{{item.durationMinutes}} min</small><span>{{money(item.priceKobo)}}</span><span aria-hidden="true">↗</span></RouterLink></li></ul>
    <p v-if="!loading && !shown.length">No services in this category.</p>
    <p v-if="loading" role="status">Loading…</p>
    <p v-if="error" class="notice" role="status">{{error}} <button class="text-link" @click="load">Retry</button></p>
  </section>
</template>
