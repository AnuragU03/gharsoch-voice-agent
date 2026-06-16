/**
 * instrumentation.ts — Next.js server startup hook.
 *
 * Runs once when the server process starts (both dev + production).
 * Seeds the two demo warm leads and auto-triggers voice calls so the
 * demo is live as soon as the server is ready.
 *
 * Calls the DB and voiceRuntime directly (no HTTP self-call) so it
 * works reliably before the HTTP server accepts connections.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return

  // Small delay to let module graph settle
  await new Promise((r) => setTimeout(r, 3000))

  try {
    // Dynamically import to avoid edge-runtime bundling issues
    const { runDemoAutoCall } = await import('@/lib/demo/autoCall')
    await runDemoAutoCall()
  } catch (err: any) {
    // Non-fatal — app still starts even if demo seed fails
    console.warn('[startup] Demo auto-call threw (non-fatal):', err.message)
  }
}
