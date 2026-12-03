// Ground truth for Hide and Seek's question bank, transcribed from the Jet Lag:
// The Game hide and seek card game. Edit this file directly to add, remove, or
// reword questions -- pushing to main is the entire deploy step (see
// .github/workflows/deploy-functions.yml), same convention as
// content/lockout-challenges.ts.
//
// Seekers pick from this bank during a seeking round; each question can only
// be asked once per round (it grays out afterward). When the hiders answer,
// they draw `cost.draw` cards from the hider deck (content/hide-and-seek/deck.ts)
// and keep `cost.keep` of them.
//
// `id` is the stable key the game tracks "already asked this round" by --
// never reuse an old id for a different question. `category` just groups the
// bank in the UI (in first-appearance order); `group` splits a category into
// sub-headings and `label` is the short name the seekers tap -- the bank
// shows each category's prompt once (CATEGORY_PROMPTS) with the labels under
// it, and the full prompt when one is picked. The helpers below fill both in. `answers` gives hiders fixed
// answer buttons -- photo questions get a single "Photo sent" button, since
// the photo itself goes in the group chat. Leave it off for a free-text
// answer (e.g. Tentacles, where the answer is a place).
//
// GAME SIZE: the game has two sizes, small and large. `sizes` lists which
// sizes offer the question; leave it off to offer it in both. Questions that
// only make sense over a bigger area (Tentacles, the 10-mile Thermometer, most
// photos) are `sizes: LARGE_ONLY`.
//
// `minutes` is how long the hiders have to answer, shown as text only -- the
// app doesn't time it.
//
// `input` makes the seeker type a value when asking (Radar's "choose your own
// distance"); it replaces `{input}` in the prompt.
//
// hide-and-seek-ask-question copies prompt/category/answers/cost onto that
// game's hide_and_seek_questions row when a question is asked, so editing
// this list never changes a question already asked in a game in progress.
import type { HideAndSeekGameSize } from './rules.ts'

export interface HideAndSeekCost {
  draw: number
  keep: number
}

export interface HideAndSeekQuestion {
  id: string
  category: string
  // Short name for the seekers' bank, under the category's prompt
  // ("Zoo" under "Is your nearest ___ the same..."). Falls back to the prompt.
  label?: string
  // Sub-heading within the category in the seekers' bank (e.g. "Transit").
  group?: string
  prompt: string
  description?: string
  cost: HideAndSeekCost
  minutes: number
  answers?: string[]
  sizes?: HideAndSeekGameSize[]
  input?: { label: string; placeholder: string; maxLength: number }
}

const LARGE_ONLY: HideAndSeekGameSize[] = ['large']

const MATCHING = { category: 'Matching', cost: { draw: 3, keep: 1 }, minutes: 5, answers: ['Yes', 'No'] }
const MEASURING = { category: 'Measuring', cost: { draw: 3, keep: 1 }, minutes: 5, answers: ['Closer', 'Further'] }
const THERMOMETER = { category: 'Thermometer', cost: { draw: 2, keep: 1 }, minutes: 5, answers: ['Hotter', 'Colder'] }
const RADAR = { category: 'Radar', cost: { draw: 2, keep: 1 }, minutes: 5, answers: ['Yes', 'No'] }
const TENTACLES = { category: 'Tentacles', cost: { draw: 4, keep: 2 }, minutes: 5, sizes: LARGE_ONLY }
const PHOTO = { category: 'Photo', cost: { draw: 1, keep: 1 }, minutes: 10, answers: ['Photo sent'] }

const SEND_IN_CHAT = 'The hiders send it in the group chat, then tap "Photo sent" here.'

function matching(id: string, thing: string, label = sentenceCase(thing)): HideAndSeekQuestion {
  return { ...MATCHING, id: `matching-${id}`, label, prompt: `Is your nearest ${thing} the same as my nearest ${thing}?` }
}

function measuring(id: string, thing: string, label = sentenceCase(thing.replace(/^an? /, ''))): HideAndSeekQuestion {
  return { ...MEASURING, id: `measuring-${id}`, label, prompt: `Compared to me, are you closer to or further from ${thing}?` }
}

function thermometer(id: string, distance: string, sizes?: HideAndSeekGameSize[]): HideAndSeekQuestion {
  return {
    ...THERMOMETER,
    id: `thermometer-${id}`,
    label: shortDistance(distance),
    prompt: `I just traveled at least ${distance}. Am I hotter or colder?`,
    description: 'Hotter = the seekers are now closer to the hiders than where they started.',
    ...(sizes && { sizes }),
  }
}

function radar(id: string, distance: string): HideAndSeekQuestion {
  return { ...RADAR, id: `radar-${id}`, label: shortDistance(distance), prompt: `Are you within ${distance} of me?` }
}

