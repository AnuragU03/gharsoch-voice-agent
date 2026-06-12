/**
 * lib/orchestrator/index.ts — the GharSoch business-agent orchestrator.
 *
 * One governed entry point for the Family-B workflow fleet. Instead of crons,
 * server actions, and service hooks each reaching into agent runners directly
 * (which is how the Matchmaker ended up triggered from six places), callers emit
 * a business event or request a manual run, and the orchestrator decides which
 * agents react.
 *
 * It does NOT re-implement lead-lock arbitration — each agent still acquires its
 * lead lock via leadLockService (priority comes from the fleet registry, which is
 * kept in sync with CRON_PRIORITY). The orchestrator owns event→agent routing,
 * a single manual-run path, and consistent dispatch logging.
 */

import {
  FLEET,
  getFleetAgent,
  listFleetAgents,
  type FleetAgentDef,
  type FleetRunInput,
} from './fleet'
import { decideLeadOwner, matchmakerMayProspect, hasVisitHistory } from './rules'

export { FLEET, getFleetAgent, listFleetAgents }
export { decideLeadOwner, matchmakerMayProspect, hasVisitHistory }
export type { FleetAgentDef, FleetRunInput }

/** Discriminated business events the orchestrator routes. */
export type FleetEvent =
  | { type: 'client.created'; clientId: string }
  | { type: 'lead.created'; leadId: string; hasVisitHistory?: boolean }
  | { type: 'lead.qualified'; leadId: string; score?: number }
  | { type: 'property.created'; propertyId?: string }
  | { type: 'property.price_dropped'; propertyId: string; payload?: Record<string, any> }
  | { type: 'campaign.launched'; campaignId: string }

export interface DispatchResult {
  event: string
  dispatched: string[]
  skipped: { id: string; reason: string }[]
}

/**
 * Manual / direct invocation of a single fleet agent. The one entry point that
 * `/api/agent/*` routes and the "Force run" buttons should use.
 */
export async function runFleetAgent(agentId: string, input: FleetRunInput = {}): Promise<any> {
  const agent = getFleetAgent(agentId)
  if (!agent) {
    throw new Error(`[orchestrator] unknown agent '${agentId}'`)
  }
  if (!agent.run) {
    throw new Error(
      `[orchestrator] agent '${agentId}' has no direct runner yet (logic still inline in its cron route)`
    )
  }
  console.log(`[orchestrator] run ${agent.id}`, input)
  return agent.run(input)
}

/** Fire one agent in the background, swallowing errors (event reactions must not block callers). */
function fireBackground(agent: FleetAgentDef, input: FleetRunInput) {
  queueMicrotask(() => {
    Promise.resolve()
      .then(() => agent.run!(input))
      .catch((err) => console.error(`[orchestrator] ${agent.id} failed:`, err?.message || err))
  })
}

/**
 * Route a business event to the agents that subscribe to it. Returns immediately
 * with what was dispatched; agents run in the background (each still does its own
 * lead-lock + cooldown checks, so concurrent dispatch is safe).
 */
export function dispatchEvent(event: FleetEvent): DispatchResult {
  const dispatched: string[] = []
  const skipped: { id: string; reason: string }[] = []

  const fire = (id: string, input: FleetRunInput) => {
    const agent = FLEET[id]
    if (!agent) return skipped.push({ id, reason: 'not_in_fleet' })
    if (!agent.run) return skipped.push({ id, reason: 'no_runner_yet' })
    fireBackground(agent, input)
    dispatched.push(id)
  }

  switch (event.type) {
    case 'client.created':
      // Converter qualifies → on success it creates a lead, which emits lead.created.
      fire('client_lead_converter', { clientId: event.clientId })
      break

    case 'lead.created':
      // Ownership rules (./rules.ts): visit-history leads → re-engager (ONE call
      // that carries matchmaker-style property context); fresh leads → matchmaker.
      // Same rules the matchmaker cron uses, so routing can never disagree with it.
      if (event.hasVisitHistory) {
        fire('dead_lead_reengager', { leadId: event.leadId })
      } else {
        fire('matchmaker', { leadId: event.leadId })
      }
      break

    case 'lead.qualified':
      fire('matchmaker', { leadId: event.leadId })
      break

    case 'property.created':
      fire('matchmaker', {})
      break

    case 'property.price_dropped':
      fire('price_drop', { propertyId: event.propertyId, payload: event.payload })
      break

    case 'campaign.launched':
      fire('campaign_conductor', { campaignId: event.campaignId })
      break
  }

  console.log(`[orchestrator] dispatch ${event.type} →`, dispatched, skipped.length ? `(skipped: ${skipped.map((s) => s.id).join(',')})` : '')
  return { event: event.type, dispatched, skipped }
}
