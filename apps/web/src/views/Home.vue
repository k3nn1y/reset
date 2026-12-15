<script setup>
defineOptions({name:'HomePage'})
import AppButton from '../components/AppButton.vue'
import { request } from '../api.js'
import { computed,onMounted,ref } from 'vue'
import { money } from '@reset/contracts'
import { useCatalogue } from '../useCatalogue.js'

const {groups,services,loadCatalogue}=useCatalogue()
const people=ref([])
const selected=computed(()=>['haircut','deep-cleansing-facial','relaxation-massage'].map((key)=>services.value.find((entry)=>entry.slug===key)).filter(Boolean))
const error=ref(''),loading=ref(false)
const photo='/studio.png'
async function load() {
  error.value=''
  loading.value=true
  try {
    await loadCatalogue()
    people.value=await request('/specialists')
  } catch (failure) { error.value=failure.message }
  finally { loading.value=false }
}
onMounted(load)
</script>

<template>
    <section class="wrap hero">
      <div class="hero-copy">
        <p class="eyebrow">Abuja</p>
        <h1>Care,<br><em>considered.</em></h1>
        <p class="lede">A grooming and wellness studio for a good cut, a quiet treatment, or an hour to yourself.</p>
        <div class="actions"><AppButton to="/booking">Book a visit <span aria-hidden="true">↗</span></AppButton><RouterLink class="text-link" to="/services">Explore services</RouterLink></div>
      </div>
      <figure class="hero-photo"><img :src="photo" alt="Olive salon chairs and arched mirrors in a sunlit, walnut-lined studio" fetchpriority="high"></figure>
    </section>
    <section class="service-band">
      <div class="wrap section">
        <div class="section-head"><div><p class="eyebrow">Services</p><h2>Find your reset.</h2></div><RouterLink class="text-link" to="/services">View all services ↗</RouterLink></div>
        <div class="category-grid">
          <RouterLink v-for="group in groups" :key="group.slug" :to="{path:'/services',query:{category:group.slug}}"><span>{{group.name}}</span><span aria-hidden="true">↗</span></RouterLink>
        </div>
        <ul class="menu-list">
          <li v-for="item in selected" :key="item.slug"><RouterLink :to="'/services/'+item.slug"><span>{{item.name}}</span><small>{{item.durationMinutes}} min</small><span>{{money(item.priceKobo)}}</span><span aria-hidden="true">↗</span></RouterLink></li>
        </ul>
      </div>
    </section>
    <section class="wrap section studio-intro">
      <div><p class="eyebrow">The studio</p><h2>Room to slow down.</h2></div>
      <div><p>A quiet space for everyday care in Abuja. Come for grooming, skin and nail care, or body treatments, with time set aside for your preferences.</p><RouterLink class="text-link" to="/studio">About the studio ↗</RouterLink></div>
    </section>
    <section class="wrap section people-section">
      <div class="section-head"><h2>Our specialists</h2><RouterLink class="text-link" to="/specialists">Meet the team ↗</RouterLink></div>
      <div class="people-grid"><article v-for="person in people" :key="person._id"><div class="specialist-heading">
          <span class="specialist-avatar" aria-hidden="true"></span>
          <h3>{{person.name}}</h3>
        </div><p>{{person.bio}}</p></article></div>
      <p v-if="loading" role="status">Loading specialists…</p><p v-if="error" class="notice" role="status">{{error}} <button class="text-link" @click="load">Retry</button></p>
    </section>
    <section class="booking-band"><div class="wrap section section-head"><h2>Make time for care.</h2><AppButton to="/booking">Book a visit ↗</AppButton></div></section>
</template>
