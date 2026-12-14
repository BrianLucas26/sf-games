import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { useCurrentPlayer } from '@/hooks/useCurrentPlayer'
import { useNow } from '@/hooks/useNow'
import { TEAM_COLORS } from '@/lib/teamColors'
import type { PlayerRow, TeamRow } from '@/types/database'
import { effectiveHandLimit, hidingZoneRadiusMiles, KM_PER_MILE } from '../../../content/hide-and-seek/rules'
import { resolveRound } from './api'
import { askLocks, bonusMultiplier, exclusionZones, heldBonusMinutes } from './cardRules'
import { ActiveCurses } from './components/ActiveCurses'
import { BoardTabs } from './components/BoardTabs'
import { CurseHand } from './components/CurseHand'
import { HideAndSeekStandings } from './components/HideAndSeekStandings'
import { HiderCurseActions } from './components/HiderCurseActions'
import { QuestionBank } from './components/QuestionBank'
import { QuestionLog } from './components/QuestionLog'
import { RoundStatus } from './components/RoundStatus'
import { useHideAndSeekRealtime } from './hooks/useHideAndSeekRealtime'
import { useRegionSets } from './hooks/useRegionSets'
import type { AskPoint, MapZone } from './map/HideAndSeekMap'
import { MapPanel, type HidingZoneControls } from './map/MapPanel'
import { isCurseActive, type HideAndSeekRole } from './types'

// A client retries the seek-limit fast path at most this often while its
// countdown sits at zero (clock skew can make the first call land early).
const RESOLVE_RETRY_MS = 2000

