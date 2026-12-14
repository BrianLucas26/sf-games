import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import type { RegionRow } from '@/types/geo'
import type { HideAndSeekGameSize, RegionSetKey } from '../types'
import { REGION_SETS_BY_SIZE } from '../types'

// map_region_sets slugs: SF's neighborhoods (0009, the set Turf War plays on)
// and supervisor districts (0036) for a small game, the Bay Area's counties
// (0040) and cities (0041) for a large one.
const REGION_SET_SLUGS: Record<RegionSetKey, string> = {
  neighborhoods: 'sf-neighborhoods',
  districts: 'sf-supervisor-districts',
  counties: 'bay-area-counties',
  cities: 'bay-area-cities',
}

async function loadRegionSet(slug: string): Promise<RegionRow[]> {
  const { data } = await supabase
    .from('map_regions')
    .select('id, region_set_id, slug, name, geometry, centroid_lat, centroid_lng, created_at, map_region_sets!inner(slug)')
    .eq('map_region_sets.slug', slug)
    .order('name')
  return (data ?? []) as unknown as RegionRow[]
}

export type RegionSets = Record<RegionSetKey, RegionRow[]>
const EMPTY_REGION_SETS: RegionSets = { neighborhoods: [], districts: [], counties: [], cities: [] }

// Static reference data -- loaded once per board, no realtime needed.
// Only fetches the two sets relevant to the current game size.
export function useRegionSets(gameSize: HideAndSeekGameSize | null): RegionSets {
  const [regions, setRegions] = useState<RegionSets>(EMPTY_REGION_SETS)

  useEffect(() => {
    if (gameSize === null) return
    let cancelled = false
    const sets = REGION_SETS_BY_SIZE[gameSize]
    Promise.all(sets.map((set) => loadRegionSet(REGION_SET_SLUGS[set]))).then((results) => {
      if (!cancelled) {
        // Every key stays present (empty for the other size's sets) -- the map reads all four.
        setRegions({ ...EMPTY_REGION_SETS, ...Object.fromEntries(sets.map((set, i) => [set, results[i]])) })
      }
    })
    return () => {
      cancelled = true
    }
  }, [gameSize])

  return regions
}
