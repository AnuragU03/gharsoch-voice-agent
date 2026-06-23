/**
 * scripts/backfill-orchestration.ts — one-time cleanup after the orchestration fixes.
 *
 *  A) Re-reconcile calls that bailed for a missing lead_id but whose phone matches a
 *     lead (e.g. Customer). These bailed BEFORE any bookkeeping, so re-running the
 *     reconciler is safe and won't double-count total_calls — it advances status
 *     (new → contacted), stamps last_contacted_at, and backfills call.lead_id.
 *  B) Strip stale cold lead_score from WARM leads (is_warm_lead / broker_warm_list) —
 *     they should never carry a cold-call score.
 *
 * Run:  npx tsx scripts/backfill-orchestration.ts
 */
import 'dotenv/config'
import { getCollection } from '@/lib/mongodb'
import { reconcilePostCall } from '@/lib/orchestrator/postCall'

async function main() {
  const calls = await getCollection('calls')
  const leads = await getCollection('leads')

  // ── A. Re-reconcile orphaned calls (empty lead_id but phone matches a lead) ──
  const orphanCalls = await calls
    .find({
      $or: [{ lead_id: '' }, { lead_id: { $exists: false } }, { lead_id: null }],
      lead_phone: { $exists: true, $nin: ['', null] },
    })
    .toArray()

  console.log(`A. Found ${orphanCalls.length} call(s) with no lead_id but a phone.`)
  let reconciled = 0
  for (const c of orphanCalls) {
    const last10 = String(c.lead_phone).replace(/\D/g, '').slice(-10)
    if (last10.length < 10) continue
    const lead = await leads.findOne({ phone: { $regex: `${last10}$` }, is_deleted: { $ne: true } })
    if (!lead) {
      console.log(`   - call ${c._id} (${c.lead_phone}): no matching lead, skipped`)
      continue
    }
    // Reset the idempotency claim so the reconciler re-runs (it bailed before bookkeeping).
    await calls.updateOne({ _id: c._id }, { $set: { post_call_reconciled: false } })
    const r = await reconcilePostCall(String(c._id))
    console.log(`   - call ${c._id} (${c.lead_phone}) → ${JSON.stringify(r)}`)
    if (r.ok && r.leadId) reconciled++
  }

  // ── B. Strip cold scores from warm leads ────────────────────────────────────
  const warmFilter = {
    $or: [{ is_warm_lead: true }, { source: 'broker_warm_list' }],
    lead_score: { $exists: true },
  }
  const warmAffected = await leads.countDocuments(warmFilter)
  const res = await leads.updateMany(warmFilter, {
    $unset: { lead_score: '' },
    $set: { interest_level: 'warm', qualification_status: 'not_required', updated_at: new Date() },
  })
  console.log(`B. Warm leads carrying a stale score: ${warmAffected}; stripped ${res.modifiedCount}.`)

  console.log(`\nDone. Re-reconciled ${reconciled} call(s); cleaned ${res.modifiedCount} warm lead(s).`)
  process.exit(0)
}

main().catch((err) => {
  console.error('backfill failed:', err?.message || err)
  process.exit(1)
})
