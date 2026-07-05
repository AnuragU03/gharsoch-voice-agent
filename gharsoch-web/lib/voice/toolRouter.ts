import clientPromise from '@/lib/mongodb'
import { ObjectId } from 'mongodb'
import { appointmentService } from '@/lib/services/appointmentService'
import { AppointmentConflictError } from '@/lib/services/appointmentPolicyService'
import { updateCalendarEvent, deleteCalendarEvent } from '@/lib/services/googleCalendarService'
import { whatsappService } from '@/lib/services/whatsappService'
import { availabilityService } from '@/lib/services/availabilityService'
import { paymentService } from '@/lib/services/paymentService'
import { actionItemService } from '@/lib/services/actionItemService'
import { applyLeadAliases } from '@/lib/services/leadFieldAliases'
import type { VoiceToolPayload } from '@/lib/voice/toolHelpers'
import { recordVoiceToolEvent, resolveVoiceCallContext } from '@/lib/voice/toolHelpers'
import { istDateParts, istWeekday } from '@/lib/istTime'

const DB_NAME = process.env.MONGODB_DB || 'test'

/**
 * Per-call cache for resolveVoiceCallContext. The call doc and lead don't change
 * mid-call so we cache after the first resolution to eliminate repeated Atlas queries.
 * Key: voiceCallId. TTL: not needed — each call object is short-lived.
 */
const voiceCallContextCache = new Map<string, Awaited<ReturnType<typeof resolveVoiceCallContext>>>()

/**
 * Cached wrapper around resolveVoiceCallContext. Saves 2 MongoDB reads (calls + leads)
 * on every tool invocation after the first one — typically saves 200-500ms per tool call.
 */
async function resolveVoiceCallContextCached(
  voiceCallId: string,
  metadata: Record<string, any>
): Promise<Awaited<ReturnType<typeof resolveVoiceCallContext>>> {
  const cached = voiceCallContextCache.get(voiceCallId)
  if (cached) return cached
  const result = await resolveVoiceCallContext(voiceCallId, metadata) // cache miss -> real DB call
  if (result.lead_id) {
    // Only cache if we resolved a valid context (lead found)
    voiceCallContextCache.set(voiceCallId, result)
  }
  return result
}

const VALID_LEAD_STATUSES = ['new', 'contacted', 'hot', 'warm', 'cold', 'not_interested', 'closed', 'lost', 'booked', 'completed', 'wrong_number', 'existing_customer']
const VALID_OUTCOMES = ['appointment_booked', 'callback_requested', 'not_interested_now', 'hard_no', 'dnc_requested', 'no_answer', 'customer_busy_reschedule', 'wrong_number', 'existing_customer']

async function getDb() {
  const client = await clientPromise
  return client.db(DB_NAME)
}

function leadQuery(id: string) {
  return ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id as any }
}

function isDateSane(d: Date): boolean {
  const now = Date.now()
  const minMs = now - 60 * 60 * 1000
  const maxMs = now + 90 * 24 * 60 * 60 * 1000
  return d.getTime() >= minMs && d.getTime() <= maxMs
}

function parseDateTime(args: Record<string, any>): Date | null {
  // NOTE: we deliberately do NOT trust args.scheduled_at first. The LLM frequently
  // gets the absolute datetime wrong — wrong weekday math (e.g. "Saturday" → a
  // Wednesday date) and emits a UTC 'Z' time for what the customer meant in IST
  // (10 AM → 10:00Z → 3:30 PM IST). The structured preferred_date + preferred_time
  // path below computes the correct next weekday AND applies the time in IST, so it
  // wins. scheduled_at is only used as a fallback when there's no preferred_date.
  const preferredDate = args.preferred_date || args.date
  const preferredTime = String(args.preferred_time || args.time || '11:00')
  let baseDate: Date | null = null

  if (preferredDate) {
    const lower = String(preferredDate).toLowerCase().trim()
    // English + Hindi/Hinglish relative day terms
    if (lower === 'today' || lower === 'aaj' || lower === 'आज') {
      baseDate = new Date()
    } else if (lower === 'tomorrow' || lower === 'kal' || lower === 'कल') {
      baseDate = new Date(Date.now() + 24 * 60 * 60 * 1000)
    } else if (
      lower === 'day-after-tomorrow' || lower === 'day after tomorrow' ||
      lower === 'parso' || lower === 'parson' || lower === 'परसों'
    ) {
      baseDate = new Date(Date.now() + 48 * 60 * 60 * 1000)
    } else {
      // Weekday names (next occurrence) — Monday..Sunday. Compute in IST (the server
      // runs UTC, so getDay()/getTime()-based day math is off by one near IST midnight).
      const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
      const wd = weekdays.findIndex((d) => lower.includes(d))
      const ist = istDateParts() // today's IST y/m/day
      if (wd >= 0) {
        let diff = wd - istWeekday()
        if (diff <= 0) diff += 7 // next occurrence
        baseDate = new Date(Date.UTC(ist.y, ist.m, ist.day + diff, 12, 0, 0)) // noon UTC on the IST target day
      } else if (lower.includes('weekend')) {
        let diff = 6 - istWeekday() // next Saturday
        if (diff <= 0) diff += 7
        baseDate = new Date(Date.UTC(ist.y, ist.m, ist.day + diff, 12, 0, 0))
      } else {
        const parsed = new Date(preferredDate)
        if (!Number.isNaN(parsed.getTime())) baseDate = parsed
      }
    }
  }

  // Relative time: "in 5 minutes", "5 minute baad", "5 मिनट", "2 hours", "2 ghante".
  const relHr = preferredTime.match(/(\d+)\s*(hrs?\b|hours?|ghante|घंटे)/i)
  const relMin = preferredTime.match(/(\d+)\s*(min\b|minutes?|मिनट)/i)
  if (relHr || relMin) {
    const m = (relHr || relMin)!
    const amount = parseInt(m[1], 10)
    const futureDate = new Date(Date.now() + amount * (relHr ? 60 : 1) * 60 * 1000)
    return isDateSane(futureDate) ? futureDate : null
  }

  // Fallback only: trust the LLM's absolute scheduled_at when no structured
  // preferred_date was given (see note at top of function).
  if (!baseDate && args.scheduled_at) {
    const d = new Date(args.scheduled_at)
    if (!Number.isNaN(d.getTime()) && d > new Date() && isDateSane(d)) return d
  }

  if (!baseDate && args.slot_chosen) {
    const parsed = new Date(args.slot_chosen)
    if (!Number.isNaN(parsed.getTime())) baseDate = parsed
  }

  if (!baseDate) {
    // A specific time but NO date → assume TODAY; the time-application block below rolls
    // it to tomorrow only if that time has already passed. This fixes a bare "11:30"
    // being scheduled for TOMORROW instead of today. Only when neither a usable date NOR
    // a time was given do we fall back to tomorrow ~11:30 IST (forgiving default so a
    // confirmed visit is still captured).
    const timeProvided = !!(args.preferred_time || args.time || args.callback_time)
    if (timeProvided) {
      baseDate = new Date()
    } else {
      baseDate = new Date(Date.now() + 24 * 60 * 60 * 1000)
      baseDate.setUTCHours(6, 0, 0, 0) // tomorrow 11:30 AM IST
      return isDateSane(baseDate) ? baseDate : null
    }
  }

  if (baseDate) {
    const timeMatch = preferredTime.match(/(\d{1,2}):?(\d{0,2})\s*(am|pm)?/i)
    if (timeMatch) {
      let hours = parseInt(timeMatch[1], 10)
      const minutes = parseInt(timeMatch[2], 10) || 0
      const ampm = (timeMatch[3] || '').toLowerCase()

      // Look for an explicit part-of-day hint across all time-related args so an
      // unqualified hour isn't blindly assumed PM. "8 बजे सुबह" must stay 8 AM, not 8 PM.
      const timeContext = `${preferredTime} ${args.preferred_time || ''} ${args.time || ''} ${args.callback_time || ''} ${args.notes || ''} ${args.slot_chosen || ''}`.toLowerCase()
      const morningHint = /(\bam\b|a\.m\.|subah|सुबह|savere|सवेरे|morning|forenoon)/.test(timeContext)
      const eveningHint = /(\bpm\b|p\.m\.|shaam|शाम|sham|evening|raat|रात|night|dopahar|दोपहर|afternoon|noon)/.test(timeContext)

      if (ampm === 'pm' && hours < 12) hours += 12
      else if (ampm === 'am' && hours === 12) hours = 0
      else if (!ampm) {
        // No am/pm token on the number itself — prefer an explicit part-of-day hint,
        // then fall back to "1-8 means afternoon/evening" for a typical site visit.
        if (morningHint) {
          if (hours === 12) hours = 0 // "12 subah" → 12 AM
        } else if (eveningHint) {
          if (hours < 12) hours += 12
        } else if (hours >= 1 && hours <= 8) {
          hours += 12
        }
      }

      baseDate.setUTCHours(hours - 5, minutes - 30, 0, 0)
      if (baseDate < new Date()) baseDate = new Date(baseDate.getTime() + 24 * 60 * 60 * 1000)
      return isDateSane(baseDate) ? baseDate : null
    }

    // No time parsed — default to 11 AM IST on the chosen day
    baseDate.setUTCHours(11 - 5, 0, 0, 0)
    if (baseDate < new Date()) baseDate = new Date(baseDate.getTime() + 24 * 60 * 60 * 1000)
    return isDateSane(baseDate) ? baseDate : null
  }

  return null
}

