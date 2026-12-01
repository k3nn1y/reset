import mongoose from 'mongoose'
import { Appointment, connect } from './models.js'
import { config } from './config.js'
import { runJob } from './jobs.js'
import { expireHolds, scheduleReminders } from './booking.js'
await connect(config.mongo)
for await (const appointment of Appointment.find({status:'confirmed',start:{$gt:new Date()}}).cursor()) {
  await scheduleReminders(appointment)
}
let active=true
let nextSweep=0
for (const event of ['SIGINT','SIGTERM']) process.on(event,()=>{active=false})
while (active) {
  try {
    if (Date.now()>=nextSweep) {
      nextSweep=Date.now()+30_000
      await expireHolds()
    }
    if (await runJob()) continue
  } catch (error) {
    console.error(JSON.stringify({worker:'lease',name:error.name}))
  }
  await new Promise((resolve)=>setTimeout(resolve,1000))
}
await mongoose.disconnect()
