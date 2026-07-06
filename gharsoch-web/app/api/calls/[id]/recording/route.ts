/**
 * GET /api/calls/[id]/recording — stream-safe playback redirect.
 *
 * The recordings container is private; this route authenticates the session,
 * then 302s to a 15-minute read-only SAS URL for the call's recording blob.
 */

import { NextRequest, NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { authErrorResponse, requireSession } from '@/lib/auth'
import { getCollection } from '@/lib/mongodb'
import { parseAzureConnectionString } from '@/lib/voiceRecording'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireSession()
    const asDownload = req.nextUrl.searchParams.get('download') === '1'

    const { id } = params
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid call ID' }, { status: 400 })
    }

    const calls = await getCollection('calls')
    const call = await calls.findOne({ _id: new ObjectId(id) })
    if (!call) {
      return NextResponse.json({ success: false, error: 'Call not found' }, { status: 404 })
    }

    // Legacy Vapi-era calls stored a full external URL — just forward to it.
    const stored = String(call.recording_url || '')
    if (/^https?:\/\//i.test(stored)) {
      return NextResponse.redirect(stored)
    }

    const blobPath = String(call.recording_blob || '')
    if (!blobPath) {
      return NextResponse.json({ success: false, error: 'No recording for this call' }, { status: 404 })
    }

    const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING || ''
    const azure = parseAzureConnectionString(connectionString)
    if (!azure) {
      return NextResponse.json(
        { success: false, error: 'Azure storage not configured — recording unavailable' },
        { status: 503 }
      )
    }

    const {
      BlobSASPermissions,
      StorageSharedKeyCredential,
      generateBlobSASQueryParameters,
    } = require('@azure/storage-blob')

    const containerName = String(call.recording_container || process.env.AZURE_RECORDINGS_CONTAINER || 'call-recordings')
    const credential = new StorageSharedKeyCredential(azure.accountName, azure.accountKey)

    // Confirm the blob actually landed before handing back a URL. Egress uploads
    // are reliable but not instantaneous; a HEAD here means a genuinely-absent
    // recording returns an honest 404 instead of a broken <audio>/redirect.
    const { BlobServiceClient } = require('@azure/storage-blob')
    const blobClient = new BlobServiceClient(
      `https://${azure.accountName}.blob.core.windows.net`,
      credential
    )
      .getContainerClient(containerName)
      .getBlobClient(blobPath)

    let blobExists = false
    try {
      blobExists = await blobClient.exists()
    } catch {
      blobExists = false
    }
    if (!blobExists) {
      return NextResponse.json(
        { success: false, error: 'Recording is still finalizing or is unavailable', code: 'RECORDING_NOT_READY' },
        { status: 404 }
      )
    }

    // Self-heal: recording_status is set to "recording" at egress start and only
    // the graceful hangup path flips it to "completed". A blob that exists means
    // the recording is done — reconcile the stale status lazily on first view so
    // TRAI audit data is accurate even for calls that ended abruptly.
    if (call.recording_status !== 'completed') {
      try {
        await calls.updateOne(
          { _id: call._id },
          { $set: { recording_status: 'completed', updated_at: new Date() } }
        )
      } catch {
        // best-effort — never block playback on a status write
      }
    }

    // ?download=1 → SAS content-disposition override so the browser saves the file
    // (named after lead + date) instead of streaming it into the audio player.
    const dateTag = call.created_at ? new Date(call.created_at).toISOString().slice(0, 10) : 'call'
    const safeLead = String(call.lead_name || 'call').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40)
    const ext = (blobPath.match(/\.([a-z0-9]+)$/i)?.[1] || 'mp4').toLowerCase()
    const sas = generateBlobSASQueryParameters(
      {
        containerName,
        blobName: blobPath,
        permissions: BlobSASPermissions.parse('r'),
        startsOn: new Date(Date.now() - 5 * 60 * 1000),
        expiresOn: new Date(Date.now() + 15 * 60 * 1000),
        ...(asDownload
          ? { contentDisposition: `attachment; filename="${safeLead}_${dateTag}.${ext}"` }
          : {}),
      },
      credential
    ).toString()

    const url = `https://${azure.accountName}.blob.core.windows.net/${containerName}/${encodeURIComponent(blobPath)}?${sas}`
    return NextResponse.redirect(url)
  } catch (error) {
    const authResponse = authErrorResponse(error)
    if (authResponse) return authResponse
    console.error('[API/Calls/Recording] Error:', error)
    return NextResponse.json({ success: false, error: (error as Error).message }, { status: 500 })
  }
}