function normalizeLanguage(value: any): 'en' | 'hi' | 'hinglish' | 'marathi_hinglish' {
  const lang = String(value || '').toLowerCase()
  if (lang === 'hi' || lang === 'hindi') return 'hi'
  if (lang === 'en' || lang === 'english') return 'en'
  if (lang === 'mr' || lang === 'marathi' || lang === 'marathi_hinglish') return 'marathi_hinglish'
  return 'hinglish'
}

function scoreForOutcome(outcome: string) {
  if (outcome === 'appointment_booked' || outcome === 'existing_customer') return 'hot'
  if (outcome === 'callback_requested' || outcome === 'customer_busy_reschedule') return 'warm'
  if (outcome === 'dnc_requested' || outcome === 'hard_no' || outcome === 'wrong_number') return 'dead'
  return 'cold'
}

async function getBroker(db: any, brokerId: string | null) {
  if (!brokerId) return null
  let broker = ObjectId.isValid(brokerId)
    ? await db.collection('users').findOne({ _id: new ObjectId(brokerId) })
    : null
  if (!broker) broker = await db.collection('users').findOne({ brokerage_id: brokerId })
  return broker
}

async function getCustomerContext(payload: VoiceToolPayload) {
  const { broker_id, lead } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead || !broker_id) throw new Error('Could not resolve customer context.')

  const aliasedLead = applyLeadAliases(lead)
  const payments = await paymentService.getLeadPaymentSummary(String(lead._id), broker_id)
  const pendingActions = await actionItemService.countPendingForLead(String(lead._id), broker_id)
  const paymentInfo = payments ? `${payments.status} (committed total Rs ${payments.total_committed}L)` : '0 records'

  return `Customer: ${aliasedLead.name}, Language: ${aliasedLead.preferred_language || 'Not specified'}, Budget: ${aliasedLead.budget_range_structured || 'Not specified'}, Location: ${(aliasedLead.location_preference || []).join(', ') || 'Not specified'}, Last visit: ${aliasedLead.last_visit_property_title || 'None'}, Visit summary: ${aliasedLead.last_visit_summary || 'None'}, Lead status: ${aliasedLead.status || 'unknown'}, Last call: ${aliasedLead.last_call_summary || 'None'}, Payments: ${paymentInfo}, Pending actions: ${pendingActions}`
}

// One booking at a time per call: the LLM sometimes fires book_appointment twice in
// PARALLEL (28 Jun call: two bookings landed in the same millisecond), which slipped
// past the read-then-check de-dupe guard below and created 3 appointments in one call.
// Serializing per voiceCallId makes the second invocation see the first's
// appointment_id on the call doc and take the UPDATE path instead of inserting.
const bookingChains = new Map<string, Promise<any>>()

async function bookAppointment(payload: VoiceToolPayload) {
  const key = payload.voiceCallId || 'global'
  const prev = bookingChains.get(key) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(() => bookAppointmentInner(payload))
  bookingChains.set(key, next)
  try {
    return await next
  } finally {
    if (bookingChains.get(key) === next) bookingChains.delete(key)
  }
}

/** '9am' / '10:30pm' → fractional 24h hours (9, 22.5). Null if unparseable. */
function parseSlotHour(s: string): number | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(String(s || '').trim())
  if (!m) return null
  let h = parseInt(m[1], 10) % 12
  if (/pm/i.test(m[3])) h += 12
  return h + (m[2] ? parseInt(m[2], 10) / 60 : 0)
}

