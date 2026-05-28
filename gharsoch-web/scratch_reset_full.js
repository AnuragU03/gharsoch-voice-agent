const { MongoClient } = require('mongodb')
require('dotenv').config()

const COLLECTIONS_TO_WIPE = [
  'clients',
  'leads',
  'appointments',
  'calls',
  'agent_execution_logs',
  'campaigns',
  'callback_requests',
  'whatsapp_logs', // Corrected from whatsapp_log
]

// COLLECTIONS_TO_PRESERVE: users, system_config, properties, knowledge_base_entries

async function chunkedDelete(collection, filter, batchSize = 50) {
  let totalDeleted = 0
  let hasMore = true
  
  while (hasMore) {
    const docs = await collection.find(filter).limit(batchSize).toArray()
    if (docs.length === 0) {
      hasMore = false
      break
    }
    
    const ids = docs.map(d => d._id)
    
    try {
      const result = await collection.deleteMany({ _id: { $in: ids } })
      totalDeleted += result.deletedCount
      process.stdout.write(`.`)  // progress indicator
      await sleep(300)  // 300ms between batches — keeps under RU/s limit
    } catch (err) {
      if (err.code === 16500 || err.message?.includes('429') || err.message?.includes('TooManyRequests')) {
        process.stdout.write(`!`)  // throttle marker
        await sleep(2000)  // back off 2 sec on throttle
      } else {
        throw err
      }
    }
  }
  
  return totalDeleted
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

async function main() {
  const phoneFilter = process.argv[2]  // e.g., node scratch_reset_full.js +919999981350
  
  const client = new MongoClient(process.env.DATABASE_URL || process.env.MONGO_URI)
  await client.connect()
  const db = client.db('test') // Explicitly using 'test' to match previous scripts
  
  console.log(`\n🧹 Cleanup starting. Filter: ${phoneFilter || 'ALL test data'}`)
  
  for (const collName of COLLECTIONS_TO_WIPE) {
    const coll = db.collection(collName)
    const filter = phoneFilter 
      ? { $or: [{ phone: phoneFilter }, { lead_phone: phoneFilter }, { customer_phone: phoneFilter }, { recipient: phoneFilter }, { 'input.phone': phoneFilter }] }
      : {}
    
    process.stdout.write(`\n  ${collName}: `)
    const count = await chunkedDelete(coll, filter)
    console.log(` ${count} deleted`)
  }
  
  await client.close()
  console.log(`\n✅ Cleanup complete.\n`)
}

main().catch(console.error)
