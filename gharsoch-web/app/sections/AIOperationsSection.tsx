'use client'

import { useEffect, useState } from 'react'

import { AgentCard } from '@/components/AgentCard'
import { RunDetailDrawer } from '@/components/RunDetailDrawer'
import { StatStrip } from '@/components/StatStrip'
import { SystemMap } from '@/components/SystemMap'
import { LiveActivityFeed } from '@/components/LiveActivityFeed'
import { CostsTab } from '@/components/CostsTab'
import { getAgentVisual } from '@/lib/ui/agentVisuals'
import type {
  AgentDashboardRun,
  AgentDashboardSummary,
  HealthStripData,
} from '@/lib/services/agentDashboardService'
import { useUserRole } from '@/lib/auth/useUserRole'
import type { LucideIcon } from 'lucide-react'

type AgentConfig = {
  id: string
  name: string
  purpose: string
  triggerLabel: string
  icon: LucideIcon
  iconVariant?: 'default' | 'green' | 'amber' | 'violet' | 'warm'
  callsLabel: string
}

// Collapsed, status-based fleet: Cold-call (Matchmaker), Warm/Follow-up (merged),
// and Reminder (Guardian). The old separate Follow-Up + Re-engager + Price Drop
// cards were consolidated — warm re-engagement and promised callbacks are one agent.
const AGENTS: AgentConfig[] = [
  {
    id: 'matchmaker',
    name: 'Cold-call Agent (Matchmaker)',
    purpose: 'Prospects fresh leads with no prior relationship — pairs demand with inventory and escalates the hottest pairings into cold outbound calls.',
    triggerLabel: 'Event / cron',
    icon: getAgentVisual('matchmaker').icon,
    iconVariant: 'default',
    callsLabel: 'Matches',
  },
  {
    id: 'warm_followup',
    name: 'Warm & Follow-up Agent',
    purpose: 'Reconnects warm relationships and promised callbacks — generic re-engagement for warm leads, or a personalized callback based on history when the customer asked us to call back.',
    triggerLabel: 'Cron · hourly + 11:00 IST',
    icon: getAgentVisual('dead_lead_reengager').icon,
    iconVariant: 'amber',
    callsLabel: 'Calls',
  },
  {
    id: 'appointment_guardian',
    name: 'Reminder Agent (Guardian)',
    purpose: 'Scans the next 24 hours of booked appointments and issues reminder calls before brokers lose the slot.',
    triggerLabel: 'Cron · 09:00 IST',
    icon: getAgentVisual('appointment_guardian').icon,
    iconVariant: 'amber',
    callsLabel: 'Reminders',
  },
  {
    id: 'campaign_conductor',
    name: 'Campaign Conductor',
    purpose: 'Runs broker-launched outbound campaigns in TRAI-windowed batches — defers and re-queues numbers outside calling hours.',
    triggerLabel: 'Campaign / cron sweep',
    icon: getAgentVisual('campaign_conductor').icon,
    iconVariant: 'warm',
    callsLabel: 'Calls',
  },
  {
    id: 'price_drop_negotiator',
    name: 'Price Drop Negotiator',
    purpose: 'When a property price drops, resurfaces buyers whose objection was budget and re-pitches them at the new price.',
    triggerLabel: 'Event · price drop',
    icon: getAgentVisual('price_drop_negotiator').icon,
    iconVariant: 'default',
    callsLabel: 'Calls',
  },
]

// Backend agent ids that the merged "Warm & Follow-up" card aggregates.
const WARM_FOLLOWUP_MEMBER_IDS = ['dead_lead_reengager', 'follow_up_agent']

const VOICE_ORCHESTRATOR: AgentConfig = {
  id: 'voice_orchestrator',
  name: 'Voice Orchestrator',
  purpose: 'Routes voice tool-calls mid-call and keeps per-lead shared memory coherent across sessions.',
  triggerLabel: 'Live · Voice webhook',
  icon: getAgentVisual('voice_orchestrator').icon,
  iconVariant: 'default',
  callsLabel: 'Tool calls',
}

