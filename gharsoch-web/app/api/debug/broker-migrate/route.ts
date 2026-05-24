import { NextResponse } from 'next/server'
import { getCollection } from '@/lib/mongodb'
import { auth } from '@/lib/auth'

/**
 * ONE-TIME MIGRATION — DELETE AFTER USE
 * 
 * Fixes the phantom DEFAULT_BROKER_ID across all collections.
 * Changes: 6a01da7ae0391da9c110d91d → 6a071dab14a3c02566be8b64
 * 
 * Also sets brokerage_id on all admin users to the correct value.
 * 
 * Hit: POST /api/debug/broker-migrate
 */

const PHANTOM_ID = '6a01da7ae0391da9c110d91d'
const CORRECT_ID = '6a071dab14a3c02566be8b64' // Anurag's actual user _id

export async function POST() {
  try {
    const session = await auth()
    if (!session?.user || (session.user as any).role !== 'admin') {
      return NextResponse.json({ error: 'Admin only' }, { status: 403 })
    }

    const results: Record<string, any> = {}

    // 1. Fix leads.broker_id
    const leads = await getCollection('leads')
    const leadsResult = await leads.updateMany(
      { broker_id: PHANTOM_ID },
      { $set: { broker_id: CORRECT_ID, updated_at: new Date() } }
    )
    results.leads = { matched: leadsResult.matchedCount, modified: leadsResult.modifiedCount }

    // 2. Fix appointments.broker_id
    const appointments = await getCollection('appointments')
    const apptResult = await appointments.updateMany(
      { broker_id: PHANTOM_ID },
      { $set: { broker_id: CORRECT_ID, updated_at: new Date() } }
    )
    results.appointments = { matched: apptResult.matchedCount, modified: apptResult.modifiedCount }

    // 3. Fix calls.broker_id
    const calls = await getCollection('calls')
    const callsResult = await calls.updateMany(
      { broker_id: PHANTOM_ID },
      { $set: { broker_id: CORRECT_ID, updated_at: new Date() } }
    )
    results.calls = { matched: callsResult.matchedCount, modified: callsResult.modifiedCount }

    // 4. Fix action_items.broker_id
    const actionItems = await getCollection('action_items')
    const actionResult = await actionItems.updateMany(
      { broker_id: PHANTOM_ID },
      { $set: { broker_id: CORRECT_ID, updated_at: new Date() } }
    )
    results.action_items = { matched: actionResult.matchedCount, modified: actionResult.modifiedCount }

    // 5. Fix agent_runs.broker_id
    const agentRuns = await getCollection('agent_runs')
    const runsResult = await agentRuns.updateMany(
      { broker_id: PHANTOM_ID },
      { $set: { broker_id: CORRECT_ID } }
    )
    results.agent_runs = { matched: runsResult.matchedCount, modified: runsResult.modifiedCount }

    // 6. Set brokerage_id on all admin users (they belong to Anurag's brokerage)
    const users = await getCollection('users')
    const adminResult = await users.updateMany(
      { role: 'admin', $or: [{ brokerage_id: null }, { brokerage_id: { $exists: false } }] },
      { $set: { brokerage_id: CORRECT_ID } }
    )
    results.users_admin_brokerage_id_set = { matched: adminResult.matchedCount, modified: adminResult.modifiedCount }

    // 7. Also fix Menoone's phantom brokerage_id if it's wrong
    // Menoone currently has brokerage_id: 6a125fd994fb90b31ba92494 which is also a phantom
    // In a single-broker company, all users share the same brokerage_id
    const brokerResult = await users.updateMany(
      { role: 'broker', brokerage_id: { $ne: CORRECT_ID } },
      { $set: { brokerage_id: CORRECT_ID } }
    )
    results.users_broker_brokerage_id_fixed = { matched: brokerResult.matchedCount, modified: brokerResult.modifiedCount }

    return NextResponse.json({
      success: true,
      phantom_id: PHANTOM_ID,
      correct_id: CORRECT_ID,
      migrations: results,
      message: 'All documents migrated. Verify with /api/debug/broker-audit',
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
