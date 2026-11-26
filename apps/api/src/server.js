import { app } from './app.js'
import { config } from './config.js'
import { connect } from './models.js'
await connect(config.mongo)
app.listen(config.port,'127.0.0.1',()=>console.log('Reset API listening on port '+config.port))
