/** read-only: list LiveKit SIP outbound trunks + show the configured SIP_OUTBOUND_TRUNK_ID. */
import 'dotenv/config'
import { SipClient } from 'livekit-server-sdk'

function host(u?: string) { return (u || '').replace(/^wss:/, 'https:').replace(/^ws:/, 'http:') }

async function main() {
  const url = host(process.env.LIVEKIT_URL)
  const sip = new SipClient(url, process.env.LIVEKIT_API_KEY!, process.env.LIVEKIT_API_SECRET!)
  console.log('LIVEKIT_URL:', process.env.LIVEKIT_URL)
  console.log('configured SIP_OUTBOUND_TRUNK_ID (.env):', process.env.SIP_OUTBOUND_TRUNK_ID || '(unset)')
  try {
    const trunks = await sip.listSipOutboundTrunk()
    console.log(`\noutbound trunks on this project: ${trunks.length}`)
    for (const t of trunks) {
      console.log(`  id=${t.sipTrunkId} name=${(t as any).name || ''} numbers=${JSON.stringify((t as any).numbers || [])} addr=${(t as any).address || ''}`)
    }
    const configured = process.env.SIP_OUTBOUND_TRUNK_ID
    const found = trunks.some((t) => t.sipTrunkId === configured)
    console.log(`\nconfigured trunk exists on project: ${found ? 'YES' : 'NO  <-- this is why calls fail'}`)
  } catch (e) {
    console.error('listSipOutboundTrunk failed:', (e as Error).message)
  }
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
