'use client'

import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import type { SerializedLead } from '@/lib/services/leadService'

interface ProfileTabProps {
  lead: SerializedLead
  onUpdate: (patch: Partial<SerializedLead>) => Promise<void>
}

export function ProfileTab({ lead, onUpdate }: ProfileTabProps) {
  const [saving, setSaving] = useState(false)
  
  // Local state for edits
  const [formData, setFormData] = useState({
    name: lead.name || '',
    email: lead.email || '',
    budget_range: lead.budget_range || '',
    location_pref: lead.location_pref || '',
    property_type: lead.property_type || '',
    notes: lead.notes || ''
  })
  
  const [dncConfirmOpen, setDncConfirmOpen] = useState(false)
  const isDnc = lead.dnd_status || lead.dnc_flag

  const handleSave = async () => {
    setSaving(true)
    await onUpdate(formData)
    setSaving(false)
  }

  const toggleDNC = async () => {
    // If currently DNC, turning it off doesn't require confirmation
    if (isDnc) {
      await onUpdate({ dnd_status: false })
    } else {
      // Trying to turn it on, ask confirmation
      setDncConfirmOpen(true)
    }
  }

  const confirmDNC = async () => {
    setDncConfirmOpen(false)
    await onUpdate({ dnd_status: true })
  }

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-x-8 gap-y-6">
        <div className="space-y-2">
          <Label>Name</Label>
          <Input 
            value={formData.name} 
            onChange={(e) => setFormData(f => ({ ...f, name: e.target.value }))}
          />
        </div>
        <div className="space-y-2">
          <Label>Email</Label>
          <Input 
            value={formData.email} 
            onChange={(e) => setFormData(f => ({ ...f, email: e.target.value }))}
          />
        </div>
        
        <div className="space-y-2">
          <Label>Budget Range</Label>
          <Input 
            value={formData.budget_range} 
            onChange={(e) => setFormData(f => ({ ...f, budget_range: e.target.value }))}
            placeholder="e.g. 1-1.5 Cr"
          />
        </div>
        <div className="space-y-2">
          <Label>Location Preference</Label>
          <Input 
            value={formData.location_pref} 
            onChange={(e) => setFormData(f => ({ ...f, location_pref: e.target.value }))}
          />
        </div>

        <div className="space-y-2">
          <Label>Property Type</Label>
          <Input 
            value={formData.property_type} 
            onChange={(e) => setFormData(f => ({ ...f, property_type: e.target.value }))}
            placeholder="e.g. 3BHK"
          />
        </div>
        <div className="space-y-2">
          <Label>Lead Source</Label>
          <Input value={lead.source || lead.lead_source || 'Unknown'} disabled className="bg-muted/50" />
        </div>
      </div>

      <div className="space-y-2">
        <Label>Notes</Label>
        <Textarea 
          value={formData.notes} 
          onChange={(e) => setFormData(f => ({ ...f, notes: e.target.value }))}
          placeholder="General notes about this lead..."
          rows={4}
        />
      </div>

      <div className="flex items-center justify-between border-t pt-6">
        <div className="flex items-center space-x-4">
          <Button onClick={handleSave} disabled={saving}>
            {saving ? 'Saving...' : 'Save Changes'}
          </Button>
        </div>

        <div className="flex items-center space-x-3 bg-destructive/5 px-4 py-3 rounded-lg border border-destructive/20">
          <div className="space-y-0.5">
            <Label className="text-destructive font-medium">Do Not Call (DNC)</Label>
            <p className="text-xs text-muted-foreground">Stop all outbound communications.</p>
          </div>
          <Switch 
            checked={isDnc}
            onCheckedChange={toggleDNC}
          />
        </div>
      </div>

      <ConfirmDialog
        open={dncConfirmOpen}
        onOpenChange={setDncConfirmOpen}
        title="Confirm DNC?"
        description="This will stop all outbound calls for this customer. Are you sure you want to mark them as Do Not Call?"
        confirmLabel="Yes, Mark DNC"
        onConfirm={confirmDNC}
      />
    </div>
  )
}
