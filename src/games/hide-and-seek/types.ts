// Mirrors supabase/migrations/0037_hide_and_seek_schema.sql + 0038_hide_and_seek_cards.sql.
import type {
  CurseClearMode,
  HideAndSeekCardType,
  HideAndSeekGameSize,
  PowerupAction,
  ResolvedCastingCost,
  ResolvedCurseEffect,
} from '../../../content/hide-and-seek/rules'
import type { HideAndSeekDeckSettings } from '../../../content/hide-and-seek/deck'
import { curseInEffect } from '../../../content/hide-and-seek/rules'

export type { CurseClearMode, HideAndSeekCardType, HideAndSeekGameSize }

export type HideAndSeekWinCondition = 'total_time' | 'longest_single'
export type HideAndSeekRole = 'hider' | 'seeker'

export interface HideAndSeekGameStateRow {
  game_id: string
  hiding_period_minutes: number
  total_rounds: number
  max_seek_minutes: number
  hand_limit: number
  win_condition: HideAndSeekWinCondition
  game_size: HideAndSeekGameSize
  current_round: number
  winner_team_id: string | null
  ended_reason: HideAndSeekWinCondition | 'tie' | null
}

export interface HideAndSeekRoundRow {
  id: string
  game_id: string
  round_number: number
  hider_team_id: string
  seeker_team_id: string
  status: 'active' | 'completed'
  hiding_started_at: string
  hiding_ends_at: string
  seek_ends_at: string | null
  found_claimed_at: string | null
  found_claimed_by_player_id: string | null
  ended_at: string | null
  end_reason: 'found' | 'time_cap' | null
  hide_seconds: number | null
  // Earned mid-round (Seventh Seal, Egg Partner, Lemon Phylactery).
  award_seconds: number
  // Set when the round ends: held time bonuses + award_seconds. Score = hide + bonus.
  bonus_seconds: number
  free_questions: number
  draws_blocked: boolean
  extra_hand_limit: number
  zone_factor: number
  hiders_moving_since: string | null
}

export interface HideAndSeekQuestionRow {
  id: string
  game_id: string
  round_id: string
  question_key: string
  category: string
  prompt: string
  answer_options: string[] | null
  draw_count: number
  keep_count: number
  asked_by_player_id: string | null
  asked_at: string
  asked_from_lat: number | null
  asked_from_lng: number | null
  answer: string | null
  answered_by_player_id: string | null
  answered_at: string | null
  vetoed: boolean
  randomized_from_key: string | null
  is_free: boolean
  draw_bonus: number
  reward_multiplier: number
  notes: string[]
}

export interface HideAndSeekCurseOfferRow {
  id: string
  game_id: string
  round_id: string
  team_id: string
  question_id: string | null
  keep_count: number
  created_at: string
  resolved_at: string | null
}

export interface HideAndSeekHandCardRow {
  id: string
  game_id: string
  round_id: string
  team_id: string
  card_key: string
  card_type: HideAndSeekCardType
  name: string
  description: string
  // Curse-only fields (null for time bonuses and power-ups).
  casting_cost: string | null
  notes: string | null
  clear_mode: CurseClearMode | null
  blocks_questions: boolean
  hidden_from_seekers: boolean
  duration_minutes: number | null
  benchmark_label: string | null
  cost: ResolvedCastingCost | null
  // A curse's effect, or a power-up's action.
  effect: ResolvedCurseEffect | PowerupAction | null
  bonus_minutes: number | null
  status: 'offered' | 'held' | 'played' | 'discarded'
  offer_id: string | null
  drawn_at: string
}

export interface HideAndSeekActiveCurseRow {
  id: string
  game_id: string
  round_id: string
  curse_key: string
  name: string
  description: string
  casting_cost: string
  notes: string | null
  clear_mode: CurseClearMode
  blocks_questions: boolean
  // Only the hiders can read it (RLS); the seekers never receive the row.
  hidden_from_seekers: boolean
  duration_minutes: number | null
  benchmark_value: string | null
  played_by_player_id: string | null
  played_at: string
  expires_at: string | null
  cleared_at: string | null
  cleared_by_player_id: string | null
  effect: ResolvedCurseEffect
  // Per-effect bookkeeping -- see 0038 and hide-and-seek-play-card.
  state: CurseState
}

export interface CurseState {
  roll?: number
  fizzled?: boolean
  remaining?: number
  banned_keys?: string[]
  category?: string
  claimed?: boolean
  stage?: 'guessing' | 'correct' | 'frozen' | 'window' | 'rewarded'
  rewarded?: boolean
  pending?: boolean
  removed?: number
  seconds?: number
  triggered_by?: string
}

export interface HideAndSeekHidingZoneRow {
  round_id: string
  game_id: string
  team_id: string
  center_lat: number
  center_lng: number
  set_at: string
}

export interface HideAndSeekHiderPickRow {
  id: string
  game_id: string
  round_id: string
  team_id: string
  active_curse_id: string
  kind: 'trap' | 'prediction'
  question_key: string
  created_at: string
  resolved_at: string | null
}

// --- Map markup. Validated server-side by hide-and-seek-map-marks. ---

export type LngLat = [number, number]
export type RegionSetKey = 'neighborhoods' | 'districts' | 'counties' | 'cities'

/** The map overlays (and Cross out sets) each game size uses: SF's for small, the Bay Area's for large. */
export const REGION_SETS_BY_SIZE: Record<HideAndSeekGameSize, RegionSetKey[]> = {
  small: ['neighborhoods', 'districts'],
  large: ['counties', 'cities'],
}

export type MarkData =
  | { kind: 'half_plane'; data: { a: LngLat; b: LngLat; side: 'left' | 'right' } }
  | { kind: 'circle'; data: { center: LngLat; radius_km: number; shade: 'inside' | 'outside' } }
  | { kind: 'freehand'; data: { points: LngLat[] } }
  // One mark per cross-out action (possibly many regions), so Undo reverts it whole.
  | { kind: 'region'; data: { region_set: RegionSetKey; region_ids: string[]; names: string[] } }

export type MarkKind = MarkData['kind']

export type HideAndSeekMapMarkRow = MarkData & {
  id: string
  game_id: string
  round_id: string
  team_id: string
  created_by_player_id: string | null
  created_at: string
  deleted_at: string | null
}

// The shape stored in games.settings when game_type = 'hide-and-seek'.
export interface HideAndSeekSettings extends HideAndSeekDeckSettings {
  hiding_period_minutes: number
  rounds_per_team: number
  max_seek_minutes: number // 0 = no limit
  hand_limit: number
  win_condition: HideAndSeekWinCondition
  game_size: HideAndSeekGameSize
}

export const DEFAULT_HIDE_AND_SEEK_SETTINGS: HideAndSeekSettings = {
  hiding_period_minutes: 60,
  rounds_per_team: 1,
  max_seek_minutes: 0,
  hand_limit: 6,
  win_condition: 'total_time',
  game_size: 'small',
}

/** Still doing something: not cleared, not expired, didn't fizzle on its die roll. */
export function isCurseActive(curse: HideAndSeekActiveCurseRow, now: number): boolean {
  return curse.state?.fizzled !== true && curseInEffect(curse, now)
}

/** Seekers tap "Curse cleared" on these; the others end on their own. */
export function isCurseClearable(curse: HideAndSeekActiveCurseRow): boolean {
  return curse.clear_mode === 'task' || curse.clear_mode === 'deadline'
}
