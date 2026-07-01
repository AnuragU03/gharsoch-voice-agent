/**
 * lib/orchestrator/postCall.ts — the Post-Call Reconciler.
 *
 * LiveKit-era replacement for the lead-side bookkeeping the Vapi webhook
 * (lib/vapi/callReportHandler) used to do: when a call completes, reconcile the
 * LEAD with what happened on the call. The voice tools write outcomes mid-call;
 * this runs once after hangup and:
 *   1. applies the state machine (total_calls, last_contacted_at, status
 *      transitions, cooldown gates, dnc safety net),
 *   2. writes an agent_conversations note so the NEXT agent to dial this lead
 *      opens with full context.
 *
 * Fired by dispatchEvent({type:'call.completed'}) from the voice worker's
 * shutdown hook. Idempotent via calls.post_call_reconciled flag.
 */

import { ObjectId } from 'mongodb'
import { getCollection } from '@/lib/mongodb'
import { applyCallOutcome } from './stateMachine'
import { recordAgentNote } from './memory'

function callFilter(callId: string) {
  const ors: any[] = [{ voice_call_id: callId }, { room_name: callId }]
  if (ObjectId.isValid(callId)) ors.push({ _id: new ObjectId(callId) })
  return { $or: ors }
}

export interface ReconcileResult {
  ok: boolean
  reason?: string
  leadId?: string
  outcome?: string
  applied?: string[]
}

export async function reconcilePostCall(callId: string): Promise<ReconcileResult> {
  if (!callId) return { ok: false, reason: 'no_call_id' }

  const calls = await getCollection('calls')
  const call = await calls.findOne(callFilter(callId))
  if (!call) return { ok: false, reason: 'call_not_found' }

  // Idempotency: a retry or double event must not double-increment total_calls.
  const claimed = await calls.updateOne(
    { _id: call._id, post_call_reconciled: { $ne: true } },
    { $set: { post_call_reconciled: true, updated_at: new Date() } }
  )
  if (claimed.modifiedCount === 0) return { ok: true, reason: 'already_reconciled' }

  const leads = await getCollection('leads')

  // Resolve the lead. Prefer the attached lead_id; fall back to the call's phone
  // number when the call was created without one (manual `voice:call`, the browser
  // test harness, or any path that couldn't match a lead at dial time). Without this
  // fallback a completed call leaves the lead stuck on its old status — e.g. a
  // re-engage call that should advance 'new' → 'contacted' never does.
  let leadId = String(call.lead_id || '')
  let lead = leadId && ObjectId.isValid(leadId)
    ? await leads.findOne({ _id: new ObjectId(leadId) })
    : null
  // If the linked lead was soft-deleted, fall through to the active-by-phone
  // lookup below so we reconcile onto the live record, not a tombstone.
  if (lead && lead.is_deleted === true) lead = null

  if (!lead && call.lead_phone) {
    const last10 = String(call.lead_phone).replace(/\D/g, '').slice(-10)
    if (last10.length >= 10) {
      lead = await leads.findOne({ phone: { $regex: `${last10}$` }, is_deleted: { $ne: true } })
      if (lead) {
        leadId = String(lead._id)
        // Backfill the link so Call Review shows the lead and future reconciles are direct.
        await calls.updateOne({ _id: call._id }, { $set: { lead_id: leadId } })
      }
    }
  }

  if (!lead) return { ok: true, reason: 'no_lead_attached' }

  const outcome = String(call.call_outcome || '')

  // ── No-answer handling + source-aware retry ────────────────────────────────
  // If the call ended with NO tool-set outcome and effectively no conversation, the
  // customer didn't pick up (or hung up immediately). Mark it 'no_answer' instead of
  // leaving it looking like a completed-but-empty call, and:
  //   - AUTOMATED (campaign / cron) → re-queue for a later attempt (next_follow_up_date;
  //     the follow-up cron re-dials due leads). Retry after NO_ANSWER_RETRY_MINUTES.
  //   - MANUAL (broker "Call now") → NO auto-retry; the broker re-dials when they want.
  const transcriptLen = call.transcript ? String(call.transcript).trim().length : 0
  if (!outcome && transcriptLen < 40) {
    const callType = String(call.call_type || '').toLowerCase()
    const AUTOMATED = ['campaign', 'reengage', 're_engage', 'matchmaker', 'follow_up', 'followup', 'reminder']
    const isAutomated = AUTOMATED.some((t) => callType.includes(t))
    const retryMin = parseInt(process.env.NO_ANSWER_RETRY_MINUTES || '30', 10)

    await calls.updateOne({ _id: call._id }, {
      $set: { call_outcome: 'no_answer', status: 'no_answer', call_status: 'no_answer', updated_at: new Date() },
    })

    if (isAutomated && retryMin > 0) {
      await leads.updateOne({ _id: lead._id }, {
        $set: { status: 'follow_up', next_follow_up_date: new Date(Date.now() + retryMin * 60000), updated_at: new Date() },
      })
      console.log(`[post-call] no-answer (${callType}) → retry lead ${leadId} in ${retryMin}min`)
      return { ok: true, leadId, outcome: 'no_answer', applied: ['no_answer', 'retry_scheduled'] }
    }
    console.log(`[post-call] no-answer (${callType || 'manual'}) → no auto-retry`)
    return { ok: true, leadId, outcome: 'no_answer', applied: ['no_answer'] }
  }

  const { patch, note } = applyCallOutcome(outcome, call, lead)

  // Enrich the lead profile from the transcript — auto-fill budget / property type /
  // area / timeline / intent from what the customer actually said. Critical for warm
  // leads added with only name + phone: the call BUILDS their CRM record. Only fills
  // fields the lead is still missing (broker-entered data always wins); never throws.
  let enriched: string[] = []
  if (call.transcript && String(call.transcript).trim().length >= 40) {
    try {
      const { extractLeadProfileFromTranscript, mergeMissingProfile } = await import('@/lib/services/leadEnrichmentService')
      const extracted = await extractLeadProfileFromTranscript(String(call.transcript))
      const enrichPatch = mergeMissingProfile(lead, extracted)
      Object.assign(patch, enrichPatch)
      enriched = Object.keys(enrichPatch)
    } catch (err) {
      console.error('[post-call] transcript enrichment skipped:', (err as Error).message)
    }
  }

  await leads.updateOne({ _id: lead._id }, { $set: patch })

  const summary = String(call.call_summary || '').slice(0, 300)
  const objections = String(call.customer_objections || '').slice(0, 200)
  await recordAgentNote({
    leadId,
    agentId: String(call.agent_id || 'gharsoch_voice_runtime'),
    callId: String(call._id),
    note: [note, summary && `summary: ${summary}`, objections && `objections: ${objections}`]
      .filter(Boolean)
      .join(' | '),
    meta: { outcome, duration: call.duration || 0, direction: call.direction || 'outbound' },
  })

  console.log(`[post-call] reconciled lead ${leadId}: outcome='${outcome || 'none'}' →`, Object.keys(patch).join(','))
  return { ok: true, leadId, outcome, applied: Object.keys(patch) }
}
