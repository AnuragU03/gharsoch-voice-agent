# GharSoch — Data Integrity & Orchestration: Audit + Execution Plan

> Status: AUDIT COMPLETE — no code changed by this audit. Booking-flow fixes from the
> prior session (duplicate-booking guard, conflict alternatives, AM/PM parse, prompt) are
> staged but uncommitted. This document is the plan to resolve the *underlying* issue class.

## 0. The one root cause

Every symptom below traces to a single architectural gap the team already identified in
`Prototype/gharsoch_continuation_pack.md` and `gharsoch_prd_system_design.md §2.2`:

> **Phase 7 Orchestrator — never built.** Intended: a central owner with a *lead state
> machine*, a *lead lock (one agent owns a lead at a time)*, an *agent priority queue*, and
> a **"single source of truth for outbound calls (replaces 6+ scattered call paths)."**

What shipped instead (git history): the orchestrator scaffolding exists
(`lib/orchestrator/{index,fleet,rules,postCall}.ts`, commit `363379c`) but is **advisory** —
the crons and the dial primitive bypass it. Coordination is held together by "band-aids"
(`matchmaker_skip_until`, `OUTBOUND_COOLDOWN_MINUTES`, per-agent locks) the doc explicitly
says the orchestrator was meant to replace.

Because no component owns lead lifecycle, three failure families emerge:

| Family | Visible symptom |
|---|---|
| **Hard delete + no cascade** | Orphaned appointments/calls; "Lead not found for booking"; CRM rows referencing missing parents |
| **Soft delete + dedup-ignores-deleted + no unique index** | 11 duplicate lead docs per person; double-dials; wrong-twin CRM writes |
| **No central dial guard / non-atomic locks** | Concurrent crons race; deleted/duplicate leads get dialed; segmented cooldowns let one person get 3 calls in minutes |

---

## 1. Audit findings (consolidated, with file:line)

### 1.1 Destructive delete & churn (HIGHEST)
- `lib/demo/autoCall.ts:85` — **`leads.deleteMany({})` wipes ALL leads on server boot**, then re-inserts demo set with new `_id`s. Primary cause of MISSING/orphaned parents.
- `app/api/leads/route.ts:152,164,169` — lead DELETE is **HARD** (`deleteMany({})`, `deleteMany({_id:$in})`, `deleteOne`), **zero cascade**. UI bulk/"delete all" funnels here (`components/leads/LeadsWorkspace.tsx:233,257`).
- `app/api/appointments/route.ts:225,237,258` — appointment DELETE is HARD (calendar event removed, nothing else).
- `lib/services/clientService.ts:105` — `deleteClient` HARD-deletes, **bypassing** the good `softDeleteClientCascade` (`clientService.ts:118`).
- Seeders that churn new ids: `scripts/seed-sample-leads.mjs:160-163`, `app/api/demo/load-leads/route.ts:125-126` (delete-by-`is_demo` then insert). Correct counter-example: `scripts/seed-demo-leads.mjs:81,128` (upsert by phone).

### 1.2 Cascade gaps
- `softDeleteClientCascade` (`clientService.ts:118`) covers only `leads`, `appointments`, `calls`. **Never cleaned anywhere:** `action_items`, `payments`, `whatsapp_log`, `agent_conversations`, `lead_locks`, `lead_state_history`, `appointment_holds`, and `campaigns.target_lead_ids[]` dangling ids.
- No lead-delete cascade exists at all.

### 1.3 Duplicate accumulation
- Dedup guard filters `is_deleted:{$ne:true}` → soft-deleted dupes invisible → new insert: `lib/services/leadService.ts:309-319`, `app/actions/clients.ts:85-94`.
- **No unique phone index.** `scripts/create_indexes.js:44` (`leads {broker_id,phone}`) and `:62` (`clients {phone}`) are **non-unique**.
- Phone normalization inconsistent: `createLead` strips to `[0-9+]` (`leadService.ts:305`); webhook/seeders/clients store raw → guards miss across formats.
- Dedup is **per `broker_id`** only → same phone under 2 brokers = 2 live leads.