/**
 * Working-hours guard: bookings must fall inside the broker's availability_slots.
 * The conflict policy only checked appointment overlaps, so out-of-window times
 * sailed through: 9:00 AM against a 10am-6pm window (23 Jun), and 8:30 PM stored
 * when the customer asked for 3 PM because the LLM sent a UTC-suffixed timestamp
 * (28 Jun). Returns a slot_unavailable result for the LLM to re-confirm, or null.
 */
async function checkWithinWorkingHours(db: any, brokerId: string, scheduledAt: Date) {
  if (!brokerId) return null
  let broker: any = null
  try {
    broker = await db.collection('users').findOne(
      ObjectId.isValid(brokerId)
        ? { $or: [{ _id: new ObjectId(brokerId) }, { brokerage_id: brokerId }] }
        : { brokerage_id: brokerId }
    )
  } catch {
    return null
  }
  const slots: any[] = broker?.availability_slots || []
  if (!slots.length) return null // no configured hours — don't block

  const ist = new Date(scheduledAt.getTime() + 5.5 * 3600 * 1000)
  const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][ist.getUTCDay()]
  const hour = ist.getUTCHours() + ist.getUTCMinutes() / 60
  const daySlots = slots.filter((s) => String(s.day).toLowerCase() === day.toLowerCase())
  const within = daySlots.some((s) => {
    const start = parseSlotHour(s.start)
    const end = parseSlotHour(s.end)
    return start != null && end != null && hour >= start && hour < end
  })
  if (within) return null

  const humanTime = scheduledAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: true })
  const windows = (daySlots.length ? daySlots : slots).map((s) => `${s.day} ${s.start}-${s.end}`).join(', ')
  return {
    status: 'slot_unavailable',
    message: `${humanTime} IST is OUTSIDE the broker's working hours (${windows}). Re-confirm an in-hours time with the customer — times are IST.`,
  }
}

async function bookAppointmentInner(payload: VoiceToolPayload) {
  const db = await getDb()
  const { broker_id, lead_id, lead, call_doc_id, call } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead_id || !lead) throw new Error('Could not resolve lead context to book appointment.')

  // Broker fallback: lead.broker_id → resolved broker_id → DEFAULT_BROKER_ID env.
  // Never fail the booking just because broker resolution came back empty.
  const resolvedBrokerId = String(broker_id || lead.broker_id || process.env.DEFAULT_BROKER_ID || '')

  const propertyId = payload.args.property_id || payload.args.propertyId || payload.metadata.matched_property_id || call?.matched_property_id || lead.matched_property_id
  // Warm/generic leads have NO specific property — the visit is a general office/
  // site visit. Only attach a property when we actually have a valid one; otherwise
  // book the visit without it instead of failing the whole booking.
  const validPropertyId = propertyId && ObjectId.isValid(String(propertyId)) ? String(propertyId) : ''

  const scheduledAt = parseDateTime(payload.args)
  if (!scheduledAt) {
    throw new Error('Could not parse appointment time. Send scheduled_at as an ISO datetime or preferred_date plus preferred_time.')
  }

  const outsideHours = await checkWithinWorkingHours(db, resolvedBrokerId, scheduledAt)
  if (outsideHours) return outsideHours

  // Conflict → return the suggested alternative slots so the agent can offer them
  // instead of dead-ending with a raw "Tool failed" (fix: slot-unavailable spiral).
  const conflictResult = (err: unknown) => {
    if (err instanceof AppointmentConflictError) {
      const alternatives = err.alternatives
        .map((iso) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true }))
        .join(', ')
      // Surface WHY (Mongo appointment overlap vs the broker's Google Calendar being
      // busy) — the generic "already taken" made personal-calendar blocks look like
      // hallucinated conflicts during UAT.
      const why = /google calendar/i.test(err.message)
        ? "The broker's personal calendar is busy at that time."
        : 'That time overlaps an existing appointment.'
      return { status: 'slot_unavailable', message: `${why} Offer the customer one of these instead: ${alternatives || 'ask for another day or time'}.`, alternatives: err.alternatives }
    }
    return null
  }

  // ── De-dupe guard: ONE call → ONE appointment ──────────────────────────────
  // The LLM sometimes calls book_appointment several times in a single conversation
  // (once per date it restates), which previously created 2-3 conflicting appointments
  // for the same customer. If this call already booked, UPDATE that appointment to the
  // latest confirmed time instead of inserting another. We re-read appointment_id fresh
  // from the call doc (not the per-call cache) because the prior booking just set it.
  let existingApptId: string | null = null
  if (call_doc_id) {
    const freshCall = await db.collection('calls').findOne(
      { _id: new ObjectId(call_doc_id) },
      { projection: { appointment_id: 1 } }
    )
    if (freshCall?.appointment_id) existingApptId = String(freshCall.appointment_id)
  }

  if (existingApptId) {
    try {
      await appointmentService.update(existingApptId, {
        scheduled_at: scheduledAt,
        status: 'scheduled',
        ...(validPropertyId ? { property_id: validPropertyId } : {}),
      } as any)
    } catch (err) {
      const c = conflictResult(err)
      if (c) return c
      throw err
    }
    const updated = await db.collection('appointments').findOne({ _id: new ObjectId(existingApptId) })
    return {
      status: 'confirmed',
      appointment_id: existingApptId,
      scheduled_at: updated?.scheduled_at,
      ends_at: updated?.ends_at,
      message: `Appointment updated to ${new Date(updated?.scheduled_at || scheduledAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.`,
    }
  }

  // Per-LEAD guard: one upcoming appointment per customer unless they explicitly
  // want an extra one. Without this the agent booked a SECOND Saturday slot for a
  // lead who already had 12:30 booked (3 Jul UAT) — then spiraled through conflicts
  // largely caused by the lead's own existing appointment. Surface the booking and
  // let the LLM confirm it or reschedule instead.
  if (!payload.args.book_additional) {
    const existingForLead = await db.collection('appointments').findOne(
      {
        lead_id: String(lead_id),
        is_deleted: { $ne: true },
        status: { $nin: ['cancelled', 'completed', 'no_show'] },
        scheduled_at: { $gte: new Date() },
      },
      { sort: { scheduled_at: 1 } }
    )
    if (existingForLead) {
      const when = new Date(existingForLead.scheduled_at).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true,
      })
      return {
        status: 'already_booked',
        appointment_id: String(existingForLead._id),
        scheduled_at: existingForLead.scheduled_at,
        message: `This customer ALREADY has an upcoming appointment on ${when} IST. Tell them so. Keep it, or use reschedule_appointment to move it. Only if they explicitly want a SEPARATE extra visit, call book_appointment again with book_additional=true.`,
      }
    }
  }

  let appointment
  try {
    appointment = await appointmentService.create({
      lead_id,
      property_id: validPropertyId,
      scheduled_at: scheduledAt.toISOString(),
      status: 'scheduled',
      notes: payload.args.notes || payload.args.slot_chosen || '',
      broker_id: resolvedBrokerId,
      duration_minutes: Number(payload.args.duration_minutes || 60),
      buffer_minutes: Number(payload.args.buffer_minutes || 15),
      booking_source: 'voice_tool',
    })
  } catch (err) {
    const c = conflictResult(err)
    if (c) return c
    throw err
  }

  // Mark the lead booked + link the appointment to this call. We AWAIT the call-doc
  // update (not fire-and-forget) so a follow-up book_appointment in the SAME call sees
  // appointment_id and de-dupes via the guard above.
  await Promise.all([
    db.collection('leads').updateOne(leadQuery(lead_id), {
      $set: { status: 'booked', interest_level: 'hot', next_follow_up_date: null, updated_at: new Date() },
    }),
    call_doc_id
      ? db.collection('calls').updateOne(
          { _id: new ObjectId(call_doc_id) },
          { $set: { appointment_id: appointment._id, call_outcome: 'appointment_booked', updated_at: new Date() } }
        )
      : Promise.resolve(),
  ]).catch((err) => console.error('[bookAppointment] post-booking writes failed:', (err as Error).message))

  return {
    status: 'confirmed',
    appointment_id: appointment._id,
    scheduled_at: appointment.scheduled_at,
    ends_at: appointment.ends_at,
    message: `Appointment confirmed for ${new Date(appointment.scheduled_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.`,
  }
}

