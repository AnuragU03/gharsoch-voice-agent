'use client'

import { useState, useMemo, useCallback } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { LeadsTable } from './LeadsTable'
import { LeadsSearch } from './LeadsSearch'
import { LeadsFilterBar, type LeadsFilters } from './LeadsFilterBar'
import { LeadsViewToggle } from './LeadsViewToggle'
import { useLeadsViewPreference } from '@/hooks/useLeadsViewPreference'
import { LeadPipelineSection } from '@/app/sections/LeadPipelineSection'
import { LeadDetailsSheet } from '@/components/LeadDetailsSheet'
import type { LeadPipelineStage, LeadPipelineStats, SerializedLead } from '@/lib/services/leadService'

type Props = {
  allLeads: SerializedLead[]
  initialColumns: Record<LeadPipelineStage, SerializedLead[]>
  stats: LeadPipelineStats
}

export function LeadsWorkspace({ allLeads, initialColumns, stats }: Props) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [view, setView] = useLeadsViewPreference()

  // Parse search + filters from URL
  const search = searchParams.get('q') ?? ''
  const filters: LeadsFilters = useMemo(() => {
    const parseArr = (key: string): string[] => {
      const v = searchParams.get(key)
      return v ? v.split(',').filter(Boolean) : []
    }
    const dndRaw = searchParams.get('dnd')
    const dnd: 'all' | 'hide' | 'only' =
      dndRaw === 'hide' || dndRaw === 'only' ? dndRaw : 'all'
    return {
      status: parseArr('status'),
      cities: parseArr('cities'),
      propertyTypes: parseArr('types'),
      sources: parseArr('sources'),
      dnd,
    }
  }, [searchParams])

  // URL update helper
  const updateUrl = useCallback(
    (newSearch: string, newFilters: LeadsFilters) => {
      const params = new URLSearchParams()
      if (newSearch) params.set('q', newSearch)
      if (newFilters.status.length) params.set('status', newFilters.status.join(','))
      if (newFilters.cities.length) params.set('cities', newFilters.cities.join(','))
      if (newFilters.propertyTypes.length) params.set('types', newFilters.propertyTypes.join(','))
      if (newFilters.sources.length) params.set('sources', newFilters.sources.join(','))
      if (newFilters.dnd !== 'all') params.set('dnd', newFilters.dnd)
      const qs = params.toString()
      router.replace(qs ? `/admin/leads?${qs}` : '/admin/leads', { scroll: false })
    },
    [router]
  )

  const handleSearchChange = useCallback(
    (q: string) => {
      updateUrl(q, filters)
    },
    [updateUrl, filters]
  )

  const handleFiltersChange = useCallback(
    (f: LeadsFilters) => {
      updateUrl(search, f)
    },
    [updateUrl, search]
  )

  // Compute available filter values from all leads
  const availableCities = useMemo(() => {
    const set = new Set<string>()
    allLeads.forEach((l) => {
      const c = (l.place || l.location_pref || '').trim()
      if (c) set.add(c)
    })
    return Array.from(set).sort()
  }, [allLeads])

  const availablePropertyTypes = useMemo(() => {
    const set = new Set<string>()
    allLeads.forEach((l) => {
      if (l.property_type) set.add(l.property_type)
    })
    return Array.from(set).sort()
  }, [allLeads])

  const availableSources = useMemo(() => {
    const set = new Set<string>()
    allLeads.forEach((l) => {
      if (l.source) set.add(l.source)
    })
    return Array.from(set).sort()
  }, [allLeads])

  // Apply filter + search
  const filteredLeads = useMemo(() => {
    let result = allLeads

    // Status filter
    if (filters.status.length) {
      result = result.filter((l) => filters.status.includes(l.status))
    }
    // City filter
    if (filters.cities.length) {
      result = result.filter((l) => {
        const c = (l.place || l.location_pref || '').trim()
        return filters.cities.includes(c)
      })
    }
    // Property type
    if (filters.propertyTypes.length) {
      result = result.filter((l) => filters.propertyTypes.includes(l.property_type))
    }
    // Source
    if (filters.sources.length) {
      result = result.filter((l) => filters.sources.includes(l.source))
    }
    // DND
    if (filters.dnd === 'hide') result = result.filter((l) => !l.dnd_status)
    if (filters.dnd === 'only') result = result.filter((l) => l.dnd_status)

    // Search (across name, phone, email, place)
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      result = result.filter((l) => {
        const haystack = [l.name, l.phone, l.email, l.place, l.location_pref]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return haystack.includes(q)
      })
    }

    return result
  }, [allLeads, filters, search])

  // Selected lead for details sheet
  const [selectedLead, setSelectedLead] = useState<SerializedLead | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)

  function handleRowClick(lead: SerializedLead) {
    setSelectedLead(lead)
    setSheetOpen(true)
  }

  return (
    <div className="space-y-3">
      {/* Top bar: search + view toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <LeadsSearch value={search} onChange={handleSearchChange} />
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {filteredLeads.length} {filteredLeads.length === 1 ? 'lead' : 'leads'}
            {filteredLeads.length !== allLeads.length && ` of ${allLeads.length}`}
          </span>
          <LeadsViewToggle value={view} onChange={setView} />
        </div>
      </div>

      {/* Filter bar */}
      <LeadsFilterBar
        filters={filters}
        onChange={handleFiltersChange}
        availableCities={availableCities}
        availablePropertyTypes={availablePropertyTypes}
        availableSources={availableSources}
      />

      {/* Active view */}
      {view === 'table' && <LeadsTable leads={filteredLeads} onRowClick={handleRowClick} />}
      {view === 'grid' && (
        <div className="rounded-md border border-border bg-card p-12 text-center">
          <p className="text-sm text-muted-foreground">
            Grid view coming in next commit.
          </p>
        </div>
      )}
      {view === 'kanban' && (
        <LeadPipelineSection initialColumns={initialColumns} stats={stats} />
      )}

      {/* Lead details sheet */}
      <LeadDetailsSheet
        lead={selectedLead}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
      />
    </div>
  )
}
