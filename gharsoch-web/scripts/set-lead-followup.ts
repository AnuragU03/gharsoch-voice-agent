/** set a lead's next_follow_up_date to today at <hour>:00 IST.
 *  usage: npx tsx scripts/set-lead-followup.ts <phone> <hourIST> */
import 'dotenv/config'
import { getCollection } from '@/lib/mongodb'

async function main() {
  const phone = process.argv[2]
  const hour = parseInt(process.argv[3] || '10', 10)
  if (!phone) { console.error('usage: npx tsx scripts/set-lead-followup.ts <phone> <hourIST>'); process.exit(1) }
  const last10 = phone.replace(/\D/g, '').slice(-10)
  const leads = await getCollection('leads')
  const lead = await leads.findOne({ phone: { $regex: `${last10}$` }, is_deleted: { $ne: true } })
  if (!lead) { console.log('no lead for', last10); process.exit(0) }

  // <hour>:00 IST today (IST = UTC+5:30 → setUTCHours(hour-5, -30))
  const d = new Date()
  d.setUTCHours(hour - 5, -30, 0, 0)

  await leads.updateOne({ _id: lead._id }, {
    $set: { next_follow_up_date: d, status: 'follow_up', updated_at: new Date() },
  })
  console.log(`${lead.name}: next_follow_up_date = ${d.toISOString()} (${d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })})`)
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