async function requestCallback(payload: VoiceToolPayload) {
  const db = await getDb()
  const { lead_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead_id) throw new Error('Could not resolve lead context to schedule callback.')

  const callbackAt = parseDateTime({
    preferred_date: payload.args.preferred_date || payload.args.date,
    preferred_time: payload.args.preferred_time || payload.args.callback_time || payload.args.time,
    scheduled_at: payload.args.scheduled_at,
  })
  if (!callbackAt) throw new Error('Could not parse callback time.')

  await db.collection('leads').updateOne(
    leadQuery(lead_id),
    {
      $set: {
        next_follow_up_date: callbackAt,
        status: 'follow_up',
        followup_reason: payload.args.notes || `Callback requested during voice call ${payload.voiceCallId}`,
        updated_at: new Date(),
      },
    }
  )

  return {
    status: 'scheduled',
    next_follow_up_date: callbackAt.toISOString(),
    message: `Callback scheduled for ${callbackAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.`,
  }
}

async function updateLeadStatus(payload: VoiceToolPayload, forcedStatus?: string) {
  const db = await getDb()
  const { lead_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead_id) throw new Error('Could not resolve lead context to update status.')

  const newStatus = forcedStatus || payload.args.new_status || payload.args.status
  if (!newStatus || !VALID_LEAD_STATUSES.includes(newStatus)) {
    throw new Error(`Invalid lead status "${newStatus}".`)
  }

  const updateDoc: Record<string, any> = { status: newStatus, updated_at: new Date() }
  if (payload.args.reason || payload.args.notes) {
    const lead = await db.collection('leads').findOne(leadQuery(lead_id))
    const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
    const newNote = `[${timestamp}] Status updated to ${newStatus} by voice tool. Reason: ${payload.args.reason || payload.args.notes}`
    updateDoc.notes = lead?.notes ? `${lead.notes}\n${newNote}` : newNote
  }

  await db.collection('leads').updateOne(leadQuery(lead_id), { $set: updateDoc })
  return `Lead status updated to ${newStatus}.`
}

