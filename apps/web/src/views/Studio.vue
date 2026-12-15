<script setup>
defineOptions({name:'StudioPage'})
const photo='/studio.png'
</script>

<template>
  <section class="wrap section interior">
    <p class="eyebrow">Abuja</p><h1>The studio</h1><p class="lede">Reset is a fictional gender-neutral grooming and wellness studio.</p>
    <figure class="interior-photo"><img :src="photo" alt="An illustration of the fictional studio’s warm, sunlit interior"></figure>
    <div class="studio-intro"><h2>Care at your pace.</h2><div><p>From a precise cut to an unhurried massage, the menu makes room for different routines and preferences. Choose a specialist or take the first available appointment.</p><RouterLink class="text-link" to="/specialists">Meet the specialists ↗</RouterLink></div></div>
  </section>
</template>
