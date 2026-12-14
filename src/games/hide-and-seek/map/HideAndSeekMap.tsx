import { useEffect, useMemo, useRef, useState } from 'react'
import mapboxgl, { type ExpressionSpecification } from 'mapbox-gl'
import 'mapbox-gl/dist/mapbox-gl.css'
import type { RegionRow } from '@/types/geo'
import type { HideAndSeekGameSize, HideAndSeekMapMarkRow, LngLat, MarkData, RegionSetKey } from '../types'
import { circleRing, markToFeatures } from './geometry'
import { REGION_SET_COLORS } from './style'

const mapboxToken = import.meta.env.VITE_MAPBOX_TOKEN
if (mapboxToken) {
  mapboxgl.accessToken = mapboxToken
}

const REGION_SETS: RegionSetKey[] = ['neighborhoods', 'districts', 'counties', 'cities']
// The bigger division of each size: thicker outline, bigger labels.
const MAJOR_REGION_SETS = new Set<RegionSetKey>(['districts', 'counties'])
// Where the map opens: San Francisco for a small game, the BART + Caltrain Bay Area for a large one.
const MAP_VIEW: Record<HideAndSeekGameSize, { center: LngLat; zoom: number }> = {
  small: { center: [-122.4394, 37.7599], zoom: 11.3 },
  large: { center: [-122.1, 37.55], zoom: 8.8 },
}

const MARK_COLOR = '#f5c542'
const DRAFT_COLOR = '#d97757'
const ZONE_COLORS: Record<MapZone['kind'], string> = { hiding: '#4ade80', exclusion: '#f87171' }
const LABEL_FONT = ['DIN Pro Medium', 'Arial Unicode MS Regular']
// Ask-point labels are few and matter more than any street or region name,
// so they never lose Mapbox's label collision.
const ALWAYS_SHOW = { 'text-allow-overlap': true, 'text-ignore-placement': true } as const
// A drag has to move this many screen pixels before the pen adds a point --
// keeps freehand strokes from ballooning into thousands of near-duplicates.
const PEN_MIN_STEP_PX = 4

export interface AskPoint {
  id: string
  at: LngLat
  label: string
}

// Circles drawn under the markup: the hiders' own hiding zone (hiders only)
// and Plagued Word's no-ask circles (seekers).
export interface MapZone {
  center: LngLat
  radiusKm: number
  kind: 'hiding' | 'exclusion'
}

export interface HideAndSeekMapProps {
  // Every region set's regions (sets this game size doesn't use are empty arrays).
  regions: Record<RegionSetKey, RegionRow[]>
  // The region sets drawn right now (outline, labels, tappable fill).
  visibleSets: RegionSetKey[]
  marks: HideAndSeekMapMarkRow[]
  // Regions picked with the cross-out tool but not saved yet.
  selectedRegionIds?: string[]
  draft?: MarkData | null
  // The game's size, which picks where the map opens (SF vs Bay Area).
  gameSize: HideAndSeekGameSize
  // Tapped points of an in-progress shape, drawn as dots.
  draftPoints?: LngLat[]
  askPoints?: AskPoint[]
  zones?: MapZone[]
  // While true, one-finger / mouse drags draw a stroke instead of panning.
  penActive?: boolean
  onMapClick?: (at: LngLat, hit: Partial<Record<RegionSetKey, RegionRow>>) => void
  onStroke?: (points: LngLat[]) => void
  className?: string
}

function regionFeatures(regions: RegionRow[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: regions.map((region) => ({
      type: 'Feature',
      geometry: region.geometry,
      properties: { regionId: region.id, name: region.name },
    })),
  }
}

function regionLabels(regions: RegionRow[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: regions.map((region) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [region.centroid_lng, region.centroid_lat] },
      properties: { name: region.name },
    })),
  }
}

function collection(features: GeoJSON.Feature[]): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features }
}

function setData(map: mapboxgl.Map, sourceId: string, data: GeoJSON.FeatureCollection) {
  const source = map.getSource(sourceId) as mapboxgl.GeoJSONSource | undefined
  source?.setData(data)
}

