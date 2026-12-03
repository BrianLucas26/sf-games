// Hide and Seek's power-up cards. Edit this file directly to reword them or
// change how many of each are in the deck -- pushing to main is the entire
// deploy step, same convention as the other content/ files.
//
// Power-ups are played from the hiders' hand like curses, but they help the
// hiders instead of cursing the seekers, and they have no casting cost. What
// each one does is `action` (see PowerupAction in hide-and-seek-rules.ts) --
// the app carries all of them out itself.
import type { PowerupAction } from './hide-and-seek-rules.ts'

export interface HideAndSeekPowerup {
  id: string
  name: string
  description: string
  action: PowerupAction
  copies: number
}

export const HIDE_AND_SEEK_POWERUPS: HideAndSeekPowerup[] = [
  {
    id: 'powerup-veto',
    name: 'Veto',
    description:
      "Play while a question is waiting for your answer. You don't answer it and you draw nothing for it. The seekers can't ask it again this round.",
    action: { kind: 'veto' },
    copies: 4,
  },
  {
    id: 'powerup-randomize',
    name: 'Randomize',
    description:
      'Play while a question is waiting for your answer. It is swapped for a random question the seekers have not asked yet (from the same category when one is left), and you answer that one instead.',
    action: { kind: 'randomize' },
    copies: 4,
  },
  {
    id: 'powerup-discard-1-draw-2',
    name: 'Discard 1, Draw 2',
    description: 'Discard one other card from your hand, then draw two cards and keep both.',
    action: { kind: 'discard_draw', discard: 1, draw: 2 },
    copies: 4,
  },
  {
    id: 'powerup-discard-2-draw-3',
    name: 'Discard 2, Draw 3',
    description: 'Discard two other cards from your hand, then draw three cards and keep all of them.',
    action: { kind: 'discard_draw', discard: 2, draw: 3 },
    copies: 4,
  },
  {
    id: 'powerup-draw-1-expand',
    name: 'Draw 1, Expand',
    description: 'Draw one card and keep it. Your hand limit goes up by one for the rest of the round.',
    action: { kind: 'draw_expand' },
    copies: 4,
  },
  {
    id: 'powerup-duplicate',
    name: 'Duplicate',
    description: 'This card becomes an exact copy of another card in your hand.',
    action: { kind: 'duplicate' },
    copies: 2,
  },
  {
    id: 'powerup-move',
    name: 'Move',
    description:
      'Leave your hiding zone and travel to a new one. The seekers must stay where they are, and cannot ask questions, until you set your new zone. Your hide clock keeps running.',
    action: { kind: 'move' },
    copies: 1,
  },
]
