'use client'

import { useState } from 'react'
import { AgentTransitionTimeline, type AgentTransitionItem } from '@/components/AgentTransitionTimeline'
import { StatStrip } from '@/components/StatStrip'
import { CallRow } from '@/components/CallRow'
import { StatStrip } from '@/components/StatStrip'
import { CallRow } from '@/components/CallRow'
import { useRouter } from 'next/navigation'
import type { SerializedCall, CallStripData } from '@/lib/services/callService'

type FilterType = 'all' | 'outbound' | 'inbound' | 'missed' | 'voicemail'

function matchesFilter(call: SerializedCall, filter: FilterType) {
  if (filter === 'all') return true
  if (filter === 'outbound') return call.direction === 'outbound'
  if (filter === 'inbound') return call.direction === 'inbound'
  if (filter === 'missed') return String(call.disposition || '').toLowerCase() === 'missed' || String(call.call_status || '').toLowerCase() === 'missed'
  if (filter === 'voicemail') return String(call.disposition || '').toLowerCase() === 'voicemail'
  return true
}

// Drawer removed. Using full page at /admin/calls/[id]

export function CallLogsSection({ calls, strip }: { calls: SerializedCall[]; strip: CallStripData }) {
  const [filter, setFilter] = useState<FilterType>('all')
  const router = useRouter()

  const filtered = calls.filter(c => matchesFilter(c, filter))

  const handleRowClick = async (id: string) => {
    router.push(`/admin/calls/${id}`)
  }

  const stripCells = [
    { label: 'Calls today', value: String(strip.callsToday) },
    { label: 'Connected', value: String(strip.connected) },
    { label: 'Avg duration', value: strip.avgDuration },
    { label: 'Booked', value: String(strip.booked) },
    { label: 'DNC marked', value: String(strip.dncMarked) },
    { label: 'Vapi minutes', value: String(strip.vapiMinutes) },
  ]

  const filters: { key: FilterType; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'outbound', label: 'Outbound' },
    { key: 'inbound', label: 'Inbound' },
    { key: 'missed', label: 'Missed' },
    { key: 'voicemail', label: 'Voicemail' },
  ]

  return (
    <>
      <section className="page active">
        <div className="crumb">Work · Call Logs</div>
        <div className="head">
          <div>
            <h1 className="title">Call Logs</h1>
            <p className="sub">Full history of inbound, outbound, and missed calls handled by the fleet.</p>
          </div>
        </div>

        <StatStrip cells={stripCells} />

        <div className="panel">
          <div className="panel-head">
            <div style={{ display: 'flex', gap: 8 }}>
              {filters.map(f => (
                <button key={f.key} type="button" className={`btn sm${filter === f.key ? ' primary' : ''}`} onClick={() => setFilter(f.key)}>
                  {f.label}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{filtered.length} calls</div>
          </div>
          <div className="panel-body p-0">
            {filtered.length > 0 ? (
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: 44 }}></th>
                    <th>Lead</th>
                    <th>Agent / Campaign</th>
                    <th style={{ textAlign: 'right' }}>Duration</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Time</th>
                  </tr>
                </thead>
                <tbody>{filtered.map(c => <CallRow key={c._id} call={c} onClick={() => handleRowClick(c._id)} />)}</tbody>
              </table>
            ) : (
              <div style={{ padding: '32px 18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>
                No calls found for this filter.
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  )
}

export default CallLogsSection
