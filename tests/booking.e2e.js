import { expect,test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { timezone } from '@reset/contracts'
test('responsive public menu and mock guest checkout',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  await page.goto('/')
  await expect(page.getByRole('heading',{name:/care, considered/i})).toBeVisible()
  await page.getByRole('button',{name:'Menu'}).click()
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Services'}).click()
  await page.getByRole('link',{name:'Grooming',exact:true}).click()
  await expect(page.getByRole('link',{name:/deep cleansing facial/i})).toHaveCount(0)
  await page.getByRole('link',{name:/beard sculpting/i}).click()
  await page.getByRole('link',{name:/book this service/i}).click()
  await expect(page.getByText('Demo payments only.')).toBeVisible()
  const date=new Date(Date.now()+4*86400_000)
  if(new Intl.DateTimeFormat('en',{timeZone:timezone,weekday:'short'}).format(date)==='Sun') date.setUTCDate(date.getUTCDate()+1)
  await page.getByLabel('Date',{exact:true}).fill(new Intl.DateTimeFormat('sv-SE',{timeZone:timezone,dateStyle:'short'}).format(date))
  await page.getByRole('radio').first().check()
  await page.getByLabel('Name',{exact:true}).fill('Fictional Visitor')
  await page.getByLabel('Email',{exact:true}).fill('visitor-'+randomUUID()+'@example.test')
  await page.getByRole('button',{name:'Hold this time'}).click()
  await page.getByRole('button',{name:'Continue to demo deposit'}).click()
  await page.getByRole('button',{name:'Simulate deposit payment'}).click()
  await expect(page.getByRole('heading',{name:'Your booking is confirmed',exact:true})).toBeVisible()
  await page.getByRole('link',{name:'Manage this appointment'}).click()
  await expect(page.getByRole('heading',{name:'Beard sculpting'})).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading',{name:'Beard sculpting'})).toBeVisible()
  await page.getByRole('button',{name:'Cancel appointment'}).click()
  await page.getByRole('button',{name:'Confirm cancellation'}).click()
  await expect(page.getByText('Cancelled',{exact:true})).toBeVisible()
})

test('contact form confirms a local demo submission',async({page})=>{
  await page.route('**/api/v1/contact',async (route)=>{
    await route.fulfill({status:202,json:{status:'queued'}})
  })
  await page.goto('/contact')
  await expect(page.getByText('delivered@resend.dev')).toBeVisible()
  await expect(page.getByText('+234 XXX XXX XXXX',{exact:true})).toBeVisible()
  const emailInput=page.getByLabel('Email',{exact:true})
  await emailInput.focus()
  await emailInput.press('Tab')
  await expect(page.getByRole('alert')).toHaveText('Enter your email address.')
  await emailInput.fill('invalid-address')
  await emailInput.press('Tab')
  await expect(page.getByRole('alert')).toHaveText('Enter a valid email address.')
  await emailInput.fill('demo@example.test')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByLabel('Message',{exact:true}).fill('This is a fictional enquiry.')
  await page.getByRole('button',{name:'Submit demo message'}).click()
  await expect(page.getByRole('status')).toHaveText('Demo message queued for testing. No message will reach a real inbox.')
  await expect(page.getByRole('link',{name:/start a demo booking/i})).toBeVisible()
})