export function Board({ gameId }: { gameId: string }) {
  const { player } = useCurrentPlayer(gameId)
  const {
    gameState,
    gameStatus,
    rounds,
    questions,
    activeCurses,
    handCards,
    offers,
    mapMarks,
    zones,
    picks,
    loading,
    refreshAll,
    refreshQuestions,
    refreshActiveCurses,
    refreshHand,
    refreshMapMarks,
  } = useHideAndSeekRealtime(gameId)
  const regions = useRegionSets(gameState?.game_size ?? null)
  const now = useNow()
  const [teams, setTeams] = useState<TeamRow[]>([])
  const [players, setPlayers] = useState<PlayerRow[]>([])
  const [seekerTab, setSeekerTab] = useState<'map' | 'questions'>('map')

  useEffect(() => {
    supabase
      .from('teams')
      .select('*')
      .eq('game_id', gameId)
      .order('position')
      .then(({ data }) => data && setTeams(data))
    supabase
      .from('players')
      .select('*')
      .eq('game_id', gameId)
      .then(({ data }) => data && setPlayers(data))
  }, [gameId])

  const teamColorById = useMemo(() => {
    const map: Record<string, string> = {}
    teams.forEach((t, i) => {
      map[t.id] = TEAM_COLORS[i % TEAM_COLORS.length]
    })
    return map
  }, [teams])
  const teamsById = useMemo(() => Object.fromEntries(teams.map((t) => [t.id, t])), [teams])
  const playerNames = useMemo(() => Object.fromEntries(players.map((p) => [p.id, p.display_name])), [players])

  const round = rounds[rounds.length - 1] ?? null
  const gameEnded = gameStatus === 'completed'
  const myRole: HideAndSeekRole | null =
    !round || !player?.team_id
      ? null
      : player.team_id === round.hider_team_id
        ? 'hider'
        : player.team_id === round.seeker_team_id
          ? 'seeker'
          : null

  const roundQuestions = useMemo(() => (round ? questions.filter((q) => q.round_id === round.id) : []), [questions, round])
  const roundCards = useMemo(() => (round ? handCards.filter((c) => c.round_id === round.id) : []), [handCards, round])
  const roundOffers = useMemo(() => (round ? offers.filter((o) => o.round_id === round.id) : []), [offers, round])
  const roundMarks = useMemo(() => (round ? mapMarks.filter((m) => m.round_id === round.id) : []), [mapMarks, round])
  const roundCurses = useMemo(
    () => (round ? activeCurses.filter((c) => c.round_id === round.id) : []),
    [activeCurses, round],
  )
  const roundPicks = useMemo(() => (round ? picks.filter((p) => p.round_id === round.id) : []), [picks, round])
  const myZone = round ? zones.find((z) => z.round_id === round.id) : undefined
  const cursesInEffect = round && round.status === 'active' ? roundCurses.filter((c) => isCurseActive(c, now)) : []

  const askPoints = useMemo<AskPoint[]>(
    () =>
      roundQuestions.flatMap((q, i) =>
        q.asked_from_lat !== null && q.asked_from_lng !== null
          ? [{ id: q.id, at: [q.asked_from_lng, q.asked_from_lat] as [number, number], label: `Q${i + 1}` }]
          : [],
      ),
    [roundQuestions],
  )

  // A randomized question uses up both the one asked and the one it became.
  const askedKeys = useMemo(
    () =>
      new Set(
        roundQuestions.flatMap((q) => (q.randomized_from_key ? [q.question_key, q.randomized_from_key] : [q.question_key])),
      ),
    [roundQuestions],
  )

  // Map circles, recomputed only when the set of live no-ask curses (or the
  // hiders' zone) changes rather than on every clock tick.
  const liveExclusionIds = cursesInEffect
    .filter((c) => c.effect.kind === 'question_exclusion')
    .map((c) => c.id)
    .join(',')
  const zoneRadiusKm = round && gameState ? hidingZoneRadiusMiles(gameState.game_size, round.zone_factor ?? 1) * KM_PER_MILE : 0
  const mapZones = useMemo<MapZone[]>(() => {
    if (myRole === 'hider') {
      return myZone ? [{ center: [myZone.center_lng, myZone.center_lat], radiusKm: zoneRadiusKm, kind: 'hiding' }] : []
    }
    const live = roundCurses.filter((c) => liveExclusionIds.split(',').includes(c.id))
    return exclusionZones(live, roundQuestions).map((z) => ({ ...z, kind: 'exclusion' as const }))
  }, [myRole, myZone, zoneRadiusKm, roundCurses, liveExclusionIds, roundQuestions])

  // Seek-limit fast path: whoever's clock hits zero first ends the round
  // rather than waiting up to a minute for hide_and_seek_tick().
  const lastResolveAttemptRef = useRef(0)
  const seekCapPassed =
    round?.status === 'active' &&
    !round.found_claimed_at &&
    round.seek_ends_at !== null &&
    now >= new Date(round.seek_ends_at).getTime()
  useEffect(() => {
    if (!seekCapPassed || Date.now() - lastResolveAttemptRef.current < RESOLVE_RETRY_MS) return
    lastResolveAttemptRef.current = Date.now()
    resolveRound(gameId)
      .then(() => refreshAll())
      .catch(() => {
        // Retried on a later tick.
      })
  }, [seekCapPassed, now, gameId, refreshAll])

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-border border-t-accent" />
      </div>
    )
  }

  if (!gameState || !round) {
    return <p className="text-sm text-muted">Waiting for the game to start…</p>
  }

  const roundActive = round.status === 'active'
  const hidingPeriod = roundActive && now < new Date(round.hiding_ends_at).getTime()
  const moving = roundActive && Boolean(round.hiders_moving_since)
  const pendingQuestion = roundQuestions.find((q) => !q.answered_at)
  const blockingCurse = cursesInEffect.find((c) => c.blocks_questions)
  const locks = askLocks(roundCurses, now)
  const handLimit = effectiveHandLimit(gameState.hand_limit, round.extra_hand_limit ?? 0, roundCurses)
  const multiplier = bonusMultiplier(roundCurses)
  const heldBonusSeconds =
    myRole === 'hider'
      ? Math.floor(heldBonusMinutes(roundCards) * 60 * multiplier) + (round.award_seconds ?? 0)
      : 0
  // What the hiders can't pick for a ban, trap or prediction: already asked
  // (or randomized away) and already banned.
  const hiderExcludedKeys = new Set([...askedKeys, ...locks.banned.keys()])

  const hidingZone: HidingZoneControls | null =
    myRole === 'hider' && roundActive
      ? {
          radiusMiles: hidingZoneRadiusMiles(gameState.game_size, round.zone_factor ?? 1),
          radiusKm: zoneRadiusKm,
          isSet: Boolean(myZone),
          lockedReason:
            hidingPeriod || moving ? null : 'Locked now that seeking has started -- a Move power-up lets you pick a new one.',
        }
      : null

  const lockedReason = !roundActive
    ? 'This round is over.'
    : hidingPeriod
      ? 'Questions open when the hiding period ends.'
      : moving
        ? "The hiders are moving to a new zone -- stay put until they've set it."
        : round.found_claimed_at
        ? 'Waiting on the hiders to confirm your find.'
        : pendingQuestion
          ? 'Waiting for the hiders to answer your last question.'
          : blockingCurse
            ? `Cursed: ${blockingCurse.name}. Clear it first.`
            : null

  const onQuestionsChanged = () => Promise.all([refreshQuestions(), refreshHand()])

  const status = (
    <RoundStatus
      gameId={gameId}
      round={round}
      gameState={gameState}
      teamsById={teamsById}
      teamColorById={teamColorById}
      myRole={myRole}
      gameEnded={gameEnded}
      now={now}
      zoneSet={Boolean(myZone)}
      heldBonusSeconds={heldBonusSeconds}
      onChanged={refreshAll}
    />
  )

  const curseList = (
    <ActiveCurses
      gameId={gameId}
      curses={roundCurses}
      roundActive={roundActive}
      myRole={myRole}
      now={now}
      onChanged={refreshActiveCurses}
    />
  )

  const map = (
    <MapPanel
      gameId={gameId}
      regions={regions}
      marks={roundMarks}
      askPoints={askPoints}
      editable={myRole === 'seeker' && roundActive}
      gameSize={gameState.game_size}
      zones={mapZones}
      hidingZone={hidingZone}
      canMeasure={myRole === 'hider'}
      onMarksChanged={refreshMapMarks}
      onZoneChanged={refreshAll}
    />
  )

  const questionLog = (show: 'all' | 'pending' | 'answered' | 'latest') => (
    <QuestionLog
      gameId={gameId}
      questions={roundQuestions}
      show={show}
      myRole={myRole}
      round={round}
      curses={roundCurses}
      now={now}
      playerNames={playerNames}
      onAnswered={onQuestionsChanged}
    />
  )

  const standings = (
    <HideAndSeekStandings
      teams={teams}
      rounds={rounds}
      gameState={gameState}
      teamColorById={teamColorById}
      gameEnded={gameEnded}
      now={now}
    />
  )

  // Seekers in a live round get two pages instead of one long one: the map
  // with everything about the round, and the question bank on its own. Both
  // stay mounted, so the map keeps its view and a half-picked question
  // survives a peek at the map.
  if (myRole === 'seeker' && roundActive) {
    return (
      <div>
        <BoardTabs
          tabs={[
            { key: 'map', label: 'Map & info' },
            { key: 'questions', label: 'Questions', dot: !lockedReason },
          ]}
          active={seekerTab}
          onChange={setSeekerTab}
        />

        <div hidden={seekerTab !== 'map'} className="mt-2 space-y-4">
          {status}
          {curseList}
          <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
            {/* min-w-0: the map's sideways-scrolling tool row must not stretch the column on phones. */}
            <div className="min-w-0 space-y-4">
              {/* On a phone the full log is below the map -- keep the latest question above it. */}
              {roundQuestions.length > 0 && <div className="lg:hidden">{questionLog('latest')}</div>}
              {map}
            </div>
            <div className="min-w-0 space-y-4">
              {questionLog('all')}
              {standings}
            </div>
          </div>
        </div>

        <div hidden={seekerTab !== 'questions'} className="mt-2">
          <QuestionBank
            gameId={gameId}
            gameSize={gameState.game_size}
            askedKeys={askedKeys}
            lockedReason={lockedReason}
            locks={locks}
            onAsked={async () => {
              await Promise.all([refreshQuestions(), refreshActiveCurses()])
              // Back to the map to wait for the answer.
              setSeekerTab('map')
            }}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {status}
      {curseList}

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        {/* min-w-0: the map's sideways-scrolling tool row must not stretch the column on phones. */}
        <div className="min-w-0 space-y-4">
          {/* The hiders' most urgent job is answering -- keep it above the map on mobile. */}
          {myRole === 'hider' && questionLog('pending')}
          {map}
        </div>

        <div className="min-w-0 space-y-4">
          {myRole === 'hider' && (
            <HiderCurseActions
              gameId={gameId}
              round={round}
              curses={roundCurses}
              picks={roundPicks}
              usedQuestionKeys={hiderExcludedKeys}
              gameSize={gameState.game_size}
              now={now}
              onChanged={refreshAll}
            />
          )}

          {myRole === 'hider' && (
            <CurseHand
              gameId={gameId}
              cards={roundCards}
              offers={roundOffers}
              questions={roundQuestions}
              handLimit={handLimit}
              gameSize={gameState.game_size}
              roundActive={roundActive}
              seeking={roundActive && !hidingPeriod}
              moving={moving}
              drawsBlocked={round.draws_blocked}
              usedQuestionKeys={hiderExcludedKeys}
              bonusMultiplier={multiplier}
              onChanged={refreshAll}
            />
          )}

          {questionLog(myRole === 'hider' ? 'answered' : 'all')}
          {standings}
        </div>
      </div>
    </div>
  )
}
