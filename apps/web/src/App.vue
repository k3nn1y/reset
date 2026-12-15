<script setup>
import AppButton from './components/AppButton.vue'
import { ref,watch } from 'vue'
import { useRoute } from 'vue-router'
import { studioLocation } from '@reset/contracts'
import { session } from './api.js'
import Notifications from './components/Notifications.vue'
const route=useRoute()
const store=session()
const open=ref(false)
watch(()=>route.path,()=>{open.value=false})
</script>

<template>
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header">
    <div class="wrap header-inner">
      <RouterLink class="brand" to="/" aria-label="Reset home">reset<span>.</span></RouterLink>
      <button class="menu-toggle" type="button" aria-controls="site-nav" :aria-expanded="open" @click="open=!open">{{open?'Close':'Menu'}}</button>
      <nav id="site-nav" aria-label="Main navigation" :class="{open}">
        <RouterLink to="/services">Services</RouterLink>
        <RouterLink to="/studio">Studio</RouterLink>
        <RouterLink to="/specialists">Specialists</RouterLink>
        <RouterLink to="/contact">Contact</RouterLink>
        <RouterLink :to="store.user?.role==='admin'?'/admin':store.user?'/account':'/login'">{{store.user?.role==='admin'?'Admin':store.user?'Account':'Sign in'}}</RouterLink>
      </nav>
      <Notifications compact />
      <AppButton small to="/booking" class="header-book">Book a visit <span aria-hidden="true">↗</span></AppButton>
    </div>
  </header>
  <main id="main" tabindex="-1"><RouterView v-slot="{Component,route:current}"><component :is="Component" :key="current.name+'-'+(current.params.slug||current.params.id||'')" /></RouterView></main>
  <footer class="site-footer">
    <div class="wrap footer-grid">
      <div><RouterLink class="brand" to="/">reset<span>.</span></RouterLink><p>Care, considered.</p></div>
      <div><strong>Studio</strong><p>{{studioLocation}}<br>Daily, 09:00–20:00 WAT</p></div>
      <div><strong>Explore</strong><p><RouterLink to="/services">Services</RouterLink><br><RouterLink to="/contact">Contact</RouterLink></p></div>
    </div>
    <div class="wrap footer-note">A fictional studio and portfolio demonstration.</div>
  </footer>
</template>
