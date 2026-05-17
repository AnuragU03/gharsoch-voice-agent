'use client'

import type { ComponentType } from 'react'
import { useState, useRef, useEffect } from 'react'
import type { AgentDashboardRun } from '@/lib/services/agentDashboardService'
import {
  Activity,
  Bot,
  BrainCircuit,
  Database,
  Radio,
  Workflow,
} from 'lucide-react'

import { getAgentVisual } from '@/lib/ui/agentVisuals'
import { cn } from '@/lib/utils'

export type SystemMapAgent = {
  id: string
  name: string
  triggerLabel: string
}

type SystemEdge = {
  from: string
  to: string
  label?: string
}

const SYSTEM_EDGES: SystemEdge[] = [
  // Trigger fan-out (static nodes -> agents)
  { from: 'trigger', to: 'matchmaker', label: 'cron tick' },
  { from: 'trigger', to: 'campaign_conductor', label: 'campaign sweep' },
  { from: 'trigger', to: 'dead_lead_reengager', label: 're-engage tick' },
  { from: 'trigger', to: 'builder_reputation_refiner', label: 'builder tick' },
  { from: 'trigger', to: 'follow_up_agent', label: 'followup tick' },

  // Agent -> Voice Orchestrator (all calling agents flow here)
  { from: 'matchmaker', to: 'voice_orchestrator', label: 'matched lead' },
  { from: 'campaign_conductor', to: 'voice_orchestrator', label: 'campaign lead' },
  { from: 'dead_lead_reengager', to: 'voice_orchestrator', label: 'reengage lead' },
  { from: 'follow_up_agent', to: 'voice_orchestrator', label: 'callback lead' },

  // Voice Orchestrator -> downstream agents (via tool calls)
  { from: 'voice_orchestrator', to: 'appointment_guardian', label: 'book_appointment' },
  { from: 'voice_orchestrator', to: 'follow_up_agent', label: 'schedule_callback' },
  { from: 'voice_orchestrator', to: 'price_drop_negotiator', label: 'price discussion' },
  { from: 'voice_orchestrator', to: 'client_lead_converter', label: 'convert lead' },

  // Data layer
  { from: 'voice_orchestrator', to: 'orchestrator', label: 'lead update' },
  { from: 'appointment_guardian', to: 'orchestrator', label: 'appointment update' },
]

function isAgentActive(agentId: string, agents: SystemMapAgent[], runMap?: Map<string, AgentDashboardRun>): boolean {
  if (!runMap) return false
  
  // Static nodes (trigger, orchestrator) are always considered active if any agent ran recently
  if (agentId === 'trigger' || agentId === 'orchestrator') {
    return Array.from(runMap.values()).some((r) => {
      if (!r.started_at) return false
      return Date.now() - new Date(r.started_at).getTime() < 60 * 60 * 1000
    })
  }

  const run = runMap.get(agentId)
  if (!run?.started_at) return false
  return Date.now() - new Date(run.started_at).getTime() < 60 * 60 * 1000
}

function isEdgeActive(edge: SystemEdge, agents: SystemMapAgent[], runMap?: Map<string, AgentDashboardRun>): boolean {
  return isAgentActive(edge.from, agents, runMap) && isAgentActive(edge.to, agents, runMap)
}

function FlowNode({
  title,
  description,
  icon: Icon,
  tone = 'border-hairline bg-surface-2/80 text-ink',
  onClick,
  active = false,
  nodeRef,
}: {
  title: string
  description: string
  icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>
  tone?: string
  onClick?: () => void
  active?: boolean
  nodeRef?: (el: HTMLElement | null) => void
}) {
  const interactive = Boolean(onClick)

  return (
    <button
      type="button"
      ref={nodeRef}
      onClick={onClick}
      className={cn(
        'group relative flex min-h-[108px] w-full flex-col justify-between rounded-2xl border px-4 py-4 text-left transition-all duration-150',
        interactive ? 'cursor-pointer hover:-translate-y-0.5 hover:shadow-sm' : 'cursor-default',
        tone,
        active ? 'border-accent shadow-sm ring-1 ring-accent/25' : 'hover:border-accent/45',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="text-[11px] uppercase tracking-[0.18em] text-ink-3">Node</div>
          <div className="text-sm font-semibold text-ink">{title}</div>
        </div>
        <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-black/5 bg-white/70 text-ink shadow-sm">
          <Icon size={18} strokeWidth={1.8} />
        </span>
      </div>
      <p className="mt-3 text-sm leading-5 text-ink-2">{description}</p>
    </button>
  )
}

function Connector({
  vertical = false,
  live = false,
}: {
  vertical?: boolean
  live?: boolean
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'shrink-0 rounded-full bg-ink/10',
        vertical ? 'mx-auto h-6 w-px' : 'h-px w-6',
        live ? 'bg-accent/45' : 'bg-ink/12',
      )}
    />
  )
}

