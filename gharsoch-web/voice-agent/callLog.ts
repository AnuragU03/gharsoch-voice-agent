/**
 * callLog.ts — in-process call-record wiring for the voice agent.
 *
 * The Python worker POSTed transcript/status events to /api/voice/events; the
 * in-repo agent writes the SAME fields directly to the `calls` collection via
 * lib/mongodb, so the existing Call Review UI / dashboards keep working with
 * zero HTTP hops. Field shapes mirror app/api/voice/events/route.ts exactly.
 */
import { getCollection } from '@/lib/mongodb'

function identityFilter(identity: string) {
  return {
    $or: [
      { voice_call_id: identity },
      { room_name: identity },
      { live_session_id: identity },
    ],
  }
}

/** Mark the call active when the agent joins / the customer picks up. */
export async function markCallActive(roomName: string): Promise<void> {
  try {
    const calls = await getCollection('calls')
    await calls.updateOne(identityFilter(roomName), {
      $set: {
        call_status: 'in-progress',
        status: 'in-progress',
        voice_status: 'active',
        started_at: new Date(),
        updated_at: new Date(),
      },
      $push: { voice_events: { type: 'call_started', occurred_at: new Date() } } as any,
    })
  } catch (err) {
    console.error('[callLog] markCallActive failed:', (err as Error).message)
  }
}

/** Append one transcript line ("Agent: …" / "Customer: …") to the call record. */
export async function appendTranscript(roomName: string, role: 'agent' | 'customer', text: string): Promise<void> {
  const line = `${role === 'agent' ? 'Agent' : 'Customer'}: ${text}`.trim()
  if (!text.trim()) return
  try {
    const calls = await getCollection('calls')
    const existing = await calls.findOne(identityFilter(roomName), { projection: { transcript: 1 } })
    if (!existing) return
    await calls.updateOne(
      { _id: existing._id },
      {
        $set: {
          transcript: existing.transcript ? `${existing.transcript}\n${line}` : line,
          updated_at: new Date(),
        },
      }
    )
  } catch (err) {
    console.error('[callLog] appendTranscript failed:', (err as Error).message)
  }
}

/** Finalize the call record on teardown (duration, status). Outcome/summary come from tools. */
export async function finalizeCall(roomName: string, durationSeconds: number): Promise<void> {
  try {
    const calls = await getCollection('calls')
    await calls.updateOne(identityFilter(roomName), {
      $set: {
        call_status: 'completed',
        status: 'completed',
        voice_status: 'completed',
        ended_at: new Date(),
        duration: Math.round(durationSeconds),
        updated_at: new Date(),
      },
      $push: { voice_events: { type: 'call_ended', occurred_at: new Date() } } as any,
    })
  } catch (err) {
    console.error('[callLog] finalizeCall failed:', (err as Error).message)
  }
}

/**
 * Customer memory for prompt hydration — recent call summaries for this phone
 * (replaces the Python worker's local-JSON memory store with the real call history).
 */
export async function getCustomerMemory(customerPhone: string): Promise<string> {
  if (!customerPhone) return ''
  try {
    const calls = await getCollection('calls')
    const recent = await calls
      .find(
        { lead_phone: customerPhone, call_summary: { $exists: true, $nin: ['', null] } },
        { projection: { call_summary: 1, call_outcome: 1, created_at: 1 } }
      )
      .sort({ created_at: -1 })
      .limit(3)
      .toArray()

    if (!recent.length) return ''
    return recent
      .map((c: any) => {
        const when = c.created_at ? new Date(c.created_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }) : ''
        return `- [${when}] outcome: ${c.call_outcome || 'unknown'} — ${String(c.call_summary).slice(0, 240)}`
      })
      .join('\n')
  } catch (err) {
    console.error('[callLog] getCustomerMemory failed:', (err as Error).message)
    return ''
  }
}
