/**
 * POST /api/demo/start-calls
 *
 * Triggers sequential re-engage voice calls on all warm demo leads in the DB.
 * Each call waits for the previous one to complete before starting the next.
 * Returns immediately with the first call info — subsequent calls happen in background.
 *
 * Body (optional): { leadIds?: string[] } — specific leads to call; defaults to all is_demo leads.
 */
import { NextResponse } from 'next/server'
import { getCollection } from '@/lib/mongodb'
import { triggerReengageCall } from '@/lib/voiceRuntime'
import { callEventBus } from '@/lib/callEvents'
import type { CallCompletedEvent } from '@/lib/callEvents'

function waitForCallCompletion(voiceCallId: string, maxWaitMs = 10 * 60 * 1000): Promise<void> {
  return new Promise((resolve) => {
    let resolved = false
    const onCompleted = (ev: CallCompletedEvent) => {
      if (ev.voiceCallId === voiceCallId || ev.roomName === voiceCallId) { cleanup(); resolve() }
    }
    const timer = setTimeout(() => { if (!resolved) { cleanup(); resolve() } }, maxWaitMs)
    function cleanup() { if (resolved) return; resolved = true; clearTimeout(timer); callEventBus.off('call:completed', onCompleted) }
    callEventBus.on('call:completed', onCompleted)
  })
}

// Track calling state so UI can poll status
let callingState: { active: boolean; current: string; completed: string[]; pending: string[]; results: any[] } = {
  active: false, current: '', completed: [], pending: [], results: [],
}

export async function GET() {
  return NextResponse.json(callingState)
}

export async function POST() {
  if (callingState.active) {
    return NextResponse.json({ ok: false, error: 'Calls already in progress', state: callingState }, { status: 409 })
  }

  try {
    const leads = await getCollection('leads')
    const callsCollection = await getCollection('calls')
    const brokerName = process.env.VOICE_BROKER_NAME || 'Demo Broker'

    // Get all warm demo leads
    const demoLeads = await leads.find({
      is_demo: true, is_warm_lead: true, dnd_status: { $ne: true }, is_deleted: { $ne: true },
    }).toArray() as any[]

    if (demoLeads.length === 0) {
      return NextResponse.json({ ok: false, error: 'No demo leads found. Click "Load Leads" first.' }, { status: 400 })
    }

    // Initialize state
    callingState = {
      active: true,
      current: demoLeads[0].name,
      completed: [],
      pending: demoLeads.slice(1).map((l: any) => l.name),
      results: [],
    }

    // Run calls sequentially in background (don't block the response)
    void (async () => {
      const now = new Date()
      for (let i = 0; i < demoLeads.length; i++) {
        const lead = demoLeads[i]
        callingState.current = lead.name

        try {
          const result = await triggerReengageCall({
            phone: lead.phone,
            name: lead.name,
            visitType: lead.last_visit_type || 'office_walkin',
            lastVisitProperty: lead.matched_property_title || lead.last_visit_property || '',
            lastVisitDateHuman: (lead.last_visit_date || now).toLocaleDateString('en-IN', {
              day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata',
            }),
            daysSinceVisit: Math.round((now.getTime() - new Date(lead.last_visit_date || now).getTime()) / (24 * 60 * 60 * 1000)),
            lastVisitSummary: lead.last_visit_summary || '',
            propertyType: lead.property_type,
            locationPref: lead.location_pref,
            budgetRange: lead.budget_range,
            brokerName,
            leadId: String(lead._id),
          })

          const callResult = {
            lead: lead.name, phone: lead.phone, builder: lead.builder_interest || '',
            success: result.success, callId: result.voiceCallId, roomName: result.roomName,
            joinUrl: result.joinUrl, error: result.error,
          }
          callingState.results.push(callResult)

          if (result.success && result.voiceCallId) {
            await callsCollection.updateOne(
              { voice_call_id: result.voiceCallId },
              { $set: { lead_id: String(lead._id), lead_name: lead.name, lead_phone: lead.phone, builder_interest: lead.builder_interest, is_demo_call: true, updated_at: now } }
            )
            console.log(`[calls] ✓ ${lead.name} → ${result.roomName}`)

            // Wait for this call to finish before next
            if (i < demoLeads.length - 1) {
              await waitForCallCompletion(result.voiceCallId)
              await new Promise((r) => setTimeout(r, 2000))
            }
          }
        } catch (err: any) {
          callingState.results.push({ lead: lead.name, success: false, error: err.message })
        }

        callingState.completed.push(lead.name)
        callingState.pending = demoLeads.slice(i + 2).map((l: any) => l.name)
      }

      callingState.active = false
      callingState.current = ''
      console.log('[calls] ✓ All demo calls completed sequentially.')
    })()

    // Return immediately with first call info
    return NextResponse.json({
      ok: true,
      totalLeads: demoLeads.length,
      leads: demoLeads.map((l: any) => ({ name: l.name, phone: l.phone, builder: l.builder_interest })),
      message: `Starting ${demoLeads.length} sequential calls. Poll GET /api/demo/start-calls for status.`,
    })
  } catch (err: any) {
    callingState.active = false
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 })
  }
}
