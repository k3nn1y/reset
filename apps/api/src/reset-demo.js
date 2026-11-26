import mongoose from 'mongoose'
import { config } from './config.js'
import { connect } from './models.js'
if (process.env.NODE_ENV==='production' || !/^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\/reset(?:\?|$)/.test(config.mongo) || !process.argv.includes('--confirm-local-reset')) {
  throw new Error('Pass --confirm-local-reset with the dedicated local Reset MongoDB URI.')
}
try {
  await connect(config.mongo)
  if (mongoose.connection.name!=='reset') throw new Error('Unexpected database name')
  await mongoose.connection.dropDatabase()
} finally {
  await mongoose.disconnect()
}
console.log('Local Reset database cleared. Run npm run seed to restore the catalogue.')