test('booking refreshes a stale selection and preserves contact details',async({page})=>{
  const serviceId='000000000000000000000001'
  const specialistId='000000000000000000000002'
  const first={start:new Date(Date.now()+86400_000).toISOString(),specialistId,specialistName:'Demo specialist'}
  const second={...first,start:new Date(Date.now()+90000_000).toISOString()}
  const holdKeys=[]
  await page.route('**/api/v1/**',async (route)=>{
    const path=new URL(route.request().url()).pathname.split('/api/v1/')[1]
    if(path==='availability') return route.fulfill({json:holdKeys.length?[second]:[first,second]})
    if(path==='appointments/hold') {
      holdKeys.push(route.request().headers()['idempotency-key'])
      if (holdKeys.length===1) return route.abort('connectionreset')
      return route.fulfill({status:409,json:{error:{code:'slot_unavailable',message:'That time is no longer available.'}}})
    }
    if(path==='services') return route.fulfill({json:[{_id:serviceId,slug:'demo',name:'Demo service',durationMinutes:30,priceKobo:400000}]})
    if(path==='specialists') return route.fulfill({json:[{_id:specialistId,services:[serviceId]}]})
    if(path==='policy') return route.fulfill({json:{horizonDays:30}})
    return route.fulfill({status:401,json:{error:{code:'unauthorized'}}})
  })
  await page.goto('/booking?service=demo')
  await expect(page.getByRole('radio')).toHaveCount(2)
  await page.getByRole('radio').first().check()
  const navigation=page.getByRole('navigation',{name:'Main navigation'})
  await navigation.getByRole('link',{name:'Studio'}).click()
  await expect(page.getByRole('heading',{name:'The studio'})).toBeVisible()
  await navigation.getByRole('link',{name:'Bookings'}).click()
  await expect(page.getByRole('radio').first()).toBeChecked()
  await page.getByLabel('Name',{exact:true}).fill('Demo Visitor')
  await page.getByLabel('Email',{exact:true}).fill('visitor@example.test')
  await page.getByRole('button',{name:'Hold this time'}).click()
  await expect(page.getByRole('alert')).toHaveText('That time is no longer available. Choose another time.')
  expect(holdKeys).toEqual([expect.any(String),holdKeys[0]])
  await expect(page.getByRole('radio')).toHaveCount(1)
  await page.getByRole('radio').check()
  await expect(page.getByLabel('Email',{exact:true})).toHaveValue('visitor@example.test')
})

for (const providerStatus of ['release','abandoned','failed','paid']) test('separate Paystack tab handles '+providerStatus,async({page,context})=>{
  const id='000000000000000000000001'
  const hosted='https://checkout.paystack.com/reset-test'
  let latePaymentStatus=null
  const appointment={_id:id,contact:{name:'Demo Visitor',email:'visitor@example.test'},status:'pending_payment',start:new Date(Date.now()+86400_000).toISOString(),holdExpiresAt:new Date(Date.now()+900_000).toISOString(),snapshot:{name:'Demo service',priceKobo:400000,depositKobo:100000}}
  await context.route(hosted,(route)=>route.fulfill({body:'Hosted test checkout'}))
  await context.route('**/api/v1/**',async (route)=>{
    const path=new URL(route.request().url()).pathname.split('/api/v1/')[1]
    if(path==='availability') return route.fulfill({json:[{start:appointment.start,specialistId:id,specialistName:'Demo specialist'}]})
    if(path==='appointments/'+id && providerStatus==='paid') return route.fulfill({json:{...appointment,status:'confirmed'}})
    if(path==='appointments/hold') return route.fulfill({json:{...appointment,guestToken:'fixture-token'}})
    if(path.endsWith('/release')) return route.fulfill({json:{...appointment,status:'cancelled'}})
    if(path.endsWith('/payment')) return route.fulfill({json:{mode:'paystack',reference:'fixture-ref',checkoutUrl:hosted}})
    if(path.endsWith('/status')) return route.fulfill({json:providerStatus==='release'?{status:latePaymentStatus ?? 'pending',appointment:latePaymentStatus?{...appointment,status:'payment_review'}:appointment}:{status:providerStatus,appointment:{...appointment,status:providerStatus==='paid'?'confirmed':'expired'}}})
    if(path==='services') return route.fulfill({json:[{_id:id,slug:'demo',name:'Demo service',durationMinutes:30,priceKobo:400000}]})
    if(path==='specialists') return route.fulfill({json:[]})
    if(path==='policy') return route.fulfill({json:{horizonDays:30,paymentMode:'paystack'}})
    return route.fulfill({status:401,json:{error:{code:'unauthorized'}}})
  })
  await page.goto('/booking?service=demo')
  await page.getByRole('radio').check()
  await page.getByLabel('Name',{exact:true}).fill('Demo Visitor')
  await page.getByLabel('Email',{exact:true}).fill('visitor@example.test')
  await page.getByRole('button',{name:'Hold this time'}).click()
  await expect(page.getByRole('button',{name:'Check payment status'})).toHaveCount(0)
  await page.getByRole('button',{name:'Release this time'}).click()
  await expect(page.getByText('Your time has been released.')).toBeVisible()
  await page.getByRole('radio').check()
  await page.getByRole('button',{name:'Hold this time'}).click()
  const popupPromise=page.waitForEvent('popup')
  await page.getByRole('button',{name:'Pay deposit on Paystack'}).click()
  const popup=await popupPromise
  await expect(popup).toHaveURL(hosted)
  await page.bringToFront()
  await expect(page).toHaveURL(/\/booking\?service=demo/)
  if (providerStatus==='release') await page.getByRole('button',{name:'Release this time'}).click()
  const heading={abandoned:'Time hold expired',failed:'Deposit declined',paid:'Your booking is confirmed'}[providerStatus] ?? 'Time released'
  await expect(page.getByRole('heading',{name:heading})).toBeVisible()
  if (providerStatus==='release') {
    await expect(page.getByRole('button',{name:'Check payment status'})).toHaveCount(0)
    latePaymentStatus='refund_pending'
    await page.evaluate(()=>globalThis.dispatchEvent(new Event('focus')))
    await expect(page.getByRole('heading',{name:'Refund in progress'})).toBeVisible()
    await expect(page.getByRole('button',{name:'Check payment status'})).toHaveCount(0)
    const bookingTabPromise=context.waitForEvent('page')
    await page.getByRole('link',{name:'Book another visit (new tab)'}).click()
    const bookingTab=await bookingTabPromise
    await expect(bookingTab.getByRole('heading',{name:'Choose your appointment'})).toBeVisible()
    await expect(page.getByRole('heading',{name:'Refund in progress'})).toBeVisible()
    latePaymentStatus='refunded'
    await bookingTab.close()
    await page.bringToFront()
    await page.evaluate(()=>globalThis.dispatchEvent(new Event('focus')))
    await expect(page.getByRole('heading',{name:'Deposit refunded'})).toBeVisible()
  }
  if (providerStatus==='paid') {
    await page.reload()
    await expect(page.getByRole('heading',{name:heading})).toBeVisible()
    await expect(page.getByRole('link',{name:'Manage this appointment'})).toBeVisible()
  }
})

