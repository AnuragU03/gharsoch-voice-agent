import { getCollection } from '@/lib/mongodb'
import { ObjectId } from 'mongodb'

export const CRON_PRIORITY: Record<string, number> = {
  manual_broker: 100,
  reminder: 90,
  matchmaker: 80,
  // Merged Warm/Follow-up agent. The old follow_up/re_engage keys are kept because
  // the underlying scan functions still acquire locks under those names internally.
  warm_followup: 70,
  follow_up: 70,
  re_engage: 60,
  default: 50,
}

export async function tryAcquireLeadLock(
  leadId: string | ObjectId,
  acquirer: string,
  reason: string,
  ttlMinutes: number = 30
): Promise<boolean> {
  const locks = await getCollection('lead_locks')
  const now = new Date()
  const fiveMinAgo = new Date(now.getTime() - 5 * 60000)
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60000)
  const priority = CRON_PRIORITY[acquirer] || CRON_PRIORITY['default']
  const leadObjId = new ObjectId(leadId)
  const setDoc = { acquired_by: acquirer, reason, acquired_at: now, expires_at: expiresAt, priority }

  // ATOMIC acquire (no check-then-write race). Relies on a UNIQUE index on lead_id
  // so at most one lock doc exists per lead.
  //
  // A lock is "claimable" when it is expired, OR lower-priority than us and either we
  // are a manual broker (override now) or it is ≥5min old. We take it over in ONE
  // conditional updateOne. If nothing claimable matched, we try to INSERT — which the
  // unique index lets through ONLY when no lock exists, and rejects (E11000) when a
  // live, non-preemptible lock is held → that caller loses the race cleanly.
  const preemptible: Record<string, any> = { lead_id: leadObjId, priority: { $lt: priority } }
  if (acquirer !== 'manual_broker') preemptible.acquired_at = { $lte: fiveMinAgo }
  const claimable = { lead_id: leadObjId, $or: [{ expires_at: { $lte: now } }, preemptible] }

  try {
    const taken = await locks.updateOne(claimable, { $set: setDoc })
    if (taken.matchedCount > 0) return true // took over an expired/preemptible lock

    await locks.insertOne({ lead_id: leadObjId, ...setDoc, created_at: now })
    return true // no lock existed → we claimed it
  } catch (error: any) {
    if (error?.code === 11000) return false // a live, non-preemptible lock is held
    console.error(`[LeadLockService] Failed to acquire lock for ${leadId}:`, error)
    return false
  }
}

export async function releaseLeadLock(leadId: string | ObjectId, acquirer: string): Promise<boolean> {
  try {
    const locks = await getCollection('lead_locks')
    const result = await locks.deleteOne({ 
      lead_id: new ObjectId(leadId),
      acquired_by: acquirer 
    })
    return result.deletedCount > 0
  } catch (error) {
    console.error(`[LeadLockService] Failed to release lock for ${leadId}:`, error)
    return false
  }
}
