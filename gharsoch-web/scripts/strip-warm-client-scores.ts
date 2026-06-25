/**
 * scripts/strip-warm-client-scores.ts — one-off: remove stale cold lead_score from
 * WARM clients (is_warm_lead / broker_warm_list). The earlier backfill cleaned the
 * leads collection but not clients, so old warm clients still showed "Score: X" on
 * the Clients page. Warm leads are never cold-scored, so this aligns the data. Cold
 * clients keep their score.
 *
 * Run:  npx tsx scripts/strip-warm-client-scores.ts
 */
import 'dotenv/config'
import { getCollection } from '@/lib/mongodb'

async function main() {
  const clients = await getCollection('clients')
  const filter = {
    $or: [{ is_warm_lead: true }, { source: 'broker_warm_list' }],
    lead_score: { $exists: true },
  }
  const before = await clients.countDocuments(filter)
  const res = await clients.updateMany(filter, {
    $unset: { lead_score: '' },
    $set: { updated_at: new Date() },
  })
  console.log(`warm clients with stale score: ${before}; stripped: ${res.modifiedCount}`)
  const coldLeft = await clients.countDocuments({ lead_score: { $exists: true } })
  console.log(`clients still showing a score (cold, expected): ${coldLeft}`)
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