test('admin can filter appointments and see an empty view',async({page})=>{
  const start=new Date(Date.now()+86400_000).toISOString()
  const snapshot={name:'Demo Haircut',durationMinutes:30,priceKobo:400000,depositKobo:100000}
  const item={_id:'000000000000000000000001',start,status:'confirmed',snapshot,contact:{name:'Demo Visitor',email:'visitor@example.test'}}
  await page.route('**/api/v1/**',async (route)=>{
    const url=new URL(route.request().url())
    if(url.pathname.endsWith('/auth/refresh')) return route.fulfill({json:{user:{id:'demo-admin',role:'admin',name:'Demo Admin'},accessToken:'fixture'}})
    if(url.pathname.endsWith('/admin/appointments')) {
      const items=url.searchParams.get('status')==='cancelled'?[]:[item]
      return route.fulfill({json:{items,total:items.length,page:1,limit:25}})
    }
    return route.fulfill({json:{items:[],writable:false}})
  })
  await page.goto('/admin/appointments')
  const filters=page.getByRole('navigation',{name:'Appointment status'})
  await expect(filters.getByRole('link',{name:'All appointments'})).toHaveAttribute('aria-current','page')
  await expect(page.getByRole('heading',{name:'Demo Visitor'})).toBeVisible()
  await expect(page.getByText('Demo Haircut',{exact:true})).toBeVisible()
  await filters.getByRole('link',{name:'Cancelled'}).click()
  await expect(filters.getByRole('link',{name:'Cancelled'})).toHaveAttribute('aria-current','page')
  await expect(page.getByText('No appointments in this view.')).toBeVisible()
  await filters.getByRole('link',{name:'Active'}).click()
  await expect(page.getByRole('heading',{name:'Demo Visitor'})).toBeVisible()
  await expect(page.getByText('Demo Haircut',{exact:true})).toBeVisible()
})