export function SystemMap({
  agents,
  onNodeClick,
  runMap,
}: {
  agents: SystemMapAgent[]
  onNodeClick: (agentId: string) => void
  runMap?: Map<string, AgentDashboardRun>
}) {
  const [activeNode, setActiveNode] = useState<string | null>(null)
  const nodeRefs = useRef<Map<string, HTMLElement>>(new Map())
  const containerRef = useRef<HTMLDivElement>(null)
  const [nodePositions, setNodePositions] = useState<Map<string, { x: number; y: number; width: number; height: number }>>(new Map())

  useEffect(() => {
    function measure() {
      if (!containerRef.current) return
      const containerRect = containerRef.current.getBoundingClientRect()
      const positions = new Map()

      nodeRefs.current.forEach((el, id) => {
        const rect = el.getBoundingClientRect()
        positions.set(id, {
          x: rect.left - containerRect.left,
          y: rect.top - containerRect.top,
          width: rect.width,
          height: rect.height,
        })
      })

      setNodePositions(positions)
    }

    measure()
    const ro = new ResizeObserver(measure)
    if (containerRef.current) ro.observe(containerRef.current)
    nodeRefs.current.forEach((el) => ro.observe(el))

    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [agents])

  function registerNodeRef(id: string) {
    return (el: HTMLElement | null) => {
      if (el) nodeRefs.current.set(id, el)
      else nodeRefs.current.delete(id)
    }
  }

  return (
    <div className="panel" ref={containerRef} style={{ position: 'relative' }}>
      <div className="panel-head">
        <div>
          <div className="panel-title">System map</div>
          <div className="panel-sub">Live data flow · click any agent node to view latest execution.</div>
        </div>
      </div>

      <svg
        className="system-map-edges"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          zIndex: 0,
        }}
        width="100%"
        height="100%"
      >
        {SYSTEM_EDGES.map((edge, i) => {
          const fromPos = nodePositions.get(edge.from)
          const toPos = nodePositions.get(edge.to)
          if (!fromPos || !toPos) return null

          const x1 = fromPos.x + fromPos.width
          const y1 = fromPos.y + fromPos.height / 2
          const x2 = toPos.x
          const y2 = toPos.y + toPos.height / 2

          const active = isEdgeActive(edge, agents, runMap)

          return (
            <line
              key={i}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              className={`system-edge ${active ? 'edge-active' : 'edge-idle'}`}
            >
              {edge.label && <title>{edge.label}</title>}
            </line>
          )
        })}
      </svg>

      <div className="space-y-8 p-5 md:p-6" style={{ position: 'relative', zIndex: 1 }}>
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_32px_minmax(0,1.1fr)] lg:items-center">
          <div className="grid gap-3 md:grid-cols-2">
            <FlowNode
              nodeRef={registerNodeRef('trigger')}
              title="Trigger"
              description="Cron jobs, event hooks, and Vapi tool calls enter the runtime here."
              icon={Activity}
              tone="border-hairline bg-surface text-ink shadow-[0_8px_24px_rgba(15,23,42,0.04)]"
            />
            <FlowNode
              title="Orchestrator"
              description="Semantic Kernel routes work, applies memory, and selects the right agent."
              icon={BrainCircuit}
              tone="border-accent/25 bg-accent/5 text-ink shadow-[0_10px_30px_rgba(189,102,44,0.10)]"
            />
          </div>

          <div className="hidden justify-center lg:flex">
            <Connector live />
          </div>

          <div className="rounded-3xl border border-hairline bg-surface-2/50 p-3 shadow-[0_8px_24px_rgba(15,23,42,0.04)]">
            <div className="mb-3 flex items-center justify-between px-1">
              <div>
                <div className="text-xs font-semibold uppercase tracking-[0.18em] text-ink-3">Agent fleet</div>
                <div className="text-sm text-ink-2">Clickable worker nodes with live execution drill-down.</div>
              </div>
              <span className="rounded-full border border-hairline bg-surface px-2.5 py-1 text-xs font-medium text-ink-3">
                {agents.length} agents
              </span>
            </div>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {agents.map((agent) => {
                const Visual = getAgentVisual(agent.id)
                return (
                  <FlowNode
                    key={agent.id}
                    nodeRef={registerNodeRef(agent.id)}
                    title={agent.name}
                    description={agent.triggerLabel}
                    icon={Visual.icon}
                    tone={Visual.tone}
                    active={activeNode === agent.id}
                    onClick={() => {
                      setActiveNode(agent.id)
                      onNodeClick(agent.id)
                    }}
                  />
                )
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-col items-stretch gap-3 lg:flex-row lg:items-center">
          <FlowNode
            nodeRef={registerNodeRef('orchestrator')}
            title="Orchestrator"
            description="Coordinates agent handoffs and persists execution traces."
            icon={Workflow}
            tone="border-hairline bg-surface text-ink shadow-[0_8px_24px_rgba(15,23,42,0.04)]"
          />
          <Connector live={false} />
          <FlowNode
            title="Lead update"
            description="State, transcripts, and history get written back into the operating record."
            icon={Database}
            tone="border-hairline bg-surface text-ink shadow-[0_8px_24px_rgba(15,23,42,0.04)]"
          />
          <Connector vertical live />
          <FlowNode
            nodeRef={registerNodeRef('broadcast')}
            title="Broadcast"
            description="Pushes real-time alerts to dashboard users via WebSocket."
            icon={Radio}
            tone="border-accent/20 bg-accent/5 text-ink shadow-[0_10px_30px_rgba(189,102,44,0.08)]"
          />
        </div>
      </div>
    </div>
  )
}
