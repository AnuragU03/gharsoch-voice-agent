/**
 * lib/istTime.ts — correct IST (Asia/Kolkata, UTC+5:30) date helpers.
 *
 * The app runs on a UTC server (Azure containers). `new Date().getHours()` /
 * `getDay()` / `setHours()` therefore reflect UTC, which is off by 5.5h from the
 * IST day shown to users — wrong near the IST midnight boundary. These helpers
 * compute IST-correct windows/instants regardless of server timezone. India has
 * no DST, so the fixed +5:30 offset is exact.
 */

export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000

/** Y-M-D parts of the IST calendar day containing instant `d`. */
export function istDateParts(d: Date = new Date()): { y: number; m: number; day: number } {
  const ist = new Date(d.getTime() + IST_OFFSET_MS)
  return { y: ist.getUTCFullYear(), m: ist.getUTCMonth(), day: ist.getUTCDate() }
}

/** Weekday index (0=Sun..6=Sat) in IST. */
export function istWeekday(d: Date = new Date()): number {
  return new Date(d.getTime() + IST_OFFSET_MS).getUTCDay()
}

/** [start, end) UTC instants bounding the IST calendar day containing `d`. */
export function istDayWindow(d: Date = new Date()): { start: Date; end: Date } {
  const { y, m, day } = istDateParts(d)
  const start = new Date(Date.UTC(y, m, day) - IST_OFFSET_MS) // IST 00:00
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000)
  return { start, end }
}

/**
 * The UTC instant for `hour:minute` IST on the IST day containing `from`.
 * If that instant is already past `from`, rolls to the next day (next occurrence).
 */
export function nextIstTime(hour: number, minute = 0, from: Date = new Date()): Date {
  const { y, m, day } = istDateParts(from)
  let t = new Date(Date.UTC(y, m, day, hour, minute) - IST_OFFSET_MS)
  if (t <= from) t = new Date(t.getTime() + 24 * 60 * 60 * 1000)
  return t
}
