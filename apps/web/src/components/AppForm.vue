<script setup>
defineProps({centered:Boolean})
</script>

<template>
  <form class="fields" :class="{'form-centered':centered}">
    <slot />
  </form>
</template>
