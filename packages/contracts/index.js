export const studioLocation = 'Abuja, Nigeria'
export const timezone = 'Africa/Lagos'
export const depositRate = 25
export const catalogue = [
  ['Grooming', [['Haircut',45,6000],['Beard sculpting',30,3750],['Haircut & beard',60,8500],['Hair styling',60,10000],['Hair treatment',60,12500]]],
  ['Skin & beauty',[['Deep cleansing facial',75,20000],['Manicure',45,6000],['Pedicure',60,9000]]],
  ['Body & wellness',[['Relaxation massage',60,35000],['Deep tissue massage',60,45000],['Body exfoliation',45,25000],['Scalp massage',30,15000]]]
]
export const slug = (value) => value.toLowerCase().replaceAll(' & ', ' ').replaceAll(' ', '-')
export const money = (kobo) => new Intl.NumberFormat('en-NG',{style:'currency',currency:'NGN',maximumFractionDigits:2}).format(kobo/100)
