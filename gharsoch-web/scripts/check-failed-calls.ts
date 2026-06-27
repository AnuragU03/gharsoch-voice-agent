/** read-only: recent calls with status/failure_reason to diagnose failed dials. */
import 'dotenv/config'
import { getCollection } from '@/lib/mongodb'

async function main() {
  const calls = await getCollection('calls')
  const recent = await calls
    .find({})
    .sort({ created_at: -1 })
    .limit(6)
    .project({ lead_name: 1, lead_phone: 1, call_status: 1, status: 1, failure_reason: 1, call_outcome: 1, room_name: 1, created_at: 1 })
    .toArray()
  for (const c of recent) {
    console.log(JSON.stringify({
      lead: c.lead_name, phone: c.lead_phone,
      status: c.status, call_status: c.call_status, outcome: c.call_outcome,
      failure_reason: c.failure_reason, room: c.room_name,
      at: c.created_at,
    }))
  }
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