const EMPTY = collection([])
const NO_POINTS: LngLat[] = []
const NO_IDS: string[] = []
const NO_ZONES: MapZone[] = []

function zoneFeatures(zones: MapZone[]): GeoJSON.FeatureCollection {
  return collection(
    zones.flatMap((zone): GeoJSON.Feature[] => {
      const ring = circleRing(zone.center, zone.radiusKm)
      const properties = { kind: zone.kind }
      return [
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...ring].reverse()] }, properties },
        { type: 'Feature', geometry: { type: 'LineString', coordinates: ring }, properties },
      ]
    }),
  )
}

const ZONE_COLOR_EXPR: ExpressionSpecification = [
  'match',
  ['get', 'kind'],
  'hiding',
  ZONE_COLORS.hiding,
  ZONE_COLORS.exclusion,
]

// Selected (cross-out tool) and crossed-out regions stay tinted even while
// their overlay is hidden; only the faint base tint follows the Show toggle.
function regionFillOpacity(overlayVisible: boolean): ExpressionSpecification {
  return [
    'case',
    ['boolean', ['feature-state', 'selected'], false],
    0.45,
    ['boolean', ['feature-state', 'excluded'], false],
    0.55,
    overlayVisible ? 0.04 : 0,
  ]
}

// Hide and Seek's map: toggleable neighborhood/district overlays, the
// seekers' shared markup (shaded half-planes and circles, freehand strokes,
// crossed-out regions), and where each question was asked from.
// Separate from the shared RegionMap (src/lib/map/RegionMap.tsx) because
// this one is a drawing surface over several independent layers rather than
// a single "color each region" choropleth -- it borrows the same conventions
// (token setup, dark style, promoteId for feature-state).
export function HideAndSeekMap({
  regions,
  visibleSets,
  marks,
  selectedRegionIds = NO_IDS,
  draft = null,
  draftPoints = NO_POINTS,
  askPoints = [],
  zones = NO_ZONES,
  penActive = false,
  gameSize,
  onMapClick,
  onStroke,
  className,
}: HideAndSeekMapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<mapboxgl.Map | null>(null)
  const [mapLoaded, setMapLoaded] = useState(false)

  // Mapbox handlers are bound once at load; refs let them always see the
  // latest props without tearing the map down (same approach as RegionMap).
  const regionsRef = useRef(regions)
  regionsRef.current = regions
  const visibleRef = useRef(visibleSets)
  visibleRef.current = visibleSets
  const onMapClickRef = useRef(onMapClick)
  onMapClickRef.current = onMapClick
  const onStrokeRef = useRef(onStroke)
  onStrokeRef.current = onStroke
  const penActiveRef = useRef(penActive)
  penActiveRef.current = penActive
  const initialViewRef = useRef(MAP_VIEW[gameSize])

  useEffect(() => {
    if (!containerRef.current || !mapboxToken) return

    const map = new mapboxgl.Map({
      container: containerRef.current,
      style: 'mapbox://styles/mapbox/dark-v11',
      center: initialViewRef.current.center,
      zoom: initialViewRef.current.zoom,
    })
    mapRef.current = map

    map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'top-right')
    map.addControl(
      new mapboxgl.GeolocateControl({
        positionOptions: { enableHighAccuracy: true },
        trackUserLocation: true,
        showUserHeading: true,
      }),
      'top-right',
    )

    map.on('load', () => {
      for (const set of REGION_SETS) {
        const color = REGION_SET_COLORS[set]
        // promoteId: region ids are UUID strings, which feature-state can't
        // key on reliably without it -- see RegionMap for the full story.
        map.addSource(set, { type: 'geojson', data: EMPTY, promoteId: 'regionId' })
        map.addSource(`${set}-labels`, { type: 'geojson', data: EMPTY })
        map.addLayer({
          id: `${set}-fill`,
          type: 'fill',
          source: set,
          paint: {
            'fill-color': [
              'case',
              ['boolean', ['feature-state', 'selected'], false],
              DRAFT_COLOR,
              ['boolean', ['feature-state', 'excluded'], false],
              '#000000',
              color,
            ],
            'fill-opacity': regionFillOpacity(false),
          },
        })
      }

      map.addSource('marks', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'marks-shade',
        type: 'fill',
        source: 'marks',
        filter: ['==', ['get', 'role'], 'shade'],
        paint: { 'fill-color': '#000000', 'fill-opacity': 0.55 },
      })

      for (const set of REGION_SETS) {
        map.addLayer({
          id: `${set}-outline`,
          type: 'line',
          source: set,
          layout: { visibility: 'none' },
          paint: { 'line-color': REGION_SET_COLORS[set], 'line-width': MAJOR_REGION_SETS.has(set) ? 2 : 1, 'line-opacity': 0.85 },
        })
      }

      map.addLayer({
        id: 'marks-line',
        type: 'line',
        source: 'marks',
        filter: ['==', ['get', 'role'], 'line'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': MARK_COLOR, 'line-width': 2.5 },
      })

      map.addSource('zones', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'zones-fill',
        type: 'fill',
        source: 'zones',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': ZONE_COLOR_EXPR, 'fill-opacity': 0.12 },
      })
      map.addLayer({
        id: 'zones-line',
        type: 'line',
        source: 'zones',
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': ZONE_COLOR_EXPR, 'line-width': 2, 'line-dasharray': [3, 2] },
      })

      map.addSource('draft', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'draft-shade',
        type: 'fill',
        source: 'draft',
        filter: ['==', ['get', 'role'], 'shade'],
        paint: { 'fill-color': DRAFT_COLOR, 'fill-opacity': 0.25 },
      })
      map.addLayer({
        id: 'draft-line',
        type: 'line',
        source: 'draft',
        filter: ['==', ['get', 'role'], 'line'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': DRAFT_COLOR, 'line-width': 2.5, 'line-dasharray': [2, 1.5] },
      })
      map.addLayer({
        id: 'draft-point',
        type: 'circle',
        source: 'draft',
        filter: ['==', ['get', 'role'], 'point'],
        paint: { 'circle-radius': 7, 'circle-color': DRAFT_COLOR, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 },
      })

      map.addSource('ask-points', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'ask-points',
        type: 'circle',
        source: 'ask-points',
        paint: { 'circle-radius': 6, 'circle-color': '#ffffff', 'circle-stroke-color': DRAFT_COLOR, 'circle-stroke-width': 2 },
      })
      map.addLayer({
        id: 'ask-points-label',
        type: 'symbol',
        source: 'ask-points',
        layout: { ...ALWAYS_SHOW, 'text-field': ['get', 'label'], 'text-font': LABEL_FONT, 'text-size': 11, 'text-offset': [0, 1.2] },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.5 },
      })

      for (const set of REGION_SETS) {
        map.addLayer({
          id: `${set}-label`,
          type: 'symbol',
          source: `${set}-labels`,
          layout: {
            visibility: 'none',
            'text-field': ['get', 'name'],
            'text-font': LABEL_FONT,
            'text-size': MAJOR_REGION_SETS.has(set) ? 13 : 10,
          },
          paint: { 'text-color': REGION_SET_COLORS[set], 'text-halo-color': '#000000', 'text-halo-width': 1.2 },
        })
      }

      map.on('click', (e) => {
        if (penActiveRef.current) return
        const hit: Partial<Record<RegionSetKey, RegionRow>> = {}
        for (const set of REGION_SETS) {
          if (!visibleRef.current.includes(set)) continue
          const feature = map.queryRenderedFeatures(e.point, { layers: [`${set}-fill`] })[0]
          const regionId = feature?.properties?.regionId as string | undefined
          const region = regionsRef.current[set].find((r) => r.id === regionId)
          if (region) hit[set] = region
        }
        onMapClickRef.current?.([e.lngLat.lng, e.lngLat.lat], hit)
      })

      // --- Freehand pen ---
      let stroke: LngLat[] | null = null
      let lastPoint: mapboxgl.Point | null = null

      const begin = (e: mapboxgl.MapMouseEvent | mapboxgl.MapTouchEvent) => {
        if (!penActiveRef.current) return
        if ('touches' in e.originalEvent && e.originalEvent.touches.length !== 1) return
        e.preventDefault()
        stroke = [[e.lngLat.lng, e.lngLat.lat]]
        lastPoint = e.point
      }
      const move = (e: mapboxgl.MapMouseEvent | mapboxgl.MapTouchEvent) => {
        if (!stroke || !lastPoint) return
        if (Math.hypot(e.point.x - lastPoint.x, e.point.y - lastPoint.y) < PEN_MIN_STEP_PX) return
        stroke.push([e.lngLat.lng, e.lngLat.lat])
        lastPoint = e.point
        setData(map, 'draft', collection(markToFeatures('stroke', { kind: 'freehand', data: { points: stroke } })))
      }
      const end = () => {
        if (!stroke) return
        const points = stroke
        stroke = null
        lastPoint = null
        setData(map, 'draft', EMPTY)
        if (points.length >= 2) onStrokeRef.current?.(points)
      }
      map.on('mousedown', begin)
      map.on('touchstart', begin)
      map.on('mousemove', move)
      map.on('touchmove', move)
      map.on('mouseup', end)
      map.on('touchend', end)
      map.on('touchcancel', end)

      setMapLoaded(true)
    })

    return () => {
      map.remove()
      mapRef.current = null
      setMapLoaded(false)
    }
  }, [])

  // Region data arrives after the map is created (separate fetch).
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    for (const set of REGION_SETS) {
      setData(map, set, regionFeatures(regions[set]))
      setData(map, `${set}-labels`, regionLabels(regions[set]))
    }
  }, [regions, mapLoaded])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    for (const set of REGION_SETS) {
      const visible = visibleSets.includes(set)
      for (const layer of ['outline', 'label']) {
        map.setLayoutProperty(`${set}-${layer}`, 'visibility', visible ? 'visible' : 'none')
      }
      map.setPaintProperty(`${set}-fill`, 'fill-opacity', regionFillOpacity(visible))
    }
  }, [visibleSets, mapLoaded])

  const excludedRegionIds = useMemo(
    () => new Set(marks.flatMap((m) => (m.kind === 'region' ? m.data.region_ids : []))),
    [marks],
  )
  const selectedIds = useMemo(() => new Set(selectedRegionIds), [selectedRegionIds])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    setData(map, 'marks', collection(marks.flatMap((m) => markToFeatures(m.id, m))))
    for (const set of REGION_SETS) {
      for (const region of regions[set]) {
        map.setFeatureState(
          { source: set, id: region.id },
          { excluded: excludedRegionIds.has(region.id), selected: selectedIds.has(region.id) },
        )
      }
    }
  }, [marks, excludedRegionIds, selectedIds, regions, mapLoaded])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    setData(
      map,
      'draft',
      collection([
        ...(draft ? markToFeatures('draft', draft) : []),
        ...draftPoints.map(
          (at): GeoJSON.Feature => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: at },
            properties: { markId: 'draft', role: 'point' },
          }),
        ),
      ]),
    )
  }, [draft, draftPoints, mapLoaded])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    setData(
      map,
      'ask-points',
      collection(
        askPoints.map((p) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: p.at },
          properties: { label: p.label },
        })),
      ),
    )
  }, [askPoints, mapLoaded])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    setData(map, 'zones', zoneFeatures(zones))
  }, [zones, mapLoaded])

  // Pen mode: stop one-finger drags from panning the map (or scrolling the
  // page on mobile) so they can draw instead. Two-finger pinch still zooms.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    if (penActive) map.dragPan.disable()
    else map.dragPan.enable()
    map.getCanvasContainer().style.touchAction = penActive ? 'none' : ''
    map.getCanvas().style.cursor = penActive ? 'crosshair' : ''
  }, [penActive, mapLoaded])

  if (!mapboxToken) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted">
        Map unavailable: set VITE_MAPBOX_TOKEN in .env.local to render the map.
      </div>
    )
  }

  return (
    <div className={`relative overflow-hidden rounded-xl ${className ?? 'h-full w-full'}`}>
      <div ref={containerRef} className="h-full w-full" />
      {!mapLoaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-surface">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-border border-t-accent" />
        </div>
      )}
    </div>
  )
}
