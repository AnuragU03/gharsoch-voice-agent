/**
 * lib/voiceRecording.ts — LiveKit call recording → Azure Blob Storage.
 *
 * Restores the Vapi-era `recording_url` feature for the self-owned LiveKit
 * runtime. Vapi hosted recordings itself and we only stored a URL; with
 * LiveKit we own storage, so a server-side audio-only Room Composite Egress
 * writes an MP4/AAC file straight into Azure Blob (no media ever passes through
 * the Next.js process).
 *
 * Format note: we record MP4 (AAC), NOT OGG. OGG/Opus is unplayable in Safari
 * and every iOS browser, which surfaced in UAT as "recording not available"
 * even though the blob uploaded fine. MP4/AAC plays in Safari, iOS, Chrome,
 * Edge, Firefox and VLC — one universally-retrievable file for TRAI.
 *
 * Gating (graceful no-op, same philosophy as lib/azureBlob.ts local mode):
 *  - AZURE_STORAGE_CONNECTION_STRING absent → recording disabled
 *  - VOICE_RECORDING=off                    → recording disabled
 * LiveKit file egress REQUIRES customer cloud storage, so there is no
 * local-filesystem fallback for recordings — calls simply aren't recorded
 * until the Azure account lands.
 *
 * Playback: the blob container stays private; the call doc's recording_url
 * points at /api/calls/{id}/recording which 302s to a short-lived SAS URL.
 */

import {
  AzureBlobUpload,
  EgressClient,
  EncodedFileOutput,
  EncodedFileType,
} from 'livekit-server-sdk'
import { getCollection } from '@/lib/mongodb'

const LIVEKIT_URL = process.env.LIVEKIT_URL || ''
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || ''
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || ''
const CONNECTION_STRING = process.env.AZURE_STORAGE_CONNECTION_STRING || ''
const RECORDINGS_CONTAINER = process.env.AZURE_RECORDINGS_CONTAINER || 'call-recordings'

export function parseAzureConnectionString(cs: string): { accountName: string; accountKey: string } | null {
  const accountName = /AccountName=([^;]+)/i.exec(cs)?.[1]
  const accountKey = /AccountKey=([^;]+)/i.exec(cs)?.[1]
  if (!accountName || !accountKey) return null
  return { accountName, accountKey }
}

export function isRecordingEnabled(): boolean {
  if ((process.env.VOICE_RECORDING || '').toLowerCase() === 'off') return false
  if (!CONNECTION_STRING || !parseAzureConnectionString(CONNECTION_STRING)) return false
  return Boolean(LIVEKIT_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET)
}

function normalizeLiveKitHost(url: string) {
  return url
    .replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://')
    .replace(/\/$/, '')
}

/**
 * Start an audio-only room-composite egress for the call's room.
 * Fire-and-forget from voiceRuntime: a recording failure must never block the dial.
 * The egress ends automatically when the room closes (agent hangup deletes the room).
 */
export async function startCallRecording(roomName: string, callDocId: string): Promise<void> {
  if (!isRecordingEnabled()) return

  const azure = parseAzureConnectionString(CONNECTION_STRING)!
  // MP4/AAC (not OGG) so the file plays in Safari + iOS as well as Chrome/Edge/Firefox.
  const blobPath = `${roomName}.mp4`

  try {
    const egressClient = new EgressClient(normalizeLiveKitHost(LIVEKIT_URL), LIVEKIT_API_KEY, LIVEKIT_API_SECRET)

    const fileOutput = new EncodedFileOutput({
      fileType: EncodedFileType.MP4,
      filepath: blobPath,
      output: {
        case: 'azure',
        value: new AzureBlobUpload({
          accountName: azure.accountName,
          accountKey: azure.accountKey,
          containerName: RECORDINGS_CONTAINER,
        }),
      },
    })

    const info = await egressClient.startRoomCompositeEgress(roomName, { file: fileOutput }, { audioOnly: true })

    const calls = await getCollection('calls')
    await calls.updateOne(
      { room_name: roomName },
      {
        $set: {
          egress_id: info.egressId,
          recording_blob: blobPath,
          recording_container: RECORDINGS_CONTAINER,
          // App-relative playback URL — resolves to a short-lived SAS redirect.
          recording_url: `/api/calls/${callDocId}/recording`,
          recording_status: 'recording',
          updated_at: new Date(),
        },
      }
    )

    console.log(`[voiceRecording] Egress ${info.egressId} recording ${roomName} → ${RECORDINGS_CONTAINER}/${blobPath}`)
  } catch (err) {
    console.error(`[voiceRecording] Failed to start egress for ${roomName}:`, err instanceof Error ? err.message : err)
    try {
      const calls = await getCollection('calls')
      await calls.updateOne(
        { room_name: roomName },
        { $set: { recording_status: 'failed', updated_at: new Date() } }
      )
    } catch {
      // best-effort status update only
    }
  }
}

/**
 * Explicitly stop the call's egress and mark the recording finalized.
 *
 * Egress auto-stops when the room closes, so the blob lands either way — but on
 * the graceful hangup path we stop it deterministically (faster finalization)
 * and, more importantly, flip recording_status off the "recording" state it
 * would otherwise be stuck in forever. Fully best-effort: never throws, never
 * blocks the hangup.
 */
export async function stopCallRecording(roomName: string): Promise<void> {
  if (!isRecordingEnabled()) return
  try {
    const calls = await getCollection('calls')
    const call = await calls.findOne(
      { room_name: roomName, egress_id: { $exists: true } },
      { projection: { egress_id: 1, recording_status: 1 } }
    )
    if (!call?.egress_id) return

    const egressClient = new EgressClient(normalizeLiveKitHost(LIVEKIT_URL), LIVEKIT_API_KEY, LIVEKIT_API_SECRET)
    try {
      await egressClient.stopEgress(String(call.egress_id))
    } catch {
      // egress may already have stopped on room close — that's fine
    }

    await calls.updateOne(
      { room_name: roomName },
      { $set: { recording_status: 'completed', updated_at: new Date() } }
    )
  } catch (err) {
    console.error(`[voiceRecording] stopCallRecording best-effort failed for ${roomName}:`, err instanceof Error ? err.message : err)
  }
}