### 1.4 `is_deleted` read inconsistency (~35 sites)
Highest-impact (dial/voice):
- `lib/voice/toolHelpers.ts:179,184` — `resolveVoiceCallContext` resolves lead by id **and** phone with **no** `is_deleted` filter, and the phone-fallback only runs if no lead was found → a soft-deleted lead short-circuits resolution to the *active* twin. **Booking then throws** (`appointmentService.create` requires `is_deleted:{$ne:true}`, `appointmentService.ts:274`).
- `lib/agents/campaignConductor.ts:129,140` — campaign target resolution **never** filters deleted → dials deleted leads.
- `lib/agents/priceDropNegotiator.ts:58`, `app/api/follow-ups/route.ts:18` — select leads without deleted filter.
- `lib/agents/appointmentGuardian.ts:129,130` — per-appointment lead/property re-fetch unfiltered.
- `lib/orchestrator/postCall.ts:59` — reconcile fetches lead unfiltered.
Reporting/UI (medium): `lib/services/dashboardService.ts:172-181,204`; `app/api/calls/route.ts:35`, `/calls/active:22`, `/calls/lead/[id]:23`, `/campaigns/route.ts:28`, `/activities/route.ts:33`, `/dashboard/stats:39,58`; `appointmentService.ts:139,214`; `callService.ts:320,331`.

### 1.5 Orchestration / dial-pipeline
- `lib/voiceRuntime.ts:231` `triggerOutboundCall` — **no lead/deleted/DND/cooldown/lock guard**; dials any number. Every guard is re-implemented per caller (inconsistently).
- `lib/services/leadLockService.ts:30-55` — lock is **check-then-write (TOCTOU), not atomic** → two concurrent crons both acquire and both dial. Success paths often don't release (rely on 30-min TTL).
- `lib/agents/campaignConductor.ts:281-360` — **takes no lock at all.**
- Cooldown (`callService.ts:140-205`) is source-segmented → one person can get re-engage + follow-up + reminder within minutes; segmented branches skip the phone-fallback check; also check-then-dial (non-atomic).
- Crons call agent runners directly (`/api/cron/*`), **bypassing** `dispatchEvent`; `decideLeadOwner` (`rules.ts`) is consulted **only** by matchmaker. So the orchestrator is not the real owner.
- Lead deletion stops **nothing**: no lock release, no in-flight `endCall`, no `next_follow_up_date` clear; post-call reconcile then drops the outcome (`postCall.ts:57-74`).

### 1.6 Current data state (Atlas `gharsoch`)
leads 11 active / 17 soft-deleted; clients 8 / 67; appointments 12 / 23. **33 of 35 recent appointments point at a non-active lead; 11 of last 25 calls dialed MISSING leads.**

---

## 2. Execution plan (phased, sequenced)

Risk legend: 🟢 low / demo-safe · 🟡 medium · 🔴 structural. Each phase independently shippable.

### Phase 0 — One-off data cleanup (Atlas) 🟢
Goal: clean slate so testing is meaningful. (Tooling already set up: portable mongosh + `.env` URI.)
1. For each phone, keep the most-recent **live** lead/client; merge or hard-remove soft-deleted duplicates.
2. Cancel/soft-delete the 10 orphaned active appointments (lead MISSING).
3. Delete stale `lead_locks`.
4. **Verify:** one live lead+client per test phone; zero active appointments with a missing lead.
Risk: writes to data — do as a reviewed script, dry-run first.

