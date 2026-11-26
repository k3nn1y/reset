import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'
import { config } from './config.js'
import { connect, User } from './models.js'
import { seedCatalogue } from './catalogue.js'
try {
  await connect(config.mongo)
  await seedCatalogue()
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase()
  const password = process.env.SEED_ADMIN_PASSWORD
  if (email && password) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<12 || Buffer.byteLength(password)>72) throw new Error('Invalid seed admin details')
    await User.updateOne({email},{$setOnInsert:{name:'Studio administrator',password:await bcrypt.hash(password,12),role:'admin',verified:true}},{upsert:true})
  }
  console.log('Reset catalogue seeded.')
} finally {
  await mongoose.disconnect()
}
