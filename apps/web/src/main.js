import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import Home from './views/Home.vue'
import Services from './views/Services.vue'
import Service from './views/Service.vue'
import Studio from './views/Studio.vue'
import Specialists from './views/Specialists.vue'
import Contact from './views/Contact.vue'
import NotFound from './views/NotFound.vue'
import Booking from './views/Booking.vue'
import Account from './views/Account.vue'
import Admin from './views/Admin.vue'
import Notifications from './components/Notifications.vue'
import { session } from './api.js'
import './style.css'
const pages=[
  {path:'/',name:'Home',component:Home},
  {path:'/services',name:'Services',component:Services},
  {path:'/services/:slug',name:'Service',component:Service},
  {path:'/studio',name:'Studio',component:Studio},
  {path:'/specialists',name:'Specialists',component:Specialists},
  {path:'/contact',name:'Contact',component:Contact}
]
const auth=[['/account','Your account'],['/login','Sign in'],['/signup','Create account'],['/forgot-password','Forgot password'],['/reset-password','Reset password'],['/verify-email','Verify email'],['/manage/:id','Manage appointment']]
const router=createRouter({
  history:createWebHistory(),
  routes:[...pages,...auth.map(([path,name])=>({path,name,component:Account})),{path:'/notifications',name:'Notifications',component:Notifications},{path:'/booking',name:'Book a visit',component:Booking},{path:'/admin/:section?',name:'Studio admin',component:Admin},{path:'/:pathMatch(.*)*',name:'Page not found',component:NotFound}],
  scrollBehavior(to,from,saved){return saved || (to.path!==from.path?{top:0}:null)}
})
const pinia=createPinia()
const root=createApp(App).use(pinia).use(router)
router.afterEach(async (to,from)=>{
  document.title=to.path==='/'?'Reset Studio — Care, considered.':to.name+' | Reset Studio'
  if (from.name && to.path!==from.path) {
    await nextTick()
    document.querySelector('main')?.focus({preventScroll:true})
  }
})
await router.isReady()
root.mount('#app')
session(pinia).restore()