test('sign-in retries a refused connection and leaves interrupted submissions to the user',async({page})=>{
  let attempts=0
  await page.route('**/api/v1/auth/login',async (route)=>{
    attempts++
    if (attempts===1) return route.fulfill({status:503,json:{error:{code:'api_not_listening'}}})
    if (attempts===2) return route.fulfill({status:503,json:{error:{code:'api_connection_interrupted'}}})
    return route.fulfill({status:401,json:{error:{code:'invalid_credentials',message:'Email or password is incorrect.'}}})
  })
  await page.route('**/api/v1/auth/refresh',(route)=>route.fulfill({status:401,json:{error:{code:'unauthorized'}}}))
  await page.goto('/login')
  await page.getByLabel('Email',{exact:true}).fill('visitor@example.test')
  await page.getByLabel('Password',{exact:true}).fill('fixture-password')
  const submit=page.getByRole('button',{name:'Sign in',exact:true})
  await submit.click()
  await expect(page.getByRole('alert')).toHaveText('Reset couldn’t reach the studio service. Please try again in a moment.')
  expect(attempts).toBe(2)
  await expect(page.getByLabel('Email',{exact:true})).toHaveValue('visitor@example.test')
  await submit.click()
  await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.')
  expect(attempts).toBe(3)
})
test('admin confirms a test deposit refund in the shared modal',async({page})=>{
  let refundRequests=0
  const item={
    _id:'000000000000000000000001',start:new Date(Date.now()+86400_000).toISOString(),status:'cancelled',paymentStatus:'paid',
    snapshot:{name:'Demo Haircut',durationMinutes:30,priceKobo:400000,depositKobo:100000},
    contact:{name:'Demo Visitor',email:'visitor@example.test'}
  }
  await page.route('**/api/v1/**',async (route)=>{
    const url=new URL(route.request().url())
    if(url.pathname.endsWith('/auth/refresh')) return route.fulfill({json:{user:{id:'demo-admin',role:'admin',name:'Demo Admin'},accessToken:'fixture'}})
    if(url.pathname.endsWith('/refund')) {
      refundRequests++
      item.paymentStatus='refund_pending'
      return route.fulfill({status:202,json:item})
    }
    if(url.pathname.endsWith('/admin/appointments')) return route.fulfill({json:{items:[item],total:1,page:1,limit:25}})
    return route.fulfill({json:{items:[],writable:true}})
  })
  await page.goto('/admin/appointments?status=cancelled')
  const trigger=page.getByRole('button',{name:'Refund test deposit'})
  const dialog=page.getByRole('dialog',{name:'Refund the test deposit?'})
  await trigger.click()
  await expect(dialog.getByRole('button',{name:'No',exact:true})).toBeFocused()
  await dialog.getByRole('button',{name:'No',exact:true}).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeVisible()
  expect(refundRequests).toBe(0)
  await trigger.click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeVisible()
  await trigger.click()
  await dialog.getByRole('button',{name:'Yes',exact:true}).click()
  await expect(page.getByText('Deposit refund pending')).toBeVisible()
  await expect(trigger).toHaveCount(0)
  expect(refundRequests).toBe(1)
  item.paymentStatus='refunded'
  await page.evaluate(()=>globalThis.dispatchEvent(new Event('focus')))
  await expect(page.getByText('Deposit refunded')).toBeVisible()
})

test('sign-in and sign-up share a centered form and sign-up submits',async({page})=>{
  await page.setViewportSize({width:1200,height:850})
  await page.route('**/api/v1/auth/refresh',(route)=>route.fulfill({status:401,json:{error:{code:'unauthorized'}}}))
  await page.route('**/api/v1/auth/register',(route)=>route.fulfill({status:201,json:{}}))
  async function expectCentered() {
    const bounds=await page.locator('main form').boundingBox()
    expect(bounds).not.toBeNull()
    expect(Math.abs(bounds.x+bounds.width/2-page.viewportSize().width/2)).toBeLessThan(2)
    expect(bounds.width).toBeLessThanOrEqual(480)
  }
  await page.goto('/login')
  await expectCentered()
  await page.getByRole('link',{name:'Create account'}).click()
  await expect(page.getByRole('heading',{name:'Create account'})).toBeVisible()
  await expectCentered()
  await page.setViewportSize({width:390,height:844})
  await expectCentered()
  await page.getByLabel('Name',{exact:true}).fill('Demo Visitor')
  await page.getByLabel('Email',{exact:true}).fill('visitor@example.test')
  await page.getByLabel('Password',{exact:true}).fill('fixture-password')
  await page.getByRole('button',{name:'Create account',exact:true}).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('status')).toHaveText('Account created. Sign in with your new password.')
  await expect(page.getByLabel('Email',{exact:true})).toHaveValue('visitor@example.test')
  await expect(page.getByLabel('Password',{exact:true})).toHaveValue('')
})