async function logCallOutcome(payload: VoiceToolPayload, forcedOutcome?: string) {
  const db = await getDb()
  const { lead_id, call_doc_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  const requestedOutcome = forcedOutcome || payload.args.outcome
  if (!requestedOutcome || !VALID_OUTCOMES.includes(requestedOutcome)) throw new Error(`Invalid outcome "${requestedOutcome}".`)

  // Anti-phantom-booking guard: the agent sometimes logs `appointment_booked` without
  // ever calling `book_appointment` (it "confirms" verbally then skips the tool). Never
  // record a booking that doesn't exist — verify a live, future appointment for this lead
  // and, if none, downgrade to `callback_requested` so the lead stays in the follow-up
  // pipeline instead of showing a fake "booked" status.
  let outcome = requestedOutcome

  // Voicemail/IVR guard: voicemail greetings repeatedly got leads KILLED in UAT —
  // marked wrong_number (lead → dead) or not_interested on "your call has been
  // forwarded to voicemail" / "at the tone please record" / Truecaller screening.
  // If the customer side shows machine markers and there was no real conversation,
  // the only correct outcome is no_answer — the lead stays alive for retry.
  const LEAD_KILLING = ['wrong_number', 'not_interested_now', 'hard_no', 'dnc_requested', 'existing_customer']
  if (LEAD_KILLING.includes(outcome) && call_doc_id) {
    const VOICEMAIL_MARKERS = /record your message|forwarded to voicemail|is not available|not availabl|no longer being recorded|at the tone|please record|call screening|see if this person|leave a message|रिकॉर्ड योर|रिकॉर्ड कर|फॉरवर्डेड|वॉइसमेल|नॉट अवेलेबल|अवेलेबल|टोन प्लीज|फिनिश्ड रिकॉर्डिंग|हैंग अप/i
    const doc = await db.collection('calls').findOne(
      { _id: new ObjectId(call_doc_id) },
      { projection: { transcript: 1 } }
    )
    const customerTurns = String(doc?.transcript || '')
      .split('\n')
      .filter((l) => l.startsWith('Customer:'))
    if (customerTurns.length <= 4 && VOICEMAIL_MARKERS.test(customerTurns.join(' '))) {
      console.warn(`[logCallOutcome] voicemail/IVR markers in transcript — downgrading '${outcome}' to no_answer (lead stays active)`)
      outcome = 'no_answer'
    }
  }
  if (outcome === 'appointment_booked' && lead_id) {
    const appt = await db.collection('appointments').findOne({
      lead_id: String(lead_id),
      is_deleted: { $ne: true },
      status: { $nin: ['cancelled', 'no_show'] },
      scheduled_at: { $gte: new Date(Date.now() - 6 * 60 * 60 * 1000) },
    })
    if (!appt) {
      console.error(`[logCallOutcome] appointment_booked claimed for lead ${lead_id} but NO appointment exists — downgrading to callback_requested`)
      outcome = 'callback_requested'
    }
  }

  if (call_doc_id) {
    await db.collection('calls').updateOne(
      { _id: new ObjectId(call_doc_id) },
      {
        $set: {
          call_outcome: outcome,
          call_summary: payload.args.summary || payload.args.notes || '',
          tool_outcome_logged: true,
          ...(outcome !== requestedOutcome ? { outcome_downgraded_from: requestedOutcome } : {}),
          updated_at: new Date(),
        },
      }
    )
  }

  if (lead_id) {
    const leadUpdate: Record<string, any> = {
      last_call_summary: payload.args.summary || payload.args.notes || '',
      lead_score: scoreForOutcome(outcome),
      last_contacted_at: new Date(),
      first_call_completed: true,
      updated_at: new Date(),
    }
    if (outcome === 'dnc_requested') { leadUpdate.dnd_status = true; leadUpdate.status = 'dnd' }
    else if (outcome === 'appointment_booked') leadUpdate.status = 'booked'
    else if (outcome === 'callback_requested' || outcome === 'customer_busy_reschedule') {
      leadUpdate.status = 'follow_up'
      // A downgraded phantom booking gets a near-term retry so it isn't silently dropped.
      if (outcome !== requestedOutcome) leadUpdate.next_follow_up_date = new Date(Date.now() + 2 * 60 * 60 * 1000)
    }
    else if (outcome === 'wrong_number') leadUpdate.status = 'wrong_number'
    else if (outcome === 'not_interested_now') leadUpdate.status = 'contacted'
    else leadUpdate.status = 'contacted'
    await db.collection('leads').updateOne(leadQuery(lead_id), { $set: leadUpdate })
  }

  return { status: 'logged', outcome, lead_score: scoreForOutcome(outcome) }
}

async function saveConversationSummary(payload: VoiceToolPayload) {
  const db = await getDb()
  const { lead_id, call_doc_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  const summary = payload.args.summary || payload.args.notes || ''
  const outcome = payload.args.outcome || ''

  if (call_doc_id) {
    await db.collection('calls').updateOne(
      { _id: new ObjectId(call_doc_id) },
      {
        $set: {
          call_summary: summary,
          call_outcome: outcome || undefined,
          key_requirements: payload.args.key_requirements || payload.args.requirements || '',
          updated_at: new Date(),
        },
      }
    )
  }

  if (lead_id) {
    await db.collection('leads').updateOne(
      leadQuery(lead_id),
      {
        $set: {
          last_call_summary: summary,
          budget_range: payload.args.budget || payload.args.budget_range || undefined,
          location_pref: payload.args.preferred_location || payload.args.location_pref || undefined,
          property_type: payload.args.property_type || undefined,
          timeline: payload.args.timeline || undefined,
          updated_at: new Date(),
        },
      }
    )
  }

  return { status: 'saved', message: 'Conversation summary saved.' }
}

async function sendWhatsapp(payload: VoiceToolPayload) {
  const db = await getDb()
  const { broker_id, lead_id, lead, call_doc_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead_id || !lead) throw new Error('Could not resolve lead context to send WhatsApp.')
  if (!lead.phone) throw new Error('Lead has no phone number.')

  const broker = await getBroker(db, broker_id)
  if (!broker) throw new Error('Broker not found.')

  const messageType = payload.args.message_type || 'post_call_followup'
  const lang = normalizeLanguage(lead.preferred_language || payload.args.language)
  let messageText = payload.args.message_text || payload.args.details || ''

  if (!messageText && messageType === 'appointment_confirmation') {
    const appointment = await db.collection('appointments').findOne(
      { lead_id, status: { $nin: ['cancelled', 'deleted'] }, is_deleted: { $ne: true } },
      { sort: { scheduled_at: -1 } }
    )
    if (!appointment) throw new Error('No active appointment found for this lead.')
    messageText = whatsappService.renderAppointmentConfirmation(lead as any, { ...appointment, _id: String(appointment._id) } as any, { ...broker, _id: String(broker._id) } as any, lang)
  }

  if (!messageText) {
    messageText = whatsappService.renderPostCallFollowup(lead as any, { ...broker, _id: String(broker._id) } as any, payload.args.details, lang)
  }

  const sendResult = await whatsappService.sendWhatsapp({
    lead_id,
    broker_id: String(broker_id || ''),
    call_id: call_doc_id || undefined,
    message_type: messageType,
    message_text: messageText,
    language: lang,
    to_phone: lead.phone,
  })

  if (!sendResult.ok) throw new Error(sendResult.error || 'Failed to send WhatsApp message.')
  return `WhatsApp ${messageType} sent to ${lead.name || 'the customer'}.`
}

async function logObjection(payload: VoiceToolPayload) {
  const db = await getDb()
  const { call_doc_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!call_doc_id) throw new Error('Could not resolve call context to log objection.')

  await db.collection('calls').updateOne(
    { _id: new ObjectId(call_doc_id) },
    {
      $push: {
        objections_logged: {
          category: payload.args.objection_category,
          detail: payload.args.objection_detail,
          resolution_attempted: payload.args.resolution_attempted || '',
          resolved: Boolean(payload.args.resolved),
          logged_at: new Date(),
        },
      },
    }
  )

  return `Objection logged: ${payload.args.objection_category || 'general'}.`
}

async function flagEscalation(payload: VoiceToolPayload) {
  const db = await getDb()
  const { broker_id, lead_id, call_doc_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead_id) throw new Error('Could not resolve lead context to flag escalation.')

  if (call_doc_id) {
    await db.collection('calls').updateOne(
      { _id: new ObjectId(call_doc_id) },
      { $set: { is_escalated: true, escalation_reason: payload.args.reason || 'Flagged by voice agent' } }
    )
  }

  await db.collection('leads').updateOne(
    leadQuery(lead_id),
    { $inc: { escalation_count: 1 }, $set: { updated_at: new Date() } }
  )

  await actionItemService.create({
    broker_id: String(broker_id || ''),
    lead_id,
    action_type: 'escalation',
    description: `Call escalated: ${payload.args.reason || 'Customer requested human intervention.'}`,
    source: 'agent',
    call_id: call_doc_id,
    priority: (payload.args.urgency === 'high' || payload.args.urgency === 'urgent') ? 'high' : 'medium',
    status: 'pending',
    source_idempotency_key: `${payload.voiceCallId}:escalation`,
  })

  return 'Escalation flagged successfully.'
}

/** Find the appointment a live call is talking about: explicit id → call link → lead's next upcoming. */
async function findActiveAppointment(db: any, payload: VoiceToolPayload, lead_id: string | null, call: any) {
  const explicit = payload.args.appointment_id || payload.metadata.appointment_id || call?.appointment_id
  if (explicit && ObjectId.isValid(String(explicit))) {
    const byId = await db.collection('appointments').findOne({ _id: new ObjectId(String(explicit)) })
    if (byId) return byId
  }
  if (!lead_id) return null
  return db.collection('appointments').findOne(
    {
      lead_id: String(lead_id),
      is_deleted: { $ne: true },
      status: { $in: ['scheduled', 'confirmed', 'rescheduled'] },
      scheduled_at: { $gte: new Date(Date.now() - 60 * 60 * 1000) },
    },
    { sort: { scheduled_at: 1 } }
  )
}

/** Restored Vapi-era tool: live property search against real inventory. */
// Locality aliases: the LLM passes the area exactly as the customer said it — often
// Devanagari ("भांडुप") or STT-mangled transliteration ("Panjur Marg" / "Sanjur Marg"
// for Kanjurmarg). A raw regex against the English `location` field then matches
// nothing, the location filter was silently dropped, and Andheri listings were
// narrated to the customer as "Bhandup options" (Customer UAT call, 2 Jul).
// Map heard-forms → the canonical locality token used in the properties collection.
const LOCALITY_ALIASES: Array<[RegExp, string]> = [
  // Kanjurmarg is the most STT-mangled locality in the call corpus: कांजूर/कंजूर
  // (vowel-length variants), खजूरमार्ग "Khajurmarg", संजूर/पंजुर "Sanjur/Panjur".
  [/क[ां]+ज[ूु]र|कंज[ूु]र|संज[ूु]र|खंज[ूु]र|खज[ूु]र|पंज[ूु]र|kanjur|khanjur|khajur|sanjur|panjur|kanjoor/i, 'Kanjurmarg'],
  [/परेल|parel/i, 'Parel'],
  [/भांडुप|भंडुप|bhandup|bhandoop/i, 'Bhandup'],
  [/विक्रोली|विखरोली|vikhroli|vikroli|vikhorli/i, 'Vikhroli'],
  [/अंधेरी|andheri/i, 'Andheri'],
  [/गोरेगांव|गोरेगाव|goregaon|goregaun/i, 'Goregaon'],
  [/मलाड|malad/i, 'Malad'],
  [/बोरीवली|बोरिवली|borivali|borivli|borivalli/i, 'Borivali'],
  [/पवई|powai/i, 'Powai'],
  [/चेंबूर|chembur/i, 'Chembur'],
  [/घाटकोपर|ghatkopar/i, 'Ghatkopar'],
  [/बांद्रा|बंद्रा|bandra/i, 'Bandra'],
  [/कांदिवली|kandivali|kandivli/i, 'Kandivali'],
  [/वर्ली|worli/i, 'Worli'],
  [/मुलुंड|mulund/i, 'Mulund'],
  [/ठाणे|thane/i, 'Thane'],
  [/ऐरोली|airoli/i, 'Airoli'],
  [/उल्वे|ulwe/i, 'Ulwe'],
]

function canonicalLocality(raw: string): string {
  for (const [re, canon] of LOCALITY_ALIASES) {
    if (re.test(raw)) return canon
  }
  return raw
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Per-call search accounting: the LLM loops search_properties when a customer asks
// for something we don't stock (commercial, another city, a garbled query) — up to
// 6 identical zero-result searches in the 2-day corpus, which precedes the agent
// going mute. After a couple of empty searches we STOP the tool and hand the LLM a
// firm "give the standard line and move on" directive instead of another empty result.
const searchAttempts = new Map<string, { total: number; consecutiveZero: number }>()
const MAX_ZERO_SEARCHES = 2
const MAX_TOTAL_SEARCHES = 4

async function searchProperties(payload: VoiceToolPayload) {
  const db = await getDb()
  const { lead } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)

  const key = payload.voiceCallId || 'global'
  const acct = searchAttempts.get(key) || { total: 0, consecutiveZero: 0 }
  acct.total += 1
  // Loop breaker: once we've struck out repeatedly, refuse to search again and tell
  // the LLM exactly what to say. Deterministic — does not rely on the model choosing
  // to stop (prompt rules alone proved unreliable).
  if (acct.consecutiveZero >= MAX_ZERO_SEARCHES || acct.total > MAX_TOTAL_SEARCHES) {
    searchAttempts.set(key, acct)
    return {
      found: 0,
      stop_searching: true,
      message:
        "STOP — you have already searched and found nothing for this requirement. Do NOT call search_properties again. Say ONE honest line: we don't have that specific option in the system right now, you'll note it and the broker will follow up / share it during an office visit. Then move the conversation forward (book a visit or wrap up). Never keep re-searching.",
    }
  }

  const location = payload.args.location || payload.args.location_pref || lead?.location_pref || ''
  const propertyType = payload.args.property_type || payload.args.bhk || ''
  const maxPriceLakhs = Number(payload.args.max_budget_lakhs || payload.args.budget_lakhs || 0)

  const filter: Record<string, any> = { is_deleted: { $ne: true }, status: 'available' }
  let loc = ''
  if (location) {
    loc = canonicalLocality(String(location).split(',')[0].trim())
    filter.$or = [
      { location: { $regex: escapeRegex(loc), $options: 'i' } },
      { city: { $regex: escapeRegex(loc), $options: 'i' } },
      // Customers also search by BUILDER name ("Runwal में क्या है?") — match it too,
      // else the tool said "nothing available in Runwal" while Runwal listings existed.
      { builder: { $regex: escapeRegex(loc), $options: 'i' } },
    ]
  }
  if (propertyType) filter.type = { $regex: String(propertyType).replace(/\s+/g, '\\s*'), $options: 'i' }
  if (maxPriceLakhs > 0) filter.price = { $lte: maxPriceLakhs * 100_000 }

  let results = await db.collection('properties').find(filter).limit(3).toArray()
  let locationRelaxed = false
  if (!results.length && filter.$or) {
    // Relax location if nothing matched — better to offer something nearby than
    // nothing. But NEVER let the agent present these as the requested area: the
    // relaxed-result message below explicitly flags that the requested area is empty.
    delete filter.$or
    locationRelaxed = true
    results = await db.collection('properties').find(filter).limit(3).toArray()
  }
  if (!results.length) {
    acct.consecutiveZero += 1
    searchAttempts.set(key, acct)
    return { found: 0, message: 'No matching properties right now. Say we don\'t have that specific option — offer to note the requirement for broker follow-up, or discuss more during an office visit. Do NOT search again for the same thing.' }
  }

  acct.consecutiveZero = 0 // a hit breaks the loop counter
  searchAttempts.set(key, acct)
  const lines = results.map((p: any) => {
    const priceLakhs = p.price ? `${Math.round(p.price / 100_000)} lakhs` : 'price on request'
    return `${p.title} by ${p.builder || p.builder_name || 'reputed builder'} — ${p.type || ''} in ${p.location || p.city || ''}, around ${priceLakhs}`
  })
  if (locationRelaxed) {
    return {
      found: results.length,
      requested_location_available: false,
      properties: lines,
      message: `IMPORTANT: we have NO properties in ${loc} right now. Tell the customer honestly that nothing is available in ${loc} at the moment, THEN offer these alternatives naming each property's REAL area — never present them as ${loc}: ${lines.join(' | ')}`,
    }
  }
  return { found: results.length, requested_location_available: true, properties: lines, message: `Found ${results.length} matching option(s): ${lines.join(' | ')}` }
}

/** Restored: reschedule the lead's upcoming appointment (policy-checked, calendar + WhatsApp synced). */
async function rescheduleAppointment(payload: VoiceToolPayload) {
  const db = await getDb()
  const { lead_id, lead } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead_id || !lead) throw new Error('Could not resolve lead context to reschedule.')

  const appointment = await findActiveAppointment(db, payload, lead_id, null)
  if (!appointment) throw new Error('No upcoming appointment found for this customer to reschedule.')

  const newTime = parseDateTime(payload.args)
  if (!newTime) throw new Error('Could not parse the new appointment time. Send preferred_date plus preferred_time or scheduled_at.')

  try {
    await appointmentService.update(String(appointment._id), {
      scheduled_at: newTime,
      status: 'rescheduled',
    } as any)
  } catch (err) {
    if (err instanceof AppointmentConflictError) {
      const alternatives = err.alternatives
        .map((iso) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true }))
        .join(', ')
      return { status: 'slot_unavailable', message: `That slot is already booked. Available alternatives: ${alternatives || 'ask for another day'}.`, alternatives: err.alternatives }
    }
    throw err
  }

  // Calendar sync (non-fatal)
  if (appointment.broker_id && appointment.calendar_event_id) {
    await updateCalendarEvent(appointment.broker_id, appointment.calendar_event_id, {
      scheduled_at: newTime,
      duration_minutes: appointment.duration_minutes || 60,
    } as any).catch((e) => console.error('[voice reschedule] calendar update failed:', e))
  }

  // WhatsApp reschedule notice (idempotent per new time)
  if (lead.phone) {
    const updated = { ...appointment, scheduled_at: newTime, _id: String(appointment._id) }
    const lang = normalizeLanguage(lead.preferred_language)
    await whatsappService.sendWhatsapp({
      lead_id,
      broker_id: String(appointment.broker_id || ''),
      appointment_id: String(appointment._id),
      message_type: 'reschedule',
      message_text: whatsappService.renderReschedule(lead as any, appointment as any, updated as any, lang),
      language: lang,
      to_phone: lead.phone,
      idempotency_key: `appointment_reschedule:${appointment._id}:${newTime.toISOString()}`,
    }).catch((e) => console.error('[voice reschedule] whatsapp failed:', e))
  }

  const human = newTime.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
  return { status: 'rescheduled', appointment_id: String(appointment._id), new_time: newTime.toISOString(), message: `Appointment moved to ${human}.` }
}