function buildCounters(summary?: AgentDashboardSummary, run?: AgentDashboardRun | null, callsLabel?: string) {
  const output = run?.output_data || {}
  const lastOutputValue =
    typeof output.matches_found === 'number'
      ? output.matches_found
      : typeof output.triggered_calls === 'number'
        ? output.triggered_calls
        : Array.isArray((output as any).lead_details)
          ? (output as any).lead_details.length
          : typeof output.total_scanned === 'number'
            ? output.total_scanned
            : 0

  return [
    { label: 'Runs 24h', value: String(summary?.runs_24h ?? 0) },
    { label: 'Success', value: `${summary?.success_rate ?? 0}%` },
    { label: 'KB hits', value: String(summary?.kb_hits_24h ?? 0) },
    { label: callsLabel || 'Output', value: String(lastOutputValue) },
  ]
}

/** The merged "Warm & Follow-up" card aggregates two backend agents (re-engager + follow-up). */
function mergeSummaries(a?: AgentDashboardSummary, b?: AgentDashboardSummary): AgentDashboardSummary | undefined {
  if (!a && !b) return undefined
  const n = (x: any, k: string) => Number(x?.[k] ?? 0)
  const runsA = n(a, 'runs_24h'), runsB = n(b, 'runs_24h')
  const totalRuns = runsA + runsB
  const successRate = totalRuns > 0
    ? Math.round((n(a, 'success_rate') * runsA + n(b, 'success_rate') * runsB) / totalRuns)
    : Math.max(n(a, 'success_rate'), n(b, 'success_rate'))
  const ta = a?.last_run_at ? Date.parse(a.last_run_at) : 0
  const tb = b?.last_run_at ? Date.parse(b.last_run_at) : 0
  const latest = (ta >= tb ? a : b) || a || b
  return {
    ...(latest as AgentDashboardSummary),
    agent_id: 'warm_followup',
    runs_24h: totalRuns,
    success_rate: successRate,
    kb_hits_24h: n(a, 'kb_hits_24h') + n(b, 'kb_hits_24h'),
  } as AgentDashboardSummary
}

function tabPanel(title: string) {
  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <div className="panel-title">{title}</div>
          <div className="panel-sub">Coming in Phase 4E.</div>
        </div>
      </div>
      <div className="panel-body">This surface is reserved for the next Phase 4 iteration.</div>
    </div>
  )
}

