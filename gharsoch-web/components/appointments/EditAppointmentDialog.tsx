'use client'

import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { toast } from 'sonner'
import type { AppointmentDetail } from '@/lib/services/appointmentService'

function toIstDate(iso: string) {
  const d = new Date(iso)
  // Format as YYYY-MM-DD in IST
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

function toIstTime(iso: string) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso))
}

export function EditAppointmentDialog({
  open,
  appointment,
  onCancel,
  onSaved,
}: {
  open: boolean
  appointment: AppointmentDetail
  onCancel: () => void
  onSaved: () => void
}) {
  const [scheduledDate, setScheduledDate] = useState(toIstDate(appointment.scheduled_at))
  const [scheduledTime, setScheduledTime] = useState(toIstTime(appointment.scheduled_at))
  const [notes, setNotes] = useState(appointment.notes || '')
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      // Combine date + time as IST string — the API will append +05:30
      const scheduledAt = `${scheduledDate}T${scheduledTime}`
      const res = await fetch('/api/appointments', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          _id: appointment._id,
          scheduled_at: scheduledAt,
          notes,
          status: 'rescheduled',
        }),
      })
      const data = await res.json()
      if (data.success) {
        toast.success('Appointment rescheduled. Calendar synced.')
        onSaved()
      } else {
        toast.error(data.error || 'Update failed')
      }
    } catch {
      toast.error('Network error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reschedule Appointment</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <Label>Lead</Label>
            <div className="text-sm font-medium text-muted-foreground">
              {appointment.lead_name || 'Unknown'}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="edit-date">Date</Label>
              <Input
                id="edit-date"
                type="date"
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-time">Time (IST)</Label>
              <Input
                id="edit-time"
                type="time"
                value={scheduledTime}
                onChange={(e) => setScheduledTime(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="edit-notes">Notes</Label>
            <Textarea
              id="edit-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save & Sync Calendar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
