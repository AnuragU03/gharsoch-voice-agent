import { notFound } from 'next/navigation'
import { callService } from '@/lib/services/callService'
import { CallReviewClient } from './CallReviewClient'

export const dynamic = 'force-dynamic'

export default async function CallReviewPage({ params }: { params: { id: string } }) {
  const call = await callService.getCallDetails(params.id)
  
  if (!call) {
    notFound()
  }

  return (
    <div className="flex-1 w-full max-w-7xl mx-auto py-6">
      <CallReviewClient initialCall={call} />
    </div>
  )
}
