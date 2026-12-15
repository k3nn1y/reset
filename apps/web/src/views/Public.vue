<script setup>
import AppForm from '../components/AppForm.vue'
import AppButton from '../components/AppButton.vue'
defineOptions({name:'PublicPage'})
import { computed,onMounted,ref } from 'vue'
import { useRoute } from 'vue-router'
import { catalogue,money,slug,studioLocation } from '@reset/contracts'
import { request } from '../api.js'
const route=useRoute()
const groups=ref(catalogue.map(([name])=>({name,slug:slug(name),_id:slug(name)})))
const services=ref(catalogue.flatMap(([group,entries])=>entries.map(([name,durationMinutes,price])=>({name,slug:slug(name),durationMinutes,priceKobo:price*100,category:slug(group)}))))
const people=ref([])
const filter=computed(()=>route.query.category || '')
const shown=computed(()=>services.value.filter((item)=>!filter.value || groups.value.find((group)=>group._id===item.category)?.slug===filter.value))
const selected=computed(()=>['haircut','deep-cleansing-facial','relaxation-massage'].map((key)=>services.value.find((entry)=>entry.slug===key)).filter(Boolean))
const detail=ref(null)
const contactFields=ref({email:'',message:''})
const contactResult=ref(''),contactError=ref(''),contactPending=ref(false)
const contactEmailError=ref('')
let contactKey
const error=ref('')
const loading=ref(false)
const photo='/studio.png'
async function load() {
  error.value=''
  loading.value=true
  try {
    if (['Home','Services'].includes(route.name)) {
      const [categories,menu]=await Promise.all([request('/categories'),request('/services')])
      groups.value=categories
      services.value=menu
    }
    if (route.name==='Service') detail.value=await request('/services/'+encodeURIComponent(route.params.slug))
    if (['Home','Specialists'].includes(route.name)) people.value=await request('/specialists')
  } catch (failure) { error.value=failure.message }
  finally { loading.value=false }
}
function checkContactEmail(input) {
  if (input.validity.valueMissing) contactEmailError.value='Enter your email address.'
  else if (!input.validity.valid) contactEmailError.value='Enter a valid email address.'
  else if (!input.value.trim().toLowerCase().endsWith('.test')) contactEmailError.value='Use a fictional email address ending in .test.'
  else contactEmailError.value=''
}
function editContactEmail(event) {
  contactKey=null
  if (contactEmailError.value) checkContactEmail(event.currentTarget)
}
async function submitContact(event) {
  checkContactEmail(event.currentTarget.querySelector('input[type="email"]'))
  if (contactEmailError.value) return
  contactPending.value=true
  contactResult.value=''
  contactError.value=''
  contactKey ??= crypto.randomUUID()
  try {
    const result=await request('/contact',{method:'POST',publicOnly:true,key:contactKey,body:contactFields.value})
    contactFields.value={email:'',message:''}
    contactKey=null
    contactResult.value=result.status==='queued'
      ? 'Demo message queued for testing. No message will reach a real inbox.'
      : 'Demo submission complete. No email was queued.'
  } catch (failure) {
    contactError.value=failure.message
  } finally {
    contactPending.value=false
  }
}
onMounted(load)
</script>

