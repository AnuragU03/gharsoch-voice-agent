/**
 * lib/services/leadEnrichmentService.ts — turn a call transcript into a structured
 * buyer profile and fill ONLY the lead fields that are still missing.
 *
 * Why this exists: the broker's warm leads are added with just a name + phone (no
 * digitized history). The whole point of the warm call is to learn what the person
 * wants — so after the call we read the transcript, extract budget / property type /
 * area / timeline / intent, and write back ONLY what the lead doesn't already have
 * (never overwriting data the broker entered by hand). Runs in the post-call
 * reconciler; must never throw (enrichment failing must not break reconciliation).
 */

import { openaiChatCompletion } from '@/lib/openaiClient'

export interface ExtractedLeadProfile {
  budget_range?: string
  property_type?: string
  location_pref?: string
  timeline?: string
  requirements?: string
  interest_level?: 'hot' | 'warm' | 'cold'
}

const EMPTY: ExtractedLeadProfile = {}

/**
 * Extract a buyer profile from a (often Hindi/Hinglish) call transcript. Returns
 * ONLY fields the conversation clearly supports — omits anything not discussed, so
 * the caller can merge without inventing data. Never throws; returns {} on failure.
 */
export async function extractLeadProfileFromTranscript(transcript: string): Promise<ExtractedLeadProfile> {
  const text = String(transcript || '').trim()
  if (text.length < 40) return EMPTY // nothing meaningful was said

  try {
    const res = await openaiChatCompletion({
      model: 'gpt-4o-mini',
      temperature: 0,
      response_format: { type: 'json_object' },
      timeoutMs: 30_000,
      messages: [
        {
          role: 'system',
          content:
            'You extract a real-estate buyer profile from a call transcript (often Hindi/Hinglish/Marathi) ' +
            'between an AI broker agent and a customer. Return STRICT JSON with ONLY the fields the ' +
            'conversation clearly supports; OMIT any field not actually discussed — never guess. Fields:\n' +
            '- budget_range (string, e.g. "1-1.5 cr" or "50-70 lakhs")\n' +
            '- property_type (string, e.g. "2BHK", "3BHK", "villa", "plot")\n' +
            '- location_pref (string, the area/locality the customer wants)\n' +
            '- timeline (string, e.g. "immediate", "1-3 months", "just exploring")\n' +
            '- requirements (short free text of specific needs/preferences mentioned)\n' +
            '- interest_level (one of "hot","warm","cold" based on buying intent shown)\n' +
            'If the customer said nothing about a field, leave it out. Return {} if nothing was discussed.',
        },
        { role: 'user', content: text.slice(0, 12000) },
      ],
    })

    const parsed = JSON.parse(res.content || '{}')
    const str = (v: any) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
    const out: ExtractedLeadProfile = {}
    if (str(parsed.budget_range)) out.budget_range = str(parsed.budget_range)
    if (str(parsed.property_type)) out.property_type = str(parsed.property_type)
    if (str(parsed.location_pref)) out.location_pref = str(parsed.location_pref)
    if (str(parsed.timeline)) out.timeline = str(parsed.timeline)
    if (str(parsed.requirements)) out.requirements = str(parsed.requirements)
    const il = str(parsed.interest_level)?.toLowerCase()
    if (il === 'hot' || il === 'warm' || il === 'cold') out.interest_level = il
    return out
  } catch (err) {
    console.error('[leadEnrichment] extraction failed:', (err as Error).message)
    return EMPTY
  }
}

/**
 * Build a $set patch that fills ONLY the fields the lead is currently missing.
 * Broker-entered data always wins — we never overwrite a non-empty field.
 */
export function mergeMissingProfile(lead: any, extracted: ExtractedLeadProfile): Record<string, any> {
  const patch: Record<string, any> = {}
  const empty = (v: any) => v == null || String(v).trim() === ''

  if (extracted.budget_range && empty(lead?.budget_range)) patch.budget_range = extracted.budget_range
  if (extracted.property_type && empty(lead?.property_type)) patch.property_type = extracted.property_type
  if (extracted.location_pref && empty(lead?.location_pref)) patch.location_pref = extracted.location_pref
  if (extracted.timeline && empty(lead?.timeline)) patch.timeline = extracted.timeline
  if (extracted.requirements && empty(lead?.key_requirements) && empty(lead?.requirements)) {
    patch.key_requirements = extracted.requirements
  }
  // interest_level only when the lead has none — don't clobber a converter-derived value.
  if (extracted.interest_level && empty(lead?.interest_level)) patch.interest_level = extracted.interest_level

  return patch
}