/** Restored: cancel the lead's upcoming appointment (calendar removed, WhatsApp ack). */
async function cancelAppointment(payload: VoiceToolPayload) {
  const db = await getDb()
  const { lead_id, lead } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead_id || !lead) throw new Error('Could not resolve lead context to cancel appointment.')

  const appointment = await findActiveAppointment(db, payload, lead_id, null)
  if (!appointment) throw new Error('No upcoming appointment found for this customer to cancel.')

  await db.collection('appointments').updateOne(
    { _id: appointment._id },
    { $set: { status: 'cancelled', cancellation_reason: payload.args.reason || payload.args.notes || 'Cancelled during voice call', updated_at: new Date() } }
  )

  if (appointment.broker_id && appointment.calendar_event_id) {
    const del = await deleteCalendarEvent(appointment.broker_id, appointment.calendar_event_id).catch(() => ({ ok: false }))
    if ((del as any).ok) {
      await db.collection('appointments').updateOne({ _id: appointment._id }, { $unset: { calendar_event_id: '', calendar_event_url: '' } })
    }
  }

  if (lead.phone) {
    const lang = normalizeLanguage(lead.preferred_language)
    await whatsappService.sendWhatsapp({
      lead_id,
      broker_id: String(appointment.broker_id || ''),
      appointment_id: String(appointment._id),
      message_type: 'appointment_cancelled',
      message_text: whatsappService.renderCancellation(lead as any, { ...appointment, _id: String(appointment._id) } as any, lang),
      language: lang,
      to_phone: lead.phone,
      idempotency_key: `appointment_cancelled:${appointment._id}`,
    }).catch((e) => console.error('[voice cancel] whatsapp failed:', e))
  }

  return { status: 'cancelled', appointment_id: String(appointment._id), message: 'Appointment cancelled. The slot has been freed.' }
}

