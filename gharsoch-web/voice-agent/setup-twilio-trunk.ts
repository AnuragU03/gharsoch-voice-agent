/**
 * setup-twilio-trunk.ts — create a LiveKit SIP *outbound* trunk that routes calls
 * through a Twilio Elastic SIP Trunk. Replaces the Python setup_plivo_trunk.py.
 *
 * Prereqs (Twilio Console → Elastic SIP Trunking → create a trunk):
 *   1. A Termination SIP URI, e.g.  gharsoch.pstn.twilio.com
 *   2. A Credential List on that trunk (username + password) for authenticated termination
 *   3. An Indian phone number assigned to the trunk (your caller-ID)
 *
 * Env required (gharsoch-web/.env):
 *   LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET
 *   TWILIO_SIP_TERMINATION_URI   e.g. gharsoch.pstn.twilio.com
 *   TWILIO_SIP_USERNAME          credential-list username
 *   TWILIO_SIP_PASSWORD          credential-list password
 *   TWILIO_CALLER_NUMBER         +91XXXXXXXXXX (the Twilio number)
 *
 * Run:  npx tsx voice-agent/setup-twilio-trunk.ts
 * Then put the printed ST_xxxxx into SIP_OUTBOUND_TRUNK_ID in BOTH .env files.
 */
import 'dotenv/config'
import { SipClient } from 'livekit-server-sdk'
import { SIPTransport } from '@livekit/protocol'

function normalizeHost(url: string) {
  return url.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://').replace(/\/$/, '')
}

async function main() {
  const {
    LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET,
    TWILIO_SIP_TERMINATION_URI, TWILIO_SIP_USERNAME, TWILIO_SIP_PASSWORD, TWILIO_CALLER_NUMBER,
  } = process.env

  const missing = Object.entries({
    LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET,
    TWILIO_SIP_TERMINATION_URI, TWILIO_SIP_USERNAME, TWILIO_SIP_PASSWORD, TWILIO_CALLER_NUMBER,
  }).filter(([, v]) => !v).map(([k]) => k)

  if (missing.length) {
    console.error('Missing env vars:\n  - ' + missing.join('\n  - '))
    process.exit(1)
  }

  const sip = new SipClient(normalizeHost(LIVEKIT_URL!), LIVEKIT_API_KEY!, LIVEKIT_API_SECRET!)

  // Idempotent: remove any previous trunks with this name so re-running doesn't
  // pile up duplicates (only one can be in .env at a time anyway).
  const TRUNK_NAME = 'gharsoch-twilio-outbound'
  for (const t of (await sip.listSipOutboundTrunk()) as any[]) {
    if (t.name === TRUNK_NAME) {
      await sip.deleteSipTrunk(t.sipTrunkId).catch(() => {})
      console.log('removed old trunk', t.sipTrunkId)
    }
  }

  console.log('Creating LiveKit outbound trunk → Twilio (%s)…', TWILIO_SIP_TERMINATION_URI)
  const trunk = await sip.createSipOutboundTrunk(
    TRUNK_NAME,
    TWILIO_SIP_TERMINATION_URI!,
    [TWILIO_CALLER_NUMBER!],
    {
      transport: SIPTransport.SIP_TRANSPORT_AUTO,
      authUsername: TWILIO_SIP_USERNAME!,
      authPassword: TWILIO_SIP_PASSWORD!,
    }
  )

  console.log('\n✓ Trunk created.')
  console.log('='.repeat(48))
  console.log(`SIP_OUTBOUND_TRUNK_ID=${trunk.sipTrunkId}`)
  console.log('='.repeat(48))
  console.log('\nAdd that to SIP_OUTBOUND_TRUNK_ID in BOTH gharsoch-web/.env and the voice agent .env, then restart.')
}

main().catch((err) => {
  console.error('Trunk creation failed:', err?.message || err)
  process.exit(1)
})
