/**
 * test-phone-call.ts — place a REAL outbound call to a phone via the LiveKit↔Twilio
 * SIP trunk, straight through voiceRuntime (no lead/DB row required).
 *
 * Prereq: the worker must be running in another terminal → npm run voice:agent
 *         and SIP_OUTBOUND_TRUNK_ID must be set in .env.
 *
 * Run:  npx tsx voice-agent/test-phone-call.ts +91XXXXXXXXXX "Your Name" reengage
 *       (or: npm run voice:call -- +91XXXXXXXXXX "Your Name" reengage)
 *
 * It creates a call row + LiveKit room, dials your number through Twilio, and the
 * running worker auto-joins the room and starts talking. Transcript + tool events
 * land on the call record (visible in Call Logs / Call Review).
 */
import 'dotenv/config'
import { triggerOutboundCall } from '@/lib/voiceRuntime'

async function main() {
  const customerPhone = process.argv[2]
  const customerName = process.argv[3] || 'Test Customer'
  const callType = process.argv[4] || 'reengage'

  if (!customerPhone) {
    console.error('Usage: npm run voice:call -- +91XXXXXXXXXX "Your Name" [reengage|matchmaker|follow_up_callback|appointment_reminder|campaign]')
    process.exit(1)
  }
  if (!process.env.SIP_OUTBOUND_TRUNK_ID) {
    console.error('SIP_OUTBOUND_TRUNK_ID is not set in .env — run `npm run voice:trunk` first.')
    process.exit(1)
  }

  console.log(`Dialing ${customerPhone} (${customerName}) as call_type=${callType} …`)
  const result = await triggerOutboundCall({
    customerPhone,
    customerName,
    callType,
    metadata: {
      customer_name: customerName,
      customer_phone: customerPhone,
      call_purpose: callType,
      call_type: callType,
    },
  })

  console.log('\nResult:')
  console.log(JSON.stringify(result, null, 2))
  if (result.success) {
    console.log(`\n✓ Dialing. Your phone should ring shortly. Room: ${result.roomName}`)
    console.log('  Watch the worker terminal for the agent joining + transcript.')
  } else {
    console.log(`\n✗ Not dialed: ${result.status} — ${result.error}`)
  }
  process.exit(0)
}

main().catch((err) => {
  console.error('FAILED:', err?.message || err)
  process.exit(1)
})
