import { ref } from 'vue'
import { catalogue,slug } from '@reset/contracts'
import { request } from './api.js'

export function useCatalogue() {
  const groups=ref(catalogue.map(([name])=>({name,slug:slug(name),_id:slug(name)})))
  const services=ref(catalogue.flatMap(([group,entries])=>entries.map(([name,durationMinutes,price])=>({name,slug:slug(name),durationMinutes,priceKobo:price*100,category:slug(group)}))))
  async function loadCatalogue() {
    const [categories,menu]=await Promise.all([request('/categories'),request('/services')])
    groups.value=categories
    services.value=menu
  }
  return {groups,services,loadCatalogue}
}
