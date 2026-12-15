<script setup>
defineOptions({name:'ContactPage'})
import { ref } from 'vue'
import { studioLocation } from '@reset/contracts'
import AppForm from '../components/AppForm.vue'
import AppButton from '../components/AppButton.vue'
import { request } from '../api.js'

const photo='/studio.png'
const contactFields=ref({email:'',message:''})
const contactResult=ref(''),contactError=ref(''),contactPending=ref(false)
const contactEmailError=ref('')
let contactKey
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
</script>

<template>
  <section class="wrap section contact-page">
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
</template>