/** Restored: confirm attendance on the upcoming appointment (reminder-call flow). */
async function confirmAppointment(payload: VoiceToolPayload) {
  const db = await getDb()
  const { lead_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
  if (!lead_id) throw new Error('Could not resolve lead context to confirm appointment.')

  const appointment = await findActiveAppointment(db, payload, lead_id, null)
  if (!appointment) throw new Error('No upcoming appointment found for this customer to confirm.')

  await db.collection('appointments').updateOne(
    { _id: appointment._id },
    { $set: { status: 'confirmed', confirmed_at: new Date(), updated_at: new Date() } }
  )

  const human = new Date(appointment.scheduled_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
  return { status: 'confirmed', appointment_id: String(appointment._id), message: `Attendance confirmed for ${human}.` }
}

/**
 * Restored (master prompt §11 / feature list): deterministic EMI + affordability.
 * ALL math happens here — never trust the LLM with numbers (institutional lesson, Phase 6).
 */
async function calculateAffordability(payload: VoiceToolPayload) {
  const priceLakhs = Number(payload.args.property_price_lakhs || payload.args.price_lakhs || 0)
  const downPaymentLakhs = Number(payload.args.down_payment_lakhs || 0)
  const monthlyIncome = Number(payload.args.monthly_income || 0)
  const existingEmi = Number(payload.args.existing_emi || 0)
  const annualRate = Number(payload.args.annual_interest_rate || 8.5)
  const tenureYears = Number(payload.args.tenure_years || 20)

  if (!priceLakhs || priceLakhs <= 0) throw new Error('property_price_lakhs is required (e.g. 75 for 75 lakhs).')

  const principal = Math.max(0, priceLakhs - downPaymentLakhs) * 100_000
  const r = annualRate / 12 / 100
  const n = tenureYears * 12
  const emi = r > 0 ? Math.round((principal * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1)) : Math.round(principal / n)

  let signal = 'unknown'
  let advice = ''
  if (monthlyIncome > 0) {
    const ratio = (emi + existingEmi) / monthlyIncome
    // Go <= 40%, Reconsider 40-60%, No-Go > 60% (Financial Advisory agent spec)
    if (ratio <= 0.4) { signal = 'comfortable'; advice = 'EMI fits comfortably within 40% of income.' }
    else if (ratio <= 0.6) { signal = 'stretch'; advice = 'EMI is 40-60% of income — possible but tight; suggest higher down payment or longer tenure.' }
    else { signal = 'over_budget'; advice = 'EMI exceeds 60% of income — recommend a lower budget or bigger down payment.' }
  }

  const emiStr = `${Math.round(emi / 1000)} thousand`
  return {
    emi_monthly: emi,
    loan_amount: principal,
    tenure_years: tenureYears,
    interest_rate: annualRate,
    affordability: signal,
    message: `Approximate EMI: ${emiStr} rupees per month for ${tenureYears} years at ${annualRate} percent. ${advice}`,
  }
}

// Hard per-tool deadline. The agents framework silently drops a tool call whose
// output never arrives ("function call missing the corresponding function output"),
// leaving the LLM waiting forever → "job is unresponsive" → zombie in-progress call
// with the customer hearing dead air (2 Jul UAT blocker, book_appointment). Racing
// every tool against a deadline guarantees the LLM ALWAYS gets an output — worst
// case an apologetic error it can voice — so the session always closes gracefully.
const TOOL_TIMEOUT_MS = parseInt(process.env.VOICE_TOOL_TIMEOUT_MS || '10000', 10)

export async function dispatchVoiceTool(payload: VoiceToolPayload) {
  const toolName = payload.toolName.replace(/-/g, '_')
  try {
    return await Promise.race([
      executeVoiceTool(payload, toolName),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`tool '${toolName}' exceeded ${TOOL_TIMEOUT_MS}ms deadline`)), TOOL_TIMEOUT_MS)
      ),
    ])
  } catch (err) {
    const message = (err as Error).message
    console.error(`[toolRouter] ${toolName} failed:`, message)
    void recordVoiceToolEvent(payload.voiceCallId, {
      tool_name: payload.toolName,
      success: false,
      result_summary: message.slice(0, 300),
    }).catch(() => {})
    // Graceful output instead of a hang/throw: the LLM voices a brief apology and
    // keeps the conversation alive instead of going silent until the customer hangs up.
    return {
      status: 'error',
      message: `'${toolName}' could not complete right now (${message.slice(0, 120)}). Apologize briefly, tell the customer you will confirm the details on WhatsApp shortly, and continue the conversation. Do NOT retry this tool more than once.`,
    }
  }
}