export function AIOperationsSection({
  summaries,
  health,
  recentRuns,
  showVoiceOrchestrator = false,
  initialTab = 'agents',
}: {
  summaries: AgentDashboardSummary[]
  health: HealthStripData
  recentRuns: AgentDashboardRun[]
  showVoiceOrchestrator?: boolean
  initialTab?: 'agents' | 'activity' | 'system' | 'costs'
}) {
  const [activeTab, setActiveTab] = useState<'agents' | 'activity' | 'system' | 'costs'>(initialTab)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null)
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  const { can } = useUserRole()

  useEffect(() => {
    setActiveTab(initialTab)
  }, [initialTab])

  const summaryMap = new Map(summaries.map((summary) => [summary.agent_id, summary]))
  const runMap = new Map<string, AgentDashboardRun>()

  recentRuns.forEach((run) => {
    if (!runMap.has(run.agent_id)) {
      runMap.set(run.agent_id, run)
    }
  })

  const orderedAgents = showVoiceOrchestrator ? [...AGENTS, VOICE_ORCHESTRATOR] : AGENTS

  // Hide agents already represented elsewhere: the two members folded into the
  // "Warm & Follow-up" card, and the dormant price-drop agent.
  // Only the merged warm/follow-up member ids stay hidden (their stats fold into the
  // Warm & Follow-up card). Campaign + price-drop are now explicit cards above.
  const HIDDEN_DYNAMIC_IDS = new Set([...WARM_FOLLOWUP_MEMBER_IDS])
  const dynamicAgents = summaries
    .filter(s => !orderedAgents.some(a => a.id === s.agent_id) && !HIDDEN_DYNAMIC_IDS.has(s.agent_id))
    .map(s => ({
      id: s.agent_id,
      name: s.agent_id === 'client_lead_converter' ? 'Client → Lead Converter' : s.agent_id.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
      purpose: s.agent_id === 'client_lead_converter' ? 'Qualifies raw clients into leads based on intent and missing data, then routes to Matchmaker.' : 'Dynamically discovered agent',
      triggerLabel: 'Event',
      icon: getAgentVisual(s.agent_id).icon,
      iconVariant: 'default' as const,
      callsLabel: 'Runs',
    }))

  const allAgents = [...orderedAgents, ...dynamicAgents]

  const selectedRun = selectedRunId
    ? recentRuns.find((run) => run.run_id === selectedRunId) || null
    : null

  return (
    <>
      <section className="page active">
        <div className="crumb">Intelligence · AI Operations</div>
        <div className="head">
          <div>
            <h1 className="title">AI Operations</h1>
            <p className="sub">
              Full traceability for the active automation fleet: health, recent runs, reasoning, and system flow in one place.
            </p>
          </div>
          <div className="actions">
            <button className="btn ghost" type="button">Refresh</button>
            {can.forceRun && (
              <button className="btn" type="button">Force run</button>
            )}
          </div>
        </div>

        <StatStrip health={health} summaries={summaries} />

        <div className="tabs" role="tablist" aria-label="AI Operations tabs">
          <button className={`tab${activeTab === 'agents' ? ' active' : ''}`} type="button" onClick={() => setActiveTab('agents')}>Agents</button>
          <button className={`tab${activeTab === 'activity' ? ' active' : ''}`} type="button" onClick={() => setActiveTab('activity')}>Live activity</button>
          <button className={`tab${activeTab === 'system' ? ' active' : ''}`} type="button" onClick={() => setActiveTab('system')}>System map</button>
          <button className={`tab${activeTab === 'costs' ? ' active' : ''}`} type="button" onClick={() => setActiveTab('costs')}>Costs</button>
        </div>

        {activeTab === 'agents' ? (
          <>
            <div className="agents">
              {allAgents.map((agent) => {
                const summary = agent.id === 'warm_followup'
                  ? mergeSummaries(summaryMap.get('dead_lead_reengager'), summaryMap.get('follow_up_agent'))
                  : summaryMap.get(agent.id)
                const run = agent.id === 'warm_followup'
                  ? (runMap.get('dead_lead_reengager') || runMap.get('follow_up_agent') || null)
                  : (runMap.get(agent.id) || null)

                return (
                  <AgentCard
                    key={agent.id}
                    id={agent.id}
                    name={agent.name}
                    purpose={agent.purpose}
                    triggerLabel={agent.triggerLabel}
                    icon={agent.icon}
                    iconVariant={agent.iconVariant}
                    counters={buildCounters(summary, run, agent.callsLabel)}
                    summary={summary}
                    run={run}
                    liveLabel={agent.id === 'voice_orchestrator' ? 'Awaiting voice session' : undefined}
                    isExpanded={expandedAgentId === agent.id}
                    onToggle={() => setExpandedAgentId((prev) => prev === agent.id ? null : agent.id)}
                    onOpenRun={(runId) => {
                      setSelectedAgentId(agent.id)
                      setSelectedRunId(runId)
                      setDrawerOpen(true)
                    }}
                  />
                )
              })}
            </div>
          </>
        ) : null}

        {activeTab === 'activity' ? (
          <LiveActivityFeed initialRuns={recentRuns} showFilterChips={true} showPauseButton={true} />
        ) : null}
        {activeTab === 'system' ? (
          <div className="panel" style={{ padding: 24 }}>
            <div className="panel-title">System map</div>
            <div className="panel-sub">Visualize how agents connect and dispatch</div>
            <div style={{ marginTop: 16 }}>
              <SystemMap
                agents={allAgents.map((agent) => ({ id: agent.id, name: agent.name, triggerLabel: agent.triggerLabel }))}
                onNodeClick={(agentId) => {
                  const run = runMap.get(agentId)
                  setSelectedAgentId(agentId)
                  setSelectedRunId(run?.run_id ?? null)
                  setDrawerOpen(true)
                }}
              />
            </div>
          </div>
        ) : null}
        {activeTab === 'costs' ? <CostsTab /> : null}
      </section>

      <RunDetailDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        run={selectedRun}
        agentId={selectedAgentId}
        agentName={allAgents.find((a) => a.id === selectedAgentId)?.name ?? selectedAgentId}
      />
    </>
  )
}
