/** clear re-engage cooldown for a lead so the cron will call it now.
 *  usage: npx tsx scripts/clear-reengage-cooldown.ts <phone> */
import 'dotenv/config'
import { getCollection } from '@/lib/mongodb'

async function main() {
  const arg = process.argv[2]
  if (!arg) { console.error('usage: npx tsx scripts/clear-reengage-cooldown.ts <phone>'); process.exit(1) }
  const last10 = arg.replace(/\D/g, '').slice(-10)
  const leads = await getCollection('leads')
  const calls = await getCollection('calls')
  const lead = await leads.findOne({ phone: { $regex: `${last10}$` }, is_deleted: { $ne: true } })
  if (!lead) { console.log('no lead for', last10); process.exit(0) }

  // 1. clear the 60-day re-engage interval gate + any matchmaker skip
  await leads.updateOne({ _id: lead._id }, {
    $unset: { last_reengage_attempted_at: '', matchmaker_skip_until: '' },
    $set: { updated_at: new Date() },
  })

  // 2. age recent calls so the (hardcoded 240-min) cooldown window finds none
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const res = await calls.updateMany(
    {
      $or: [{ lead_id: String(lead._id) }, { lead_id: lead._id }, { lead_phone: { $regex: `${last10}$` } }],
      created_at: { $gte: dayAgo },
    },
    { $set: { created_at: old } }
  )
  console.log(`cleared re-engage cooldown for ${lead.name}: interval gate unset, aged ${res.modifiedCount} recent call(s).`)
  console.log('lead is now eligible — next re-engage cron tick (≤5 min) will call it.')
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
