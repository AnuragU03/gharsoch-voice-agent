/**
 * instrumentation.node.ts — Node.js-only startup logic.
 * Only imported when NEXT_RUNTIME === 'nodejs'.
 *
 * Seeds demo leads into the DB (fast, no voice calls).
 * Voice calls are triggered manually via the "Load from DB & Call" button.
 */
import { getCollection } from './lib/mongodb'

export async function onStart() {
  const brokerId = process.env.DEFAULT_BROKER_ID
  if (!brokerId || !process.env.DATABASE_URL) return

  try {
    await new Promise((r) => setTimeout(r, 2000)) // let DB connection warm up

    const leads = await getCollection('leads')
    const properties = await getCollection('properties')

    // Check if demo leads already exist — skip if yes (fast path)
    const existing = await leads.countDocuments({ is_demo: true })
    if (existing >= 2) {
      console.log(`[startup] ${existing} demo leads already in DB — skipping seed.`)
      return
    }

    // Delete old leads and seed fresh
    await leads.deleteMany({})

    const powaiProp: any = await properties.findOne({
      location: { $regex: 'powai', $options: 'i' }, status: 'available', is_deleted: { $ne: true },
    })
    const andheriProp: any = await properties.findOne({
      location: { $regex: 'andheri', $options: 'i' }, status: 'available', is_deleted: { $ne: true },
    })

    const now = new Date()
    const DEMO_LEADS = [
      {
        phone: '+919999988711', name: 'Rajesh Mehra', builder_interest: 'Lodha Group',
        location_pref: powaiProp?.location || 'Powai', place: powaiProp?.city || 'Mumbai',
        property_type: '2BHK', budget_range: '1.5-2 cr',
        matched_property_id: powaiProp ? String(powaiProp._id) : '',
        matched_property_title: powaiProp?.title || 'Lodha Sterling',
        last_visit_property: powaiProp?.title || 'Lodha Sterling',
        last_visit_date: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
        last_visit_summary: 'Visited Lodha Sterling, liked amenities, asked about 2BHK pricing.',
        last_visit_type: 'office_walkin',
        notes: 'Interested in Lodha Group projects. Warm lead from builder event.',
      },
      {
        phone: '+919999978339', name: 'Priya Sharma', builder_interest: 'Godrej Properties',
        location_pref: andheriProp?.location || 'Andheri East', place: andheriProp?.city || 'Mumbai',
        property_type: '3BHK', budget_range: '2.5-3.5 cr',
        matched_property_id: andheriProp ? String(andheriProp._id) : '',
        matched_property_title: andheriProp?.title || 'Godrej Nest',
        last_visit_property: andheriProp?.title || 'Godrej Nest',
        last_visit_date: new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000),
        last_visit_summary: 'Visited Godrej site, interested in 3BHK, budget flexible.',
        last_visit_type: 'site_visit',
        notes: 'Interested in Godrej Properties. Referred by existing client.',
      },
    ]

    for (const demo of DEMO_LEADS) {
      await leads.insertOne({
        ...demo, broker_id: brokerId, status: 'warm', interest_level: 'warm',
        is_warm_lead: true, dnd_status: false, is_deleted: false, is_demo: true,
        preferred_language: 'hi', purpose: 'buy', qualification_status: 'qualified',
        source: 'demo_seed', email: '', assigned_agent_id: '', lead_score: 70,
        follow_up_count: 1, total_calls: 0, first_call_completed: false,
        customer_requirements: `${demo.property_type}, ${demo.budget_range}, ${demo.location_pref}`,
        timeline: '3-6 months', objections: '', followup_reason: 'Warm lead',
        last_contacted_at: demo.last_visit_date,
        next_follow_up_date: new Date(now.getTime() - 60 * 60 * 1000),
        last_reengage_attempted_at: null, created_at: now, updated_at: now,
      })
    }
    console.log('[startup] ✓ seeded 2 demo leads (Rajesh Mehra + Priya Sharma). Use "Load from DB & Call" to trigger voice calls.')
  } catch (err: any) {
    console.warn('[startup] seed failed (non-fatal):', err.message)
  }
}
