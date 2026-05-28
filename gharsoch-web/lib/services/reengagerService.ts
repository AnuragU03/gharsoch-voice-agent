import clientPromise from '@/lib/mongodb'
import { getCollection } from '@/lib/mongodb'
import { ObjectId } from 'mongodb'
import { triggerReengageCall } from '@/lib/vapiClient'
import { tryAcquireLeadLock, releaseLeadLock } from './leadLockService'
import { leadHasRecentOutboundCall } from './callService'

const DB_NAME = 'test'
const REENGAGE_INTERVAL_DAYS = parseInt(process.env.REENGAGE_INTERVAL_DAYS || '60', 10)

export interface ReengageResult {
  ok: boolean
  reason?: string
  call_id?: string
}

// ── Helpers ────────────────────────────────────────────────────────────────

function formatVisitDateHuman(date: Date | string): string {
  const d = new Date(date)
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

function formatNowIST(): string {
  return new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
}

// ── Eligibility Check ──────────────────────────────────────────────────────

/**
 * Pure eligibility check — no side effects.
 * Exported for use in cron sweep.
 */
export async function checkEligibility(lead: any): Promise<{ eligible: boolean; reason?: string }> {
  if (lead.dnd_status || lead.dnc_flag) {
    return { eligible: false, reason: 'dnc_blocked' }
  }

  if (lead.status === 'closed' || lead.status === 'lost' || lead.status === 'not_interested') {
    return { eligible: false, reason: 'lead_terminal_status' }
  }

  if (!lead.last_visit_property_id || !lead.last_visit_date || !lead.last_visit_type) {
    return { eligible: false, reason: 'no_visit_history' }
  }

  // Source-aware cooldown — only checks reengage-type calls, not matchmaker/campaign
  const leadObjId = new ObjectId(String(lead._id))
  const recentCall = await leadHasRecentOutboundCall(leadObjId, 240, { source: 're_engager' })
  if (recentCall) {
    return { eligible: false, reason: 'cooldown_active' }
  }

  // 60-day interval check
  if (lead.last_reengage_attempted_at) {
    const daysSinceLastReengage = Math.floor(
      (Date.now() - new Date(lead.last_reengage_attempted_at).getTime()) / (1000 * 60 * 60 * 24)
    )
    if (daysSinceLastReengage < REENGAGE_INTERVAL_DAYS) {
      return { eligible: false, reason: `reengage_interval_not_met_${daysSinceLastReengage}d` }
    }
  }

  return { eligible: true }
}

// ── Core Trigger ───────────────────────────────────────────────────────────

/**
 * Eligibility check + auto-fire re-engage call.
 * Called from: leadService.create() (on-add) AND /api/cron/re-engage (daily sweep).
 */
export async function checkAndFireReengage(leadId: string): Promise<ReengageResult> {
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const leadsCol = db.collection('leads')

  let lead: any = null
  try {
    lead = await leadsCol.findOne({ _id: new ObjectId(leadId) })
  } catch {
    lead = await leadsCol.findOne({ _id: leadId as any })
  }

  if (!lead) return { ok: false, reason: 'lead_not_found' }

  const eligibility = await checkEligibility(lead)
  if (!eligibility.eligible) {
    return { ok: false, reason: eligibility.reason }
  }

  // Lead lock — prevents matchmaker / follow-up from competing
  const lock = await tryAcquireLeadLock(
    lead._id.toString(),
    'reengage',
    `Auto-fire re-engage for ${lead.last_visit_type} on ${lead.last_reengage_attempted_at ? 'cron sweep' : 'lead create'}`
  )
  if (!lock) {
    return { ok: false, reason: 'locked_by_other_cron' }
  }

  try {
    // Resolve broker info
    const broker = lead.broker_id
      ? await db.collection('users').findOne({ _id: new ObjectId(lead.broker_id) }).catch(() => null)
      : null
    const brokerName = (broker as any)?.name || 'Aapka broker'
    const brokerPhone = (broker as any)?.phone || ''

    // Resolve property info
    const property = lead.last_visit_property_id
      ? await db.collection('properties').findOne({ _id: new ObjectId(lead.last_visit_property_id) }).catch(() => null)
      : null

    const daysSinceVisit = Math.floor(
      (Date.now() - new Date(lead.last_visit_date).getTime()) / (1000 * 60 * 60 * 24)
    )

    const result = await triggerReengageCall({
      phone: lead.phone,
      name: lead.name,
      visitType: lead.last_visit_type || 'site_visit',
      lastVisitProperty: lead.last_visit_property || (property as any)?.title || 'humare paas',
      lastVisitPropertyLocation: (property as any)?.location || '',
      lastVisitDateHuman: formatVisitDateHuman(lead.last_visit_date),
      daysSinceVisit,
      lastVisitSummary: lead.last_visit_summary || '',
      propertyType: lead.property_type || '',
      locationPref: lead.location_pref || '',
      budgetRange: lead.budget_range || '',
      brokerName,
      brokerPhone,
    })

    if (result.success) {
      // Insert call record
      await db.collection('calls').insertOne({
        lead_id: lead._id.toString(),
        lead_name: lead.name,
        lead_phone: lead.phone,
        agent_name: 'Re-engage Agent',
        agent_id: process.env.VAPI_ASSISTANT_REENGAGE_ID || 'system',
        campaign_id: 'auto-reengage',
        direction: 'outbound',
        call_type: 'reengage',
        duration: 0,
        disposition: 'queued',
        call_outcome: 'pending',
        vapi_call_id: result.callId,
        matched_property_id: lead.last_visit_property_id,
        broker_id: lead.broker_id,
        created_at: new Date(),
        updated_at: new Date(),
      })

      // Stamp last_contacted_at and gate matchmaker
      await leadsCol.updateOne(
        { _id: lead._id },
        { 
          $set: { 
            last_contacted_at: new Date(), 
            updated_at: new Date(),
            matchmaker_skip_until: new Date(Date.now() + 4 * 60 * 60 * 1000), // 4 hours
            reengage_fired_at: new Date()
          } 
        }
      )
    }

    // Log to agent_execution_logs for observability
    const execCol = await getCollection('agent_execution_logs')
    await execCol.insertOne({
      agent_name: 'reengager_auto_trigger',
      lead_id: lead._id.toString(),
      broker_id: lead.broker_id,
      message: `Re-engage call ${result.success ? 'triggered' : 'failed'}. Visit type: ${lead.last_visit_type}, property: ${lead.last_visit_property}, ${daysSinceVisit} days ago.`,
      metadata: {
        call_id: result.callId,
        visit_type: lead.last_visit_type,
        days_since_visit: daysSinceVisit,
        source_trigger: lead.last_reengage_attempted_at ? 'cron_sweep' : 'on_create',
        success: result.success,
        error: result.error,
      },
      created_at: new Date(),
    })

    return { ok: result.success, call_id: result.callId, reason: result.error }
  } catch (err: any) {
    await releaseLeadLock(lead._id.toString(), 'reengage')
    console.error('[reengagerService] Trigger failed:', err.message)
    throw err
  }
}

// ── Webhook Callback ───────────────────────────────────────────────────────

/**
 * Called by webhook after re-engage call ends.
 * Updates lead's reengage history + last_reengage_attempted_at.
 */
export async function recordReengageAttempt(input: {
  lead_id: string
  call_id: string
  outcome: string
  visit_type_at_attempt: string
}) {
  const client = await clientPromise
  const leadsCol = client.db(DB_NAME).collection('leads')

  await leadsCol.updateOne(
    { _id: new ObjectId(input.lead_id) },
    {
      $set: {
        last_reengage_attempted_at: new Date(),
        updated_at: new Date(),
      },
      $push: {
        lead_reengage_history: {
          attempted_at: new Date(),
          call_id: input.call_id,
          outcome: input.outcome,
          visit_type_at_attempt: input.visit_type_at_attempt,
        } as any,
      },
    }
  )
}
