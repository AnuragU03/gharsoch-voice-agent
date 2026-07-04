/**
 * instrumentation.node.ts — Node.js-only startup logic.
 *
 * Warms the DB connection for a fast first page load, and starts the automatic
 * stale-call reaper so stuck "in-progress" calls self-heal on a schedule —
 * without anyone having to open Call Logs to trigger it.
 */
import clientPromise from './lib/mongodb'

// The web app runs as a long-lived Azure App Service process, so a timer here
// runs for the life of the process (and re-arms on every restart via onStart).
const REAPER_INTERVAL_MS = parseInt(process.env.REAPER_INTERVAL_MS || '180000', 10) // 3 min
let reaperTimer: ReturnType<typeof setInterval> | null = null

export async function onStart() {
  if (!process.env.DATABASE_URL) return

  // Warm the MongoDB connection pool so first page load is fast
  try {
    const client = await clientPromise
    await client.db(process.env.MONGODB_DB || 'gharsoch').command({ ping: 1 })
    console.log('[startup] ✓ MongoDB connection warm.')
  } catch (err: any) {
    console.warn('[startup] MongoDB warm-up failed (non-fatal):', err.message)
  }

  // Automatic self-heal: reap calls that have gone silent (worker died mid-call)
  // every few minutes, so no manual Call Logs visit is needed. Guarded against
  // double-registration if onStart runs more than once.
  if (!reaperTimer) {
    const runReaper = async () => {
      try {
        const { reapStaleCalls } = await import('./lib/voiceRuntime')
        await reapStaleCalls()
      } catch (err: any) {
        console.warn('[startup] scheduled reaper failed (non-fatal):', err.message)
      }
    }
    reaperTimer = setInterval(runReaper, REAPER_INTERVAL_MS)
    if (typeof reaperTimer.unref === 'function') reaperTimer.unref() // don't hold the process open
    console.log(`[startup] ✓ Automatic stale-call reaper armed (every ${Math.round(REAPER_INTERVAL_MS / 1000)}s).`)
    void runReaper() // one immediate pass on boot
  }
}
