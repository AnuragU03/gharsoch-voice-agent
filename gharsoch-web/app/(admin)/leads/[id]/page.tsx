import { notFound } from 'next/navigation'
import { auth } from '@/lib/auth'
import { requireBrokerId } from '@/lib/auth/requireBroker'
import { leadService } from '@/lib/services/leadService'
import { callService } from '@/lib/services/callService'
import { actionItemService } from '@/lib/services/actionItemService'
import { CustomerDetailClient } from './CustomerDetailClient'

export const dynamic = 'force-dynamic'

export default async function CustomerDetailPage({ params }: { params: { id: string } }) {
  const session = await auth()
  let brokerId: string
  try {
    brokerId = requireBrokerId(session)
  } catch (e) {
    notFound() // or redirect to login
  }
  
  try {
    const lead = await leadService.getById(params.id)
    
    if (!lead || String(lead.broker_id) !== String(brokerId)) {
      return notFound()
    }

    const initialActionItems = await actionItemService.list({ brokerId, leadId: params.id })
    
    const client = await (await import('@/lib/mongodb')).default
    const callsData = await client.db('test').collection('calls').find({ lead_id: params.id, superseded: { $ne: true } }).sort({ created_at: -1 }).limit(10).toArray()
    const initialCalls = callsData.map((c: any) => ({
      ...c,
      _id: String(c._id),
      created_at: new Date(c.created_at).toISOString(),
      updated_at: new Date(c.updated_at).toISOString(),
    })) as any[]

    return <CustomerDetailClient initialLead={lead} initialActionItems={initialActionItems} initialCalls={initialCalls} />
  } catch (error) {
    console.error('Error fetching lead details:', error)
    return notFound()
  }
}
