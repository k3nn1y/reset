export const groups={
  categories:[{key:'name',label:'Name'},{key:'active',label:'Active',type:'checkbox'}],
  services:[{key:'name',label:'Name'},{key:'category',label:'Category',type:'category'},{key:'description',label:'Description',type:'textarea'},{key:'priceKobo',label:'Price in kobo',type:'number'},{key:'durationMinutes',label:'Duration in minutes',type:'number'},{key:'active',label:'Active',type:'checkbox'}],
  specialists:[{key:'name',label:'Name'},{key:'bio',label:'Biography',type:'textarea'},{key:'services',label:'Services',type:'services'},{key:'active',label:'Active',type:'checkbox'}],
  settings:[{key:'leadHours',label:'Minimum lead time (hours)',type:'number'},{key:'horizonDays',label:'Booking horizon (days)',type:'number'},{key:'changeHours',label:'Change deadline (hours)',type:'number'},{key:'refundPolicy',label:'Refund and change policy',type:'textarea'}]
}
export const clean=(fields,source={})=>Object.fromEntries(fields.map(({key,type})=>[key,source[key]??({checkbox:true,services:[],number:0}[type]??'')]))
