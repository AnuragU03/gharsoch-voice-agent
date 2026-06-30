/**
 * Lead cascade — single authority for soft-deleting a lead and everything that
 * depends on it. Before this existed, DELETE /api/leads hard-deleted the lead and
 * orphaned its appointments, calls, action items, payments, WhatsApp logs, memory,
 * locks and holds — which is what produced "appointment points at a missing lead"
 * and stuck lead_locks.
 *
 * Soft-delete convention (matches clientService):
 *   - WRITES set is_deleted: true AND deleted_at (audit timestamp)
 *   - READS use is_deleted: { $ne: true }
 * lead_id is matched as BOTH ObjectId and string (legacy data stored either way).
 */
import { ObjectId } from 'mongodb'
import { getCollection } from '@/lib/mongodb'

function idVariants(leadIds: Array<string | ObjectId>): Array<string | ObjectId> {
  const strs = leadIds.map((x) => String(x))
  const objs = strs.filter((s) => ObjectId.isValid(s)).map((s) => new ObjectId(s))
  return [...strs, ...objs]
}

/**
 * Soft-delete / supersede / release every record that depends on the given leads.
 * Idempotent and defensive: a failure on one collection never aborts the others,
 * and updates on absent collections are harmless no-ops.
 */
export async function softDeleteLeadDependents(
  leadIds: Array<string | ObjectId>,
  now: Date = new Date()
): Promise<void> {
  if (!leadIds.length) return
  const both = idVariants(leadIds)
  const softSet = { $set: { is_deleted: true, deleted_at: now, updated_at: now } }

  const ops: Array<Promise<unknown>> = [
    // Appointments — also flip to cancelled so calendar/list views are consistent.
    getCollection('appointments').then((c) =>
      c.updateMany({ lead_id: { $in: both }, is_deleted: { $ne: true } },
        { $set: { is_deleted: true, deleted_at: now, status: 'cancelled', updated_at: now } })),
    // Calls — mark superseded (cooldown bypass) rather than delete history.
    getCollection('calls').then((c) =>
      c.updateMany({ lead_id: { $in: both }, superseded: { $ne: true } },
        { $set: { superseded: true, superseded_at: now } })),
    getCollection('action_items').then((c) =>
      c.updateMany({ lead_id: { $in: both }, is_deleted: { $ne: true } }, softSet)),
    getCollection('payments').then((c) =>
      c.updateMany({ lead_id: { $in: both }, is_deleted: { $ne: true } }, softSet)),
    getCollection('whatsapp_log').then((c) =>
      c.updateMany({ lead_id: { $in: both }, is_deleted: { $ne: true } },
        { $set: { is_deleted: true, deleted_at: now } })),
    getCollection('agent_conversations').then((c) =>
      c.updateMany({ lead_id: { $in: both }, is_deleted: { $ne: true } },
        { $set: { is_deleted: true, deleted_at: now } })),
    getCollection('lead_state_history').then((c) =>
      c.updateMany({ lead_id: { $in: both }, is_deleted: { $ne: true } },
        { $set: { is_deleted: true, deleted_at: now } })),
    // Release any active appointment holds for these leads.
    getCollection('appointment_holds').then((c) =>
      c.updateMany({ lead_id: { $in: both }, status: { $ne: 'released' } },
        { $set: { status: 'released', released_at: now } })),
    // Locks are runtime claims — hard-remove so no agent thinks the lead is owned.
    getCollection('lead_locks').then((c) => c.deleteMany({ lead_id: { $in: both } })),
  ]

  const results = await Promise.allSettled(ops)
  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      console.warn('[leadCascade] dependent cleanup step', i, 'failed (non-fatal):', r.reason?.message || r.reason)
    }
  })

  // Hang up any IN-FLIGHT LiveKit room for these leads — don't leave a call running
  // for a lead that was just deleted. endCall deletes the room + marks the call done.
  try {
    const callsCol = await getCollection('calls')
    const inFlightStatuses = ['dialing', 'ringing', 'active', 'in-progress', 'queued']
    const inFlight = await callsCol.find(
      {
        lead_id: { $in: both },
        $or: [{ voice_status: { $in: inFlightStatuses } }, { status: { $in: inFlightStatuses } }],
      },
      { projection: { room_name: 1, voice_call_id: 1 } }
    ).toArray()
    if (inFlight.length) {
      const { endCall } = await import('@/lib/voiceRuntime')
      await Promise.allSettled(
        inFlight.map((c: any) => {
          const room = c.room_name || c.voice_call_id
          return room ? endCall(String(room)) : Promise.resolve()
        })
      )
    }
  } catch (err) {
    console.warn('[leadCascade] end in-flight calls failed (non-fatal):', (err as Error).message)
  }
}

/**
 * Soft-delete the given leads AND all their dependents. Returns the number of
 * leads actually flipped. Pass brokerId to scope the delete to one broker.
 */
export async function softDeleteLeadsCascade(
  leadIds: Array<string | ObjectId>,
  brokerId?: string
): Promise<{ leads_deleted: number }> {
  if (!leadIds.length) return { leads_deleted: 0 }
  const now = new Date()
  const objIds = leadIds.map(String).filter((s) => ObjectId.isValid(s)).map((s) => new ObjectId(s))

  // Dependents first, so crons stop touching them before the parent flips.
  await softDeleteLeadDependents(leadIds, now)

  const leads = await getCollection('leads')
  const filter: Record<string, unknown> = { _id: { $in: objIds }, is_deleted: { $ne: true } }
  if (brokerId) filter.broker_id = brokerId
  const res = await leads.updateMany(filter, { $set: { is_deleted: true, deleted_at: now, updated_at: now } })
  return { leads_deleted: res.modifiedCount }
}

/**
 * Soft-delete ALL active leads for a broker (or globally if brokerId omitted),
 * cascading dependents. Replaces the old `leads.deleteMany({})` foot-gun.
 */
export async function softDeleteAllLeadsCascade(brokerId?: string): Promise<{ leads_deleted: number }> {
  const leads = await getCollection('leads')
  const filter: Record<string, unknown> = { is_deleted: { $ne: true } }
  if (brokerId) filter.broker_id = brokerId
  const active = await leads.find(filter).project({ _id: 1 }).toArray()
  const ids = active.map((l) => l._id as ObjectId)
  return softDeleteLeadsCascade(ids, brokerId)
}
