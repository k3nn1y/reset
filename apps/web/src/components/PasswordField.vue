<script setup>
import { ref,useId } from 'vue'

defineOptions({inheritAttrs:false})
const password=defineModel({type:String,required:true})
const visible=ref(false)
const inputId=useId()
</script>

<template>
  <div class="password-field">
    <label :for="inputId">Password</label>
    <div class="password-field-control">
      <input v-bind="$attrs" :id="inputId" v-model="password" :type="visible?'text':'password'">
      <button type="button" class="password-toggle" :aria-label="visible?'Hide password':'Show password'" :aria-controls="inputId" @click="visible=!visible">
        <span class="password-eye" :class="{'password-eye-hidden':!visible}" aria-hidden="true"><span></span></span>
      </button>
    </div>
  </div>
</template>
