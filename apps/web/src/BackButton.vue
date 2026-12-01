<script setup>
import { useRouter } from 'vue-router'

const props=defineProps({fallback:{type:String,required:true}})
const router=useRouter()
function goBack() {
  if (router.options.history.state.back) router.back()
  else router.replace(props.fallback)
}
</script>

<template>
  <button class="text-link" type="button" @click="goBack"><span aria-hidden="true">←&nbsp;</span>Back</button>
</template>
