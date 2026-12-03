import { corsHeaders } from '../_shared/cors.ts'
import { json } from '../_shared/response.ts'
import { createServiceRoleClient } from '../_shared/supabaseAdmin.ts'
import { getRequestUser } from '../_shared/getRequestUser.ts'
import { checkRateLimit } from '../_shared/rateLimit.ts'
import {
  HttpError,
  loadRoundContext,
  readBody,
  requireActiveRound,
  requireRole,
} from '../_shared/hideAndSeek.ts'

function isCoordinate(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit
}

// Hiders set the center of their hiding zone (its radius comes from the game
// size and any cards that scale it -- see hidingZoneRadiusMiles in
// content/hide-and-seek-rules.ts). Only the hiding team can read it.
//
// They can move it freely during the hiding period. Once seeking starts it's
// locked in, unless they've played Move -- setting the new zone is what ends
// the move and lets the seekers ask questions again.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    const user = await getRequestUser(req)
    if (!user) return json({ error: 'Sign in (anonymously) first.' }, 401)

    const admin = createServiceRoleClient()
    if (!(await checkRateLimit(admin, `user:${user.id}`, 'hide-and-seek-set-zone', 20))) {
      return json({ error: 'Too many requests -- slow down.' }, 429)
    }

    const { game_id, lat, lng } = await readBody<{ game_id: string; lat: number; lng: number }>(req)
    if (!game_id) return json({ error: 'game_id is required.' }, 400)
    if (!isCoordinate(lat, 90) || !isCoordinate(lng, 180)) return json({ error: 'A valid location is required.' }, 400)

    const ctx = await loadRoundContext(admin, game_id, user.id)
    requireRole(ctx, 'hider')
    requireActiveRound(ctx.round)

    const seeking = Date.now() >= new Date(ctx.round.hiding_ends_at).getTime()
    const { data: existing } = await admin
      .from('hide_and_seek_hiding_zones')
      .select('round_id')
      .eq('round_id', ctx.round.id)
      .maybeSingle()
    if (seeking && existing && !ctx.round.hiders_moving_since) {
      return json({ error: 'Your zone is locked in once seeking starts. Play Move to change it.' }, 400)
    }

    const { data: zone, error } = await admin
      .from('hide_and_seek_hiding_zones')
      .upsert({
        round_id: ctx.round.id,
        game_id,
        team_id: ctx.round.hider_team_id,
        center_lat: lat,
        center_lng: lng,
        set_at: new Date().toISOString(),
      })
      .select()
      .single()
    if (error) return json({ error: error.message }, 500)

    if (ctx.round.hiders_moving_since) {
      await admin.from('hide_and_seek_rounds').update({ hiders_moving_since: null }).eq('id', ctx.round.id)
    }

    return json({ zone })
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status)
    return json({ error: err instanceof Error ? err.message : 'Unexpected error' }, 500)
  }
})
