import { NextResponse } from 'next/server'
import { getCollection } from '@/lib/mongodb'
import { auth } from '@/lib/auth'

/**
 * ONE-TIME DIAGNOSTIC ENDPOINT — DELETE AFTER USE
 * 
 * Reveals the broker ID mapping so we can fix DEFAULT_BROKER_ID.
 * Protected: requires admin session.
 * 
 * Hit: GET /api/debug/broker-audit
 */
export async function GET() {
  try {
    const session = await auth()
    if (!session?.user || (session.user as any).role !== 'admin') {
      return NextResponse.json({ error: 'Admin only' }, { status: 403 })
    }

    const users = await getCollection('users')
    const allUsers = await users.find({}).project({
      _id: 1,
      name: 1,
      email: 1,
      role: 1,
      status: 1,
      brokerage_id: 1,
      broker_id: 1,
      google_calendar_enabled: 1,
      google_calendar_id: 1,
    }).toArray()

    const currentSessionUser = {
      session_user_id: session.user.id,
      session_brokerage_id: (session.user as any).brokerage_id,
      session_role: (session.user as any).role,
    }

    const envBrokerId = process.env.DEFAULT_BROKER_ID || 'NOT SET'

    // Check which user the DEFAULT_BROKER_ID maps to
    const matchById = allUsers.find(u => String(u._id) === envBrokerId)
    const matchByBrokerageId = allUsers.find(u => String(u.brokerage_id) === envBrokerId)

    return NextResponse.json({
      env_DEFAULT_BROKER_ID: envBrokerId,
      current_session: currentSessionUser,
      match_by_id: matchById ? `FOUND: ${matchById.name} (${matchById.email})` : 'NOT FOUND',
      match_by_brokerage_id: matchByBrokerageId ? `FOUND: ${matchByBrokerageId.name} (${matchByBrokerageId.email})` : 'NOT FOUND',
      recommendation: !matchById && !matchByBrokerageId
        ? `DEFAULT_BROKER_ID "${envBrokerId}" is a PHANTOM — no user has this ID. Fix: set DEFAULT_BROKER_ID to session user _id: "${session.user.id}"`
        : 'ID mapping looks correct',
      all_users: allUsers.map(u => ({
        _id: String(u._id),
        name: u.name,
        email: u.email,
        role: u.role,
        brokerage_id: u.brokerage_id ? String(u.brokerage_id) : null,
        google_calendar_enabled: u.google_calendar_enabled,
      })),
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