async function executeVoiceTool(payload: VoiceToolPayload, toolName: string) {
  let result: any

  // Clear per-call state when the call ends to avoid leaks in long-running workers
  if (toolName === 'end_call') {
    voiceCallContextCache.delete(payload.voiceCallId)
    searchAttempts.delete(payload.voiceCallId)
  }

  switch (toolName) {
    case 'get_customer_context':
      result = await getCustomerContext(payload)
      break
    case 'check_availability': {
      const { broker_id } = await resolveVoiceCallContextCached(payload.voiceCallId, payload.metadata)
      if (!broker_id) throw new Error('Could not resolve broker context.')
      result = await availabilityService.getAvailabilityString(broker_id, payload.args.preferred_day)
      break
    }
    case 'book_appointment':
    case 'schedule_appointment':
      result = await bookAppointment(payload)
      break
    case 'search_properties':
      result = await searchProperties(payload)
      break
    case 'reschedule_appointment':
      result = await rescheduleAppointment(payload)
      break
    case 'cancel_appointment':
      result = await cancelAppointment(payload)
      break
    case 'confirm_appointment':
      result = await confirmAppointment(payload)
      break
    case 'calculate_affordability':
      result = await calculateAffordability(payload)
      break
    case 'request_callback':
    case 'schedule_callback':
      result = await requestCallback(payload)
      break
    case 'log_call_outcome':
      result = await logCallOutcome(payload)
      break
    case 'save_conversation_summary':
      result = await saveConversationSummary(payload)
      break
    case 'send_whatsapp':
      result = await sendWhatsapp(payload)
      break
    case 'update_lead_status':
      result = await updateLeadStatus(payload)
      break
    case 'mark_wrong_number':
      result = await logCallOutcome({ ...payload, args: { ...payload.args, outcome: 'wrong_number' } }, 'wrong_number')
      // The voicemail guard inside logCallOutcome may downgrade to no_answer —
      // only hard-mark the lead when the wrong_number outcome actually stood.
      if ((result as any)?.outcome === 'wrong_number') {
        await updateLeadStatus({ ...payload, args: { ...payload.args, status: 'wrong_number' } }, 'wrong_number')
      }
      break
    case 'handle_dispute':
      result = await logCallOutcome({ ...payload, args: { ...payload.args, outcome: 'dnc_requested' } }, 'dnc_requested')
      break
    case 'acknowledge_existing_customer':
      result = await logCallOutcome({ ...payload, args: { ...payload.args, outcome: 'existing_customer' } }, 'existing_customer')
      await updateLeadStatus({ ...payload, args: { ...payload.args, status: 'existing_customer' } }, 'existing_customer')
      break
    case 'log_objection':
      result = await logObjection(payload)
      break
    case 'flag_escalation':
      result = await flagEscalation(payload)
      break
    default:
      throw new Error(`Unsupported voice tool: ${payload.toolName}`)
  }

  // Fire-and-forget: recordVoiceToolEvent is audit logging only — the customer
  // should not wait for this MongoDB write to complete before hearing the response.
  void recordVoiceToolEvent(payload.voiceCallId, {
    tool_name: payload.toolName,
    success: true,
    result_summary: typeof result === 'string' ? result : JSON.stringify(result).slice(0, 500),
  }).catch((err) => console.error('[toolRouter] recordVoiceToolEvent failed:', (err as Error).message))

  return result
}
