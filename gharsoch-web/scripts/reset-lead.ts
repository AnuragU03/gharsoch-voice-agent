/** reset a lead off a terminal/dead state by phone. usage: tsx scripts/reset-lead.ts <phone> */
import 'dotenv/config'
import { getCollection } from '@/lib/mongodb'

async function main() {
  const arg = process.argv[2]
  if (!arg) { console.error('usage: npx tsx scripts/reset-lead.ts <phone or last10>'); process.exit(1) }
  const last10 = arg.replace(/\D/g, '').slice(-10)
  const leads = await getCollection('leads')
  const lead = await leads.findOne({ phone: { $regex: `${last10}$` }, is_deleted: { $ne: true } })
  if (!lead) { console.log('no lead found for', last10); process.exit(0) }
  console.log(`before: ${lead.name} status=${lead.status} interest=${lead.interest_level} score=${lead.lead_score ?? '-'}`)
  await leads.updateOne(
    { _id: lead._id },
    { $set: { status: 'new', interest_level: 'warm', dnd_status: false, updated_at: new Date() }, $unset: { lead_score: '' } }
  )
  const after = await leads.findOne({ _id: lead._id })
  console.log(`after:  ${after?.name} status=${after?.status} interest=${after?.interest_level} score=${after?.lead_score ?? '-'}`)
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
