<script setup>
import { RouterLink } from 'vue-router'

defineProps({
  to:[String,Object],
  href:String,
  type:{type:String,default:'button'},
  small:Boolean,
  variant:{type:String,default:'primary'}
})
</script>

<template>
  <component
    :is="to ? RouterLink : href ? 'a' : 'button'"
    v-bind="to ? {to} : href ? {href} : {type}"
    :class="[variant==='text'?'text-link':'button',{small}]"
  >
    <slot />
  </component>
</template>