<template>
  <template v-if="route.name==='Home'">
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
  <section v-else-if="route.name==='Contact'" class="wrap section contact-page">
    <header class="contact-intro">
      <h1>Contact</h1>
    </header>
    <div class="contact-grid">
      <div class="contact-info">
        <div class="contact-hours">
          <h2>Studio hours</h2>
          <p>Daily <span aria-hidden="true">·</span> 09:00–20:00 WAT</p>
        </div>
        <dl class="contact-methods">
          <div><dt>Location</dt><dd>{{studioLocation}}</dd></div>
          <div><dt>Phone</dt><dd>+234 XXX XXX XXXX</dd></div>
          <div><dt>Email</dt><dd>delivered@resend.dev <span class="contact-note">(delivery simulator)</span></dd></div>
        </dl>
        <p class="contact-note">Illustrative contact details for this portfolio demo.</p>
        <AppForm class="contact-form" @submit.prevent="submitContact">
          <h2>Try the contact form</h2>
          <p>Use an email ending in .test and a fictional message.</p>
          <label>Email<input v-model.trim="contactFields.email" type="email" maxlength="254" autocomplete="off" placeholder="you@example.test" required :disabled="contactPending" :aria-invalid="!!contactEmailError" :aria-describedby="contactEmailError ? 'contact-email-error' : undefined" @blur="checkContactEmail($event.currentTarget)" @input="editContactEmail"></label>
          <p v-if="contactEmailError" id="contact-email-error" class="error" role="alert">{{contactEmailError}}</p>
          <label>Message<textarea v-model.trim="contactFields.message" maxlength="1000" required :disabled="contactPending" @input="contactKey=null"></textarea></label>
          <AppButton small type="submit" :disabled="contactPending">{{contactPending?'Submitting…':'Submit demo message'}}</AppButton>
          <p v-if="contactResult" role="status">{{contactResult}}</p>
          <p v-if="contactError" class="error" role="alert">{{contactError}}</p>
        </AppForm>
      </div>
      <div class="contact-booking">
        <img :src="photo" alt="" aria-hidden="true">
        <div class="contact-booking-copy">
          <h2>Try a demo booking</h2>
          <p>Choose a service and time, then simulate your deposit. Use fictional contact details.</p>
          <AppButton to="/booking">Start a demo booking <span aria-hidden="true">↗</span></AppButton>
        </div>
      </div>
    </div>
  </section>
  <section v-else class="wrap section interior">
    <template v-if="route.name==='Services'">
      <p class="eyebrow">Grooming and wellness</p><h1>Services</h1><p class="lede">Explore the menu by category. Prices are in naira and include the full treatment.</p>
      <nav class="chips" aria-label="Service categories"><RouterLink to="/services" :aria-current="!filter?'page':undefined">All services</RouterLink><RouterLink v-for="group in groups" :key="group.slug" :to="{path:'/services',query:{category:group.slug}}" :aria-current="filter===group.slug?'page':undefined">{{group.name}}</RouterLink></nav>
      <ul class="menu-list"><li v-for="item in shown" :key="item.slug"><RouterLink :to="'/services/'+item.slug"><span>{{item.name}}</span><small>{{item.durationMinutes}} min</small><span>{{money(item.priceKobo)}}</span><span aria-hidden="true">↗</span></RouterLink></li></ul>
      <p v-if="!loading && !shown.length">No services in this category.</p>
    </template>
    <template v-else-if="route.name==='Service'">
      <RouterLink class="text-link" to="/services">← All services</RouterLink>
      <template v-if="detail"><h1>{{detail.name}}</h1><p class="lede">{{detail.description}}</p><p>{{detail.durationMinutes}} min · {{money(detail.priceKobo)}}</p><AppButton :to="{path:'/booking',query:{service:detail.slug}}">Book this service ↗</AppButton></template>
    </template>
    <template v-else-if="route.name==='Studio'">
      <p class="eyebrow">Abuja</p><h1>The studio</h1><p class="lede">Reset is a fictional gender-neutral grooming and wellness studio.</p>
      <figure class="interior-photo"><img :src="photo" alt="An illustration of the fictional studio’s warm, sunlit interior"></figure>
      <div class="studio-intro"><h2>Care at your pace.</h2><div><p>From a precise cut to an unhurried massage, the menu makes room for different routines and preferences. Choose a specialist or take the first available appointment.</p><RouterLink class="text-link" to="/specialists">Meet the specialists ↗</RouterLink></div></div>
    </template>
    <template v-else-if="route.name==='Specialists'">
      <h1>Specialists</h1><p class="lede">Meet the fictional practitioners featured in this studio demonstration.</p>
      <div class="people-grid"><article v-for="person in people" :key="person._id"><div class="specialist-heading">
          <span class="specialist-avatar" aria-hidden="true"></span>
          <h3>{{person.name}}</h3>
        </div><p>{{person.bio}}</p><RouterLink class="text-link" :to="{path:'/booking',query:{specialist:person._id}}">See availability ↗</RouterLink></article></div>
    </template>
    <template v-else><h1>Page not found</h1><RouterLink class="text-link" to="/">Return home</RouterLink></template>
    <p v-if="loading" role="status">Loading…</p><p v-if="error" class="notice" role="status">{{error}} <button class="text-link" @click="load">Retry</button></p>
  </section>
</template>
