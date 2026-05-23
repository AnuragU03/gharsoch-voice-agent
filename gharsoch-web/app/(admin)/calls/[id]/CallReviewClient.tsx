'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ArrowLeft, Phone, Clock, BrainCircuit, FileText, AlertTriangle, CheckCircle2 } from 'lucide-react'
import type { CallDetail } from '@/lib/services/callService'
import { ToolActivityPanel } from '@/components/calls/ToolActivityPanel'

export function CallReviewClient({ initialCall }: { initialCall: CallDetail }) {
  const [call, setCall] = useState(initialCall)
  const [analyzing, setAnalyzing] = useState(false)

  const transcriptSegments: Array<{ speaker: string; text: string }> = (() => {
    if (call.transcript_segments && call.transcript_segments.length > 0) {
      return call.transcript_segments
    }
    const raw = (call as any).transcript
    if (!raw) return []
    if (Array.isArray(raw)) return raw.map((l: any) => ({ speaker: String(l.speaker || l.role || 'Agent'), text: String(l.text || l.content || '') })).filter(l => l.text)
    if (typeof raw === 'string') return raw.split('\n').filter(Boolean).map((line: string) => {
      const [s, ...rest] = line.split(':')
      return rest.length ? { speaker: s.trim(), text: rest.join(':').trim() } : { speaker: 'Agent', text: line }
    })
    return []
  })()

  const handleAnalyze = async () => {
    setAnalyzing(true)
    try {
      const res = await fetch(`/api/calls/${call._id}/analyze`, { method: 'POST' })
      if (res.ok) {
        const updated = await fetch(`/api/calls/lead/${call.lead_id}`).then(r => r.json())
        if (updated.success && updated.data) {
          const fresh = updated.data.find((c: any) => c._id === call._id)
          if (fresh) setCall(fresh)
        }
      }
    } catch (error) {
      console.error(error)
    } finally {
      setAnalyzing(false)
    }
  }

  const getSentimentColor = (s?: string | null) => {
    switch(s?.toLowerCase()) {
      case 'positive': return 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20'
      case 'negative': return 'bg-destructive/10 text-destructive border-destructive/20'
      default: return 'bg-muted text-muted-foreground border-border'
    }
  }

  const isAnalyzed = !!call.analyzed_at

  return (
    <div className="flex flex-col space-y-6 h-full">
      {/* Header */}
      <div className="flex items-center gap-4 border-b pb-4">
        <Link href="/admin/calls" className="text-muted-foreground hover:text-foreground">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
            <Phone className="w-5 h-5 text-muted-foreground" />
            Call with {call.lead_name || 'Unknown Lead'}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {new Date(call.created_at).toLocaleString('en-IN')}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Badge variant="outline" className="capitalize text-sm px-3 py-1 bg-background">
            {call.call_status}
          </Badge>
          <Badge variant={call.direction === 'outbound' ? 'default' : 'secondary'} className="capitalize text-sm px-3 py-1">
            {call.direction}
          </Badge>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Left Column: Recording & Transcript */}
        <div className="lg:col-span-2 space-y-6">
          <Card>
            <CardHeader className="bg-muted/30 border-b py-4">
              <CardTitle className="text-sm flex items-center gap-2 text-muted-foreground">
                <FileText className="w-4 h-4" /> Recording & Transcript
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0 flex flex-col">
              {(call as any).recording_url && (
                <div className="p-4 border-b bg-muted/10">
                  <audio controls src={(call as any).recording_url} className="w-full h-10" />
                </div>
              )}
              
              <div className="p-6 bg-muted/5 min-h-[400px] max-h-[600px] overflow-y-auto">
                {transcriptSegments.length > 0 ? (
                  <div className="space-y-4">
                    {transcriptSegments.map((seg, idx) => {
                      const isCustomer = /customer|cust|lead|buyer|client|user/i.test(seg.speaker)
                      return (
                        <div key={idx} className={`flex flex-col max-w-[85%] ${!isCustomer ? 'self-end items-end ml-auto' : 'self-start items-start'}`}>
                          <div className="text-[11px] text-muted-foreground mb-1 px-1 font-medium uppercase tracking-wider">
                            {!isCustomer ? 'AI Agent' : (call.lead_name || 'Customer')}
                          </div>
                          <div className={`p-3.5 rounded-2xl text-sm leading-relaxed shadow-sm ${!isCustomer ? 'bg-primary text-primary-foreground rounded-tr-sm' : 'bg-card border text-card-foreground rounded-tl-sm'}`}>
                            {seg.text}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="h-full flex items-center justify-center text-muted-foreground italic text-sm">
                    No transcript available for this call.
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Insights & Details */}
        <div className="space-y-6">
          <Card className={isAnalyzed ? "border-primary/20 bg-primary/5" : ""}>
            <CardHeader className="bg-muted/30 border-b py-4 flex flex-row items-center justify-between">
              <CardTitle className="text-sm flex items-center gap-2 text-muted-foreground">
                <BrainCircuit className="w-4 h-4" /> AI Analysis
              </CardTitle>
              {!isAnalyzed && (
                <Button size="sm" onClick={handleAnalyze} disabled={analyzing} className="h-7 text-xs">
                  {analyzing ? 'Analyzing...' : 'Analyze Now'}
                </Button>
              )}
            </CardHeader>
            <CardContent className="p-6">
              {isAnalyzed ? (
                <div className="space-y-6">
                  {/* Sentiment */}
                  <div>
                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Sentiment</h4>
                    <Badge variant="outline" className={`capitalize ${getSentimentColor(call.sentiment_label)}`}>
                      {call.sentiment_label || 'Neutral'} {call.sentiment_score ? `(${call.sentiment_score}/10)` : ''}
                    </Badge>
                  </div>

                  {/* Summary */}
                  <div>
                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Summary</h4>
                    <p className="text-sm text-foreground leading-relaxed">
                      {call.call_summary || 'No summary generated.'}
                    </p>
                  </div>

                  {/* Objections */}
                  {call.objections_logged && call.objections_logged.length > 0 && (
                    <div>
                      <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Objections</h4>
                      <div className="space-y-2">
                        {call.objections_logged.map((obj, idx) => (
                          <div key={idx} className="p-3 border rounded-md bg-background text-sm">
                            <div className="flex items-center gap-2 mb-1">
                              {obj.resolved ? <CheckCircle2 className="w-3 h-3 text-emerald-500" /> : <AlertTriangle className="w-3 h-3 text-destructive" />}
                              <span className="font-semibold capitalize text-xs">{obj.category.replace('_', ' ')}</span>
                            </div>
                            <p className="text-muted-foreground">{obj.detail}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Next Steps */}
                  {call.next_steps && (
                    <div>
                      <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Next Steps</h4>
                      <p className="text-sm text-foreground leading-relaxed bg-background p-3 border rounded-md">
                        {call.next_steps}
                      </p>
                    </div>
                  )}
                </div>
              ) : analyzing ? (
                <div className="space-y-6">
                  <div>
                    <Skeleton className="h-3 w-20 mb-3" />
                    <Skeleton className="h-6 w-24" />
                  </div>
                  <div>
                    <Skeleton className="h-3 w-20 mb-3" />
                    <Skeleton className="h-16 w-full" />
                  </div>
                  <div>
                    <Skeleton className="h-3 w-24 mb-3" />
                    <Skeleton className="h-20 w-full" />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-10 text-center border border-dashed rounded-lg bg-background">
                  <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-3">
                    <BrainCircuit className="w-6 h-6 text-muted-foreground" />
                  </div>
                  <h3 className="text-sm font-medium">No Analysis Yet</h3>
                  <p className="text-sm text-muted-foreground mt-1 max-w-[200px]">
                    Click "Analyze Now" to generate insights, sentiment, and objections for this call.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* What Agent Did */}
          <ToolActivityPanel events={(call as any).tool_events || []} />

          <Card>
            <CardHeader className="bg-muted/30 border-b py-4">
              <CardTitle className="text-sm text-muted-foreground">Call Details</CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <div className="space-y-4 text-sm">
                <div className="flex justify-between border-b pb-2">
                  <span className="text-muted-foreground">Duration</span>
                  <span className="font-medium flex items-center gap-1">
                    <Clock className="w-3 h-3 text-muted-foreground" /> {call.duration || 0}s
                  </span>
                </div>
                <div className="flex justify-between border-b pb-2">
                  <span className="text-muted-foreground">Phone</span>
                  <span className="font-medium">{call.lead_phone}</span>
                </div>
                <div className="flex justify-between border-b pb-2">
                  <span className="text-muted-foreground">Disposition</span>
                  <span className="font-medium capitalize">{call.disposition || '—'}</span>
                </div>
                <div className="flex justify-between pb-2">
                  <span className="text-muted-foreground">Vapi Call ID</span>
                  <span className="font-mono text-[10px] text-muted-foreground truncate max-w-[150px]" title={call.vapi_call_id}>{call.vapi_call_id || '—'}</span>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

      </div>
    </div>
  )
}
