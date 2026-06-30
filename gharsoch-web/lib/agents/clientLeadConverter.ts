import { createLead } from '@/lib/services/leadService'
import { getCollection } from '@/lib/mongodb'
import { openaiChatCompletion } from '@/lib/openaiClient'
import { ObjectId } from 'mongodb'

export interface ConvertClientResult {
  lead_id?: string
  rejected?: boolean
  reason?: string
  score?: number
  rationale?: string
  ok?: boolean
  error?: string
}

/**
 * convertClientToLead — the former "Client → Lead Converter" agent, FOLDED into a
 * plain client→lead hook (no separate agent run / dashboard ceremony). Fired in the
 * background from the `client.created` event.
 *
 *  - Rejects only genuinely unusable records (no phone). This is a cold-call CRM, so
 *    missing budget/timeline is the REASON to call, never a reason to reject.
 *  - WARM leads (is_warm_lead flag OR broker_warm_list source) SKIP cold scoring
 *    entirely — no numeric score — and route to the warm/follow-up agent.
 *  - COLD leads get a gpt-4o readiness score (not a completeness gate) and route via
 *    the orchestrator's lead.qualified confidence gate.
 */
export async function convertClientToLead(clientId: string): Promise<ConvertClientResult> {
  const clients = await getCollection('clients')
  const client = await clients.findOne({ _id: new ObjectId(clientId) })
  if (!client) throw new Error('Client not found')

  // Hard gate: only a contactable phone is truly required.
  if (!client.phone) {
    await clients.updateOne(
      { _id: client._id },
      { $set: { conversion_status: 'rejected', conversion_reason: 'no_phone', updated_at: new Date() } }
    )
    return { rejected: true, reason: 'no_phone' }
  }

  // WARM leads are relationship contacts (broker's own book), NOT cold prospects —
  // they must not be cold-scored. Skip GPT scoring and route to the warm playbook.
  const isWarm = client.is_warm_lead === true || client.source === 'broker_warm_list'
  let parsed: { score: number | null; rationale: string; qualified: boolean }

  if (isWarm) {
    parsed = {
      score: null,
      rationale: 'Warm relationship lead — generic re-engagement, not cold-scored.',
      qualified: true,
    }
  } else {
    // GPT-4o lead-score — readiness signal only, NOT a completeness gate.
    const gptResult = await openaiChatCompletion({
      model: 'gpt-4o',
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You score a real-estate lead for a COLD-CALL CRM where an AI agent will phone the person to collect any missing details (budget, timeline, exact requirement). ' +
            'Therefore missing budget/timeline/notes is EXPECTED and must NOT lower the score much — the call exists to gather them. ' +
            'Score 0-100 on genuine intent + contactability: a real person with a phone and any property interest (buy/rent, a config like 1BHK, or an area) scores 55-80. ' +
            'Score below 40 (qualified=false) ONLY for genuinely unusable records: obvious test/spam/junk data, gibberish names, or an explicit "not interested / do not contact". ' +
            'Return JSON {score:number, rationale:string, qualified:boolean}. qualified=true when score >= 40.',
        },
        { role: 'user', content: JSON.stringify(client) },
      ],
    })
    parsed = JSON.parse(gptResult.content || '{}')
    const isQualified = parsed.qualified === true || (typeof parsed.score === 'number' && parsed.score >= 40)

    if (!isQualified) {
      await clients.updateOne(
        { _id: client._id },
        { $set: { conversion_status: 'rejected', conversion_reason: parsed.rationale, lead_score: parsed.score, updated_at: new Date() } }
      )
      return { rejected: true, reason: parsed.rationale, score: parsed.score ?? undefined }
    }
  }

  if (!client.broker_id) {
    console.error(`[convertClientToLead] client ${client._id} has no broker_id — cannot create lead`)
    return { ok: false, rejected: true, reason: 'client_missing_broker', error: 'Client missing broker_id' }
  }

  const result = await createLead({
    broker_id: client.broker_id,
    client_id: client._id,
    name: client.name,
    phone: client.phone,
    email: client.email,
    location_pref: client.location_pref,
    property_type: client.property_type,
    budget_range: client.budget_range,
    notes: client.notes,
    // Requirement spec rides client → lead so the voice agent can qualify against it.
    ...(client.purpose ? { purpose: client.purpose } : {}),
    ...(client.min_carpet_sqft != null ? { min_carpet_sqft: client.min_carpet_sqft } : {}),
    ...(client.facing_pref ? { facing_pref: client.facing_pref } : {}),
    ...(client.area_reason ? { area_reason: client.area_reason } : {}),
    ...(isWarm ? { is_warm_lead: true } : {}),
    source: client.source ?? 'client_converter',
    // Warm leads aren't cold-scored: label 'warm' and write NO numeric lead_score.
    interest_level: isWarm ? 'warm' : ((parsed.score ?? 0) >= 75 ? 'hot' : (parsed.score ?? 0) >= 60 ? 'warm' : 'cold'),
    ...(typeof parsed.score === 'number' ? { lead_score: parsed.score } : {}),
    qualification_rationale: parsed.rationale,
    qualification_status: isWarm ? 'not_required' : 'pending',
    status: 'new',
    dnd_status: false,
    // G7: forward engagement fields — triggers re-engage call via leadService.create.
    ...(client.last_visit_type && client.last_visit_property_id && client.last_visit_date ? {
      last_visit_type: client.last_visit_type,
      last_visit_property_id: client.last_visit_property_id,
      last_visit_date: client.last_visit_date,
      last_visit_property: client.last_visit_property || '',
      last_visit_summary: client.last_visit_summary || '',
    } : {}),
  })

  if (!result.ok) {
    console.error(`[convertClientToLead] createLead failed: ${result.reason}`)
    return { ok: false, rejected: true, reason: result.reason, error: 'Lead creation failed' }
  }

  const leadId = result.lead_id as ObjectId
  await clients.updateOne(
    { _id: client._id },
    { $set: { conversion_status: 'converted', lead_id: leadId, ...(typeof parsed.score === 'number' ? { lead_score: parsed.score } : {}), updated_at: new Date() } }
  )
  console.log(`[convertClientToLead] client ${client._id} → lead ${leadId} (warm=${isWarm}, score=${parsed.score})`)

  // ── WhatsApp notification: send confirmation to the converted customer ──
  // Routes through whatsappService (respects WHATSAPP_MODE, incl. plivo). Non-fatal.
  if (client.phone) {
    try {
      const { whatsappService, resolveWhatsappLanguage } = await import('@/lib/services/whatsappService')
      const lang = resolveWhatsappLanguage(client.preferred_language)
      const brokerName = process.env.VOICE_BROKER_NAME || 'Your Advisor'
      const brokerPhone = process.env.VOICE_BROKER_PHONE || ''
      const messageText = `Hi ${client.name},\n\nThank you for your interest! We've matched you with our property advisor ${brokerName} who will help you find the right property.\n\nYou'll receive a call shortly to discuss your requirements.\n\nIf you have questions, reply here or call us at ${brokerPhone}.\n\nThanks,\nGharSoch Team`
      await whatsappService.sendWhatsapp({
        lead_id: leadId.toString(),
        broker_id: String(client.broker_id || ''),
        message_type: 'post_call_followup',
        message_text: messageText,
        language: lang,
        to_phone: client.phone,
        idempotency_key: `conversion_confirmed:${clientId}:${leadId}`,
      })
      console.log(`[convertClientToLead] WhatsApp conversion confirmation sent to ${client.name}`)
    } catch (err) {
      console.error('[convertClientToLead] WhatsApp send failed (non-fatal):', (err as Error).message)
    }
  }

  // Routing — unchanged from the agent version.
  if (client.last_visit_type) {
    // Re-engager auto-fires via the leadService.create() hook; matchmaker skips (reengage gate).
  } else if (isWarm) {
    // Warm relationship, no visit history → generic warm re-engage call (gated by the
    // auto_fire_warm_calls setting; otherwise it waits for the daily cron / manual Start Call).
    try {
      const { getSystemConfig } = await import('@/lib/services/systemConfigService')
      const cfg = await getSystemConfig()
      if (cfg.auto_fire_warm_calls) {
        const { dispatchEvent } = await import('@/lib/orchestrator')
        dispatchEvent({ type: 'lead.created', leadId: leadId.toString(), isWarm: true })
      } else {
        console.log('[convertClientToLead] auto_fire_warm_calls off — warm lead queued for cron/manual')
      }
    } catch (err) {
      console.error('[convertClientToLead] warm lead.created dispatch failed:', (err as Error).message)
    }
  } else {
    // Fresh COLD lead → confidence gate decides immediate matchmaker dial vs nurture.
    try {
      const { dispatchEvent } = await import('@/lib/orchestrator')
      dispatchEvent({ type: 'lead.qualified', leadId: leadId.toString(), score: parsed.score ?? 0 })
    } catch (err) {
      console.error('[convertClientToLead] lead.qualified dispatch failed:', (err as Error).message)
    }
  }

  return { lead_id: leadId.toString(), score: parsed.score ?? undefined, rationale: parsed.rationale }
}
