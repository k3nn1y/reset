import { catalogue, slug } from '@reset/contracts'
import { Category, Service, Specialist, Schedule } from './models.js'
const descriptions = [
  ['A considered cut shaped around your texture, routine and preferred finish.','A precise trim and line-up with a warm towel finish.','A tailored haircut and balanced beard shape in one visit.','A wash and finish shaped around your natural texture.','A conditioning treatment and finish for dry or stressed hair.'],
  ['A gentle cleanse, massage and moisturising finish tailored to your skin.','A longer session focused on cleansing and congested areas.','Nail shaping, cuticle care and a clean finish.','Foot soak, nail care and a softening finish.'],
  ['A slow, steady massage with gentle to medium pressure.','Focused massage with firmer pressure across preferred areas.','Gentle full-body exfoliation and a moisturising finish.','A quiet seated massage for the scalp, neck and shoulders.']
]
export async function seedCatalogue() {
  const groups = []
  for (const [index,[name, entries]] of catalogue.entries()) {
    const category = await Category.findOneAndUpdate({slug:slug(name)},{$setOnInsert:{name,active:true}},{upsert:true,returnDocument:'after'})
    const services = []
    for (const [i,[title,durationMinutes,price]] of entries.entries()) {
      const service = await Service.findOneAndUpdate({slug:slug(title)},{$setOnInsert:{name:title,durationMinutes,priceKobo:price*100,category:category.id,description:descriptions[index][i],active:true}},{upsert:true,returnDocument:'after',runValidators:true})
      services.push(service.id)
    }
    groups.push(services)
  }
  const people = [
    ['Timi Adebayo','Timi works with natural texture and shapes cuts around everyday routines.',groups[0],[1,2,3,4,5,6],'09:00','18:00'],
    ['Zainab Bello','Zainab enjoys careful, unhurried skin and nail treatments.',groups[1],[0,1,2,4,5,6],'10:00','19:00'],
    ['Chidi Okafor','Chidi adapts pressure and pace to each guest’s preferences.',groups[2],[0,2,3,4,5,6],'11:00','20:00'],
    ['Amara Eze','Amara specialises in simple finishes, nail care and scalp massage.',[...groups[0].slice(0,4),...groups[1].slice(2),groups[2][3]],[0,1,3,4,5,6],'09:00','17:00']
  ]
  for (const [name,bio,services,days,start,end] of people) {
    const specialist = await Specialist.findOneAndUpdate({slug:slug(name)},{$setOnInsert:{name,bio,services,active:true}},{upsert:true,returnDocument:'after'})
    await Schedule.updateOne({specialist:specialist.id},{$setOnInsert:{weekly:days.map((day)=>({day,hours:[{start,end}],breaks:[{start:'13:00',end:'14:00'}]})),exceptions:[]}},{upsert:true})
  }
}
