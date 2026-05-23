import { NextRequest, NextResponse } from 'next/server'
import { auth, authErrorResponse } from '@/lib/auth'
import { requireBrokerId, BrokerScopeMissingError } from '@/lib/auth/requireBroker'
import { callInsightAgentService } from '@/lib/services/callInsightAgentService'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await auth()
    let brokerId: string
    try {
      brokerId = requireBrokerId(session)
    } catch (e) {
      if (e instanceof BrokerScopeMissingError) return NextResponse.json({ error: e.message }, { status: 403 })
      throw e
    }

    const { id } = params
    if (!id) {
      return NextResponse.json({ success: false, error: 'Call ID is required' }, { status: 400 })
    }

    // Call Insight Agent will throw if call not found or no transcript
    const analysis = await callInsightAgentService.analyzeCall(id)

    return NextResponse.json({ success: true, analysis })
  } catch (error) {
    const authResponse = authErrorResponse(error)
    if (authResponse) return authResponse
    console.error('[API/Calls/Analyze] POST Error:', error)
    return NextResponse.json({ success: false, error: (error as Error).message }, { status: 500 })
  }
}