function tentacles(id: string, places: string, distance: string): HideAndSeekQuestion {
  return {
    ...TENTACLES,
    id: `tentacles-${id}`,
    label: sentenceCase(places),
    prompt: `Of all the ${places} within ${distance} of me, which are you closest to?`,
    description: 'If the hiders are not within that distance of the seekers, they answer "None".',
  }
}

function photo(id: string, subject: string, requirements: string, sizes?: HideAndSeekGameSize[]): HideAndSeekQuestion {
  return {
    ...PHOTO,
    id: `photo-${id}`,
    label: sentenceCase(subject.replace(/^(a|an|the) /, '')),
    prompt: `Send a photo of ${subject}.`,
    description: `${requirements} ${SEND_IN_CHAT}`,
    ...(sizes && { sizes }),
  }
}

/** Puts a run of questions under one sub-heading in the seekers' bank. */
function group(name: string, questions: HideAndSeekQuestion[]): HideAndSeekQuestion[] {
  return questions.map((q) => ({ ...q, group: name }))
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// "0.5 mi (805 m)" -> "0.5 mi"
function shortDistance(distance: string): string {
  return distance.replace(/\s*\(.*\)$/, '')
}

export const HIDE_AND_SEEK_QUESTIONS: HideAndSeekQuestion[] = [
  // Matching -- "Is your nearest _____ the same as my nearest _____?"
  ...group('Transit', [
    matching('commercial-airport', 'commercial airport'),
    matching('transit-line', 'transit line'),
    matching('station-name-length', "station's name length", 'Station name length'),
    matching('street-or-path', 'street or path'),
  ]),
  ...group('Administrative divisions', [
    matching('1st-admin', '1st admin division (state)', 'State'),
    matching('2nd-admin', '2nd admin division (county)', 'County'),
    matching('3rd-admin', '3rd admin division (municipality, city, or town)', 'City or town'),
    matching('4th-admin', '4th admin division (borough)', 'Borough'),
  ]),
  ...group('Natural', [
    matching('mountain', 'mountain'),
    matching('landmass', 'landmass'),
    matching('park', 'park'),
  ]),
  ...group('Places of interest', [
    matching('amusement-park', 'amusement park'),
    matching('zoo', 'zoo'),
    matching('aquarium', 'aquarium'),
    matching('golf-course', 'golf course'),
    matching('museum', 'museum'),
    matching('movie-theatre', 'movie theatre'),
  ]),
  ...group('Public utilities', [
    matching('hospital', 'hospital'),
    matching('library', 'library'),
    matching('foreign-consulate', 'foreign consulate'),
  ]),
  // SF-specific additions (not on the cards), using the map's region layers.
  ...group('San Francisco', [
    {
      ...MATCHING,
      id: 'matching-neighborhood',
      label: 'Neighborhood',
      prompt: 'Are you in the same neighborhood as me?',
      description: 'Uses the SF Planning neighborhood boundaries (toggle "Neighborhoods" on the map).',
    },
    {
      ...MATCHING,
      id: 'matching-district',
      label: 'Supervisor district',
      prompt: 'Are you in the same supervisor district as me?',
      description: 'Uses the 11 SF supervisor districts (toggle "Districts" on the map).',
    },
  ]),

  // Measuring -- "Compared to me, are you closer to or further from _____?"
  ...group('Transit', [
    measuring('commercial-airport', 'a commercial airport'),
    measuring('high-speed-train-line', 'a high speed train line'),
    measuring('rail-station', 'a rail station'),
  ]),
  ...group('Borders', [
    measuring('international-border', 'an international border'),
    measuring('1st-admin-border', 'a 1st admin border (state)', 'State border'),
    measuring('2nd-admin-border', 'a 2nd admin border (county)', 'County border'),
    measuring('4th-admin-border', 'a 4th admin border (borough)', 'Borough border'),
  ]),
  ...group('Natural', [
    measuring('sea-level', 'sea level'),
    measuring('body-of-water', 'a body of water'),
    measuring('coastline', 'a coastline'),
    measuring('mountain', 'a mountain'),
    measuring('park', 'a park'),
  ]),
  ...group('Places of interest', [
    measuring('amusement-park', 'an amusement park'),
    measuring('zoo', 'a zoo'),
    measuring('aquarium', 'an aquarium'),
    measuring('golf-course', 'a golf course'),
    measuring('museum', 'a museum'),
    measuring('movie-theatre', 'a movie theatre'),
  ]),
  ...group('Public utilities', [
    measuring('hospital', 'a hospital'),
    measuring('library', 'a library'),
    measuring('foreign-consulate', 'a foreign consulate'),
  ]),

  // Thermometer
  thermometer('half-mile', '0.5 mi (805 m)'),
  thermometer('3mi', '3 mi (4.8 km)'),
  thermometer('10mi', '10 mi (16 km)', LARGE_ONLY),

  // Radar
  radar('quarter-mile', '0.25 mi (402 m)'),
  radar('half-mile', '0.5 mi (805 m)'),
  radar('1mi', '1 mi (1.6 km)'),
  radar('3mi', '3 mi (4.8 km)'),
  radar('5mi', '5 mi (8 km)'),
  radar('10mi', '10 mi (16 km)'),
  radar('25mi', '25 mi (40 km)'),
  radar('50mi', '50 mi (80.5 km)'),
  radar('100mi', '100 mi (160.9 km)'),
  {
    ...RADAR,
    id: 'radar-choose',
    label: 'Your choice',
    prompt: 'Are you within {input} of me?',
    description: 'Pick your own distance.',
    input: { label: 'Distance', placeholder: 'e.g. 2 mi', maxLength: 30 },
  },

  // Tentacles -- large games only
  tentacles('museums', 'museums', '1 mi (1.6 km)'),
  tentacles('libraries', 'libraries', '1 mi (1.6 km)'),
  tentacles('movie-theatres', 'movie theatres', '1 mi (1.6 km)'),
  tentacles('hospitals', 'hospitals', '1 mi (1.6 km)'),

  // Photo -- both sizes
  photo('tree', 'a tree', 'Must include the entire tree.'),
  photo('sky', 'the sky', 'Place your phone on the ground and shoot directly up.'),
  { ...photo('you', 'you', 'Selfie mode, arm parallel to the ground, fully extended.'), label: 'You (selfie)' },
  photo('widest-street', 'the widest street', 'Must include both sides of the street.'),
  {
    ...photo(
      'tallest-structure',
      'the tallest structure in your sightline',
      'Tallest from your current perspective / sightline. Must include the top and both sides. The top must be in the top third of the frame.',
    ),
    label: 'Tallest structure in sight',
  },
  {
    ...photo(
      'building-from-station',
      'any building visible from a station',
      'Must stand directly outside a transit station entrance (with multiple entrances, you may choose). Must include the roof and both sides, with the top of the building in the top third of the frame.',
    ),
    label: 'Building from a station',
  },

  // Photo -- large games only
  {
    ...photo(
      'tallest-building-from-station',
      'the tallest building visible from a station',
      'Tallest from your perspective / sightline. Must stand directly outside a transit station entrance (with multiple entrances, you may choose). Must include the roof and both sides, with the top of the building in the top third of the frame.',
      LARGE_ONLY,
    ),
    label: 'Tallest building from a station',
  },
  {
    ...photo(
      'trace-nearest-street',
      'the nearest street or path, traced',
      'The street / path must be visible on a mapping app. Trace intersection to intersection.',
      LARGE_ONLY,
    ),
    label: 'Nearest street, traced',
  },
  photo('two-buildings', 'two buildings', "Must include a 5'x5' section with three distinct elements.", LARGE_ONLY),
  photo(
    'restaurant-interior',
    'a restaurant interior',
    'No zoom. Must take the photo from outside, through a window.',
    LARGE_ONLY,
  ),
  photo('train-platform', 'a train platform', "Must include a 5'x5' section with three distinct elements.", LARGE_ONLY),
  photo(
    'park',
    'a park',
    "No zoom, phone perpendicular to the ground. Must stand 5' away from any obstruction.",
    LARGE_ONLY,
  ),
  photo(
    'grocery-aisle',
    'a grocery store aisle',
    'No zoom. Stand at the end of the aisle and shoot directly down it.',
    LARGE_ONLY,
  ),
  photo(
    'place-of-worship',
    'a place of worship',
    "Must include a 5'x5' section with three distinct elements.",
    LARGE_ONLY,
  ),
]

/**
 * Each category's question with the blank left in, shown once above its
 * options in the seekers' bank. A category missing here just shows its name.
 */
export const CATEGORY_PROMPTS: Record<string, string> = {
  Matching: 'Is your nearest ___ the same as my nearest ___?',
  Measuring: 'Compared to me, are you closer to or further from ___?',
  Thermometer: 'I just traveled at least ___. Am I hotter or colder?',
  Radar: 'Are you within ___ of me?',
  Tentacles: 'Of all the ___ within 1 mi of me, which are you closest to?',
  Photo: 'Send a photo of ___.',
}

export function questionsForSize(size: HideAndSeekGameSize): HideAndSeekQuestion[] {
  return HIDE_AND_SEEK_QUESTIONS.filter((q) => !q.sizes || q.sizes.includes(size))
}

/** The prompt as asked, with the seeker's typed value (if the question takes one) filled in. */
export function fillPrompt(question: HideAndSeekQuestion, input: string | undefined): string {
  return question.input ? question.prompt.replace('{input}', (input ?? '').trim()) : question.prompt
}

export function formatCost(cost: HideAndSeekCost): string {
  return cost.draw === cost.keep ? `Draw ${cost.draw}` : `Draw ${cost.draw}, keep ${cost.keep}`
}