test('a guest can keep or cancel an appointment from the confirmation modal',async({page})=>{
  let cancellations=0
  const id='000000000000000000000001'
  const appointment={
    _id:id,start:new Date(Date.now()+3*86400_000).toISOString(),status:'confirmed',
    snapshot:{name:'Demo Haircut',durationMinutes:30,priceKobo:400000,depositKobo:100000},
    contact:{name:'Demo Visitor',email:'visitor@example.test'}
  }
  await page.route('**/api/v1/**',async (route)=>{
    const url=new URL(route.request().url())
    if (url.pathname.endsWith('/cancel')) {
      expect(route.request().headers()['x-guest-token']).toBe('fixture-token')
      cancellations++
      appointment.status='cancelled'
      return route.fulfill({json:{...appointment,status:'cancelled'}})
    }
    if (url.pathname.endsWith('/appointments/'+id)) return route.fulfill({json:appointment})
    if (url.pathname.endsWith('/services') || url.pathname.endsWith('/specialists')) return route.fulfill({json:[]})
    if (url.pathname.endsWith('/policy')) return route.fulfill({json:{changeHours:24}})
    return route.fulfill({status:401,json:{error:{code:'unauthorized'}}})
  })
  await page.goto('/booking')
  await page.evaluate((saved)=>{
    globalThis.sessionStorage.setItem('reset-checkout',JSON.stringify(saved))
  },{appointment,guest:'fixture-token',status:'paid'})
  await page.reload()
  await page.getByRole('link',{name:'Manage this appointment'}).click()
  const trigger=page.getByRole('button',{name:'Cancel appointment',exact:true})
  const dialog=page.getByRole('dialog',{name:'Cancel this appointment?'})
  await trigger.click()
  await expect(dialog.getByRole('button',{name:'Keep appointment'})).toBeFocused()
  await dialog.getByRole('button',{name:'Keep appointment'}).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  expect(cancellations).toBe(0)
  await trigger.click()
  await dialog.getByRole('button',{name:'Confirm cancellation'}).click()
  await expect(page.getByText('Cancelled',{exact:true})).toBeVisible()
  await expect(dialog).toHaveCount(0)
  expect(cancellations).toBe(1)
  await page.goBack()
  await expect(page.getByRole('heading',{name:'Appointment cancelled'})).toBeVisible()
  await expect(page.getByRole('link',{name:'Manage this appointment'})).toHaveCount(0)
})

test('password visibility toggles on sign-in, sign-up, and password reset',async({page})=>{
  await page.route('**/api/v1/auth/refresh',(route)=>route.fulfill({status:401,json:{error:{code:'unauthorized'}}}))
  for (const path of ['/login','/signup','/reset-password#fixture-reset-token']) {
    await page.goto(path)
    const field=page.getByLabel('Password',{exact:true})
    await expect(field).toHaveAttribute('type','password')
    await field.fill('fixture-password')
    const show=page.getByRole('button',{name:'Show password'})
    await show.focus()
    await page.keyboard.press('Enter')
    await expect(field).toHaveAttribute('type','text')
    await expect(field).toHaveValue('fixture-password')
    await page.getByRole('button',{name:'Hide password'}).click()
    await expect(field).toHaveAttribute('type','password')
    await expect(field).toHaveValue('fixture-password')
  }
})

test('a reset link works after reload and asks for a new link after use',async({page})=>{
  const token='fixture-reset-token'.repeat(2)
  await page.route('**/api/v1/auth/refresh',(route)=>route.fulfill({status:401,json:{error:{code:'unauthorized'}}}))
  await page.route('**/api/v1/auth/reset-password',(route)=>{
    expect(route.request().postDataJSON()).toEqual({token,password:'fixture-new-password'})
    return route.fulfill({json:{accepted:true}})
  })
  await page.goto('/reset-password')
  await expect(page.getByRole('link',{name:'Request a new reset link'})).toBeVisible()
  await expect(page.getByLabel('Password',{exact:true})).toHaveCount(0)
  await page.goto('/reset-password#'+token)
  await expect(page).toHaveURL(/\/reset-password$/)
  await page.reload()
  await page.getByLabel('Password',{exact:true}).fill('fixture-new-password')
  await page.getByRole('button',{name:'Reset password',exact:true}).click()
  await expect(page.getByText('Password updated. You can sign in.')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('link',{name:'Request a new reset link'})).toBeVisible()
})
