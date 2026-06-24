/** read-only: how many clients still carry a lead_score, split by warm vs cold. */
import 'dotenv/config'
import { getCollection } from '@/lib/mongodb'

async function main() {
  const clients = await getCollection('clients')
  const total = await clients.countDocuments({})
  const withScore = await clients.countDocuments({ lead_score: { $exists: true } })
  const warmWithScore = await clients.countDocuments({
    lead_score: { $exists: true },
    $or: [{ is_warm_lead: true }, { source: 'broker_warm_list' }],
  })
  const coldWithScore = withScore - warmWithScore
  console.log(`clients total: ${total}`)
  console.log(`with lead_score: ${withScore}  (cold: ${coldWithScore}, WARM-with-stale-score: ${warmWithScore})`)
  const sample = await clients.find({ lead_score: { $exists: true } }).limit(8).project({ name: 1, is_warm_lead: 1, source: 1, lead_score: 1, conversion_status: 1 }).toArray()
  console.log('sample:', JSON.stringify(sample.map((c: any) => ({ name: c.name, warm: !!c.is_warm_lead, src: c.source, score: c.lead_score, conv: c.conversion_status })), null, 0))
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
