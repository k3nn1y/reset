import { app } from './app.js'
import { config } from './config.js'
import { connect } from './models.js'
import { syncCatalogueUpdates } from './catalogue.js'
await connect(config.mongo)
await syncCatalogueUpdates()
app.listen(config.port,config.host,()=>console.log('Reset API listening on port '+config.port))
