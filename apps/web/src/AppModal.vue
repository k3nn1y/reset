<script setup>
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'

defineProps({title:{type:String,required:true},wide:Boolean})
const emit=defineEmits(['request-close'])
const dialog=ref(null)
const titleId=useId()

function close() {
  if (dialog.value?.open) dialog.value.close()
}
onMounted(()=>dialog.value.showModal())
onBeforeUnmount(close)
defineExpose({close})
</script>

<template>
  <dialog ref="dialog" class="admin-dialog" :class="{'admin-dialog-wide':wide}" :aria-labelledby="titleId" @cancel.prevent="emit('request-close')">
    <h2 :id="titleId">{{title}}</h2>
    <slot />
    <div v-if="$slots.actions" class="actions modal-actions mt-4"><slot name="actions" /></div>
  </dialog>
</template>