### Phase 1 — Stop the bleeding (prevent NEW corruption) 🟢🟡
1. **Neuter destructive demo paths.** Remove `leads.deleteMany({})` in `lib/demo/autoCall.ts:85`; convert `autoCall.ts`, `app/api/demo/load-leads/route.ts:125`, `scripts/seed-sample-leads.mjs:160` to **upsert-by-phone** (mirror `seed-demo-leads.mjs`). 🟢
2. **Lead/appointment DELETE → soft-delete + cascade.** Rewrite `app/api/leads/route.ts:140-181` and `app/api/appointments/route.ts:225-258` to set `is_deleted/deleted_at` and call a **shared cascade helper**. 🟡
3. **Remove the hard `clientService.deleteClient:105`** (or delegate to `softDeleteClientCascade`). 🟢
4. **Verify:** delete a lead → its appointments/calls/action_items/etc. flip to deleted; reboot server → leads collection intact.

### Phase 2 — Consistency & dedup 🟡
1. **Expand the cascade helper** to cover ALL dependents (§1.2 list) and make it the single deletion authority for both leads and clients.
2. **Add the missing `is_deleted` filters** (§1.4). Priority order: voice `resolveVoiceCallContext` → campaign/priceDrop/follow-up/guardian dial paths → postCall → UI/stats.
3. **`resolveVoiceCallContext` resolves to the ACTIVE lead** (toolHelpers.ts:179/184): if `lead_id` resolves to a soft-deleted doc, fall through to active-by-phone; phone fallback filters `is_deleted:{$ne:true}`. (This is the "fix #5 / active-lead" item.)
4. **Partial unique index** `{broker_id, phone}` where `is_deleted:{$ne:true}` on `leads` and `clients` (`create_indexes.js`); make the create-guard **resurrect** the soft-deleted record instead of inserting; centralize `normalizePhone()`.
5. **Verify:** can't create 2 live leads for one phone; voice tools + booking operate on the live record; dashboards exclude deleted.

### Phase 3 — The real orchestrator (Phase 7) 🔴
1. **One mandatory dial guard inside `triggerOutboundCall`** (`voiceRuntime.ts:231`): given `leadId`, reload and hard-refuse on `is_deleted` / `dnd_status` / `dnc_flag` / terminal status; enforce a phone-level cooldown. Closes campaign + guardian gaps in one place.
2. **Atomic lead lock** — replace `findOne`+`updateOne` (`leadLockService.ts:30-55`) with a conditional `findOneAndUpdate` / unique-index claim. Kills the TOCTOU race.
3. **Campaign path**: filter `is_deleted` in `resolveTargetLeads` (`campaignConductor.ts:113-142`) and acquire the lock before dialing.
4. **Lead deletion as a lifecycle event**: release `lead_locks`, supersede pending `calls` / `endCall` in-flight rooms, clear `next_follow_up_date`.
5. **Route crons through `dispatchEvent` + `decideLeadOwner`** so ownership/cooldown live in one place — make the orchestrator the actual single owner (aligns with Prototype §2.2: state machine + lock + priority queue + single call source).
6. **Verify:** concurrent cron fire → exactly one dial; deleting a lead mid-call ends the call and drops follow-ups; one person never gets >1 concurrent call.

---

## 3. Sequencing & dependencies
- **Phase 0** is independent and unblocks clean testing now.
- **Phase 1** must precede Phase 0 being durable (else next reboot re-orphans).
- **Phase 2.4** (unique index) requires **Phase 0** cleanup first (index build fails on existing dupes).
- **Phase 3.1** (central dial guard) is the highest-leverage single change — it makes the dial primitive safe even before the full orchestrator refactor (3.5).
- Demo-blocking minimum: **Phase 1 + Phase 2.2(voice)+2.3**. Phase 3 is the durable resolution.

## 4. Cross-reference
- **Prototype**: `gharsoch_prd_system_design.md §2.2` (Phase 7 target), `gharsoch_continuation_pack.md` Phase D (band-aids) + Phase G (orchestrator, "not started"). This plan = the deferred Phase 7, scoped to the data-integrity failures now in production.
- **Git**: orchestrator scaffolding landed in `363379c`; lead-ownership rules in `27442c4`; but the "single call source" + locks + state-machine enforcement never followed. Delete/seed churn predates and was never reconciled.
