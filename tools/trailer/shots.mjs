// Staged battle moments for the trailer, played in the dev sandbox (real
// rules — every move must be legal). a1 = white's corner; white moves first.
const OPEN6 = { rows: 6, cols: 6, blockedCells: [] }
const LETTER = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' }
// 'Ke1 Qc1' → { e1: { type: 'king', color, hp: 1 }, c1: ... }
function army(color, spec) {
  const out = {}
  for (const tok of spec.split(/\s+/).filter(Boolean)) out[tok.slice(1)] = { type: LETTER[tok[0]], color, hp: 1 }
  return out
}
const pos = (white, black, cards = {}) => ({
  board: OPEN6,
  white: army('white', white),
  black: army('black', black),
  cards: { white: cards.white ?? ['meteor', 'shield', 'freeze'], black: cards.black ?? ['smoke_screen', 'barricade'] },
})

export const SANDBOX_SHOTS = {
  // Meteor called on the black queen; two quiet turns later — impact.
  meteor: {
    position: pos('Ke1 Qc1 Nb1 Pa2 Pb2 Pe2', 'Kf6 Qd4 Ra6 Pe5 Pf5'),
    async play(a) {
      await a.card('meteor', 'd4', 1000)
      await a.move('b2', 'b3', 700)
      await a.move('a6', 'a5', 700)
      await a.move('a2', 'a3', 700)
      await a.move('f5', 'f4', 2400) // 2nd black move → impact
    },
    tail: 1200,
  },

  // Shielded rook: the queen takes it, bounces off — and gets eaten back.
  shield: {
    position: pos('Kb1 Rd2 Pa2 Pb2 Pe2 Bf1', 'Kf6 Qd6 Rb6 Pe5 Pf5', { white: ['shield', 'meteor', 'freeze'] }),
    async play(a) {
      await a.card('shield', 'd2', 1000)
      await a.move('a2', 'a3', 700)
      await a.move('d6', 'd2', 1500) // bounces off the shield
      await a.move('d2', 'd6', 1500) // rook takes the queen
    },
    tail: 1000,
  },

  // Quiz "promote through a guarded square": the rook on a5 owns d5, so
  // d4-d5 just loses the pawn. Shield the pawn, push — the rook bounces off,
  // and the pawn queens next move.
  shieldpawn: {
    position: pos('Kb1 Pd4 Pa2 Pb2', 'Kf6 Ra5 Pf5', { white: ['shield', 'meteor', 'freeze'] }),
    async play(a) {
      await a.sleep(800) // still frame for the question
      await a.card('shield', 'd4', 1000) // a card doesn't end the turn
      await a.move('d4', 'd5', 900)
      await a.move('a5', 'd5', 1700) // bounces off the shield
      await a.move('d5', 'd6', 1600, 'queen')
    },
    tail: 1300,
  },

  // Invisible freeze mine: the queen steps on it, gets stuck, gets taken.
  freeze: {
    position: pos('Kb1 Bc2 Pa2 Pb2 Nf1', 'Kf6 Qd5 Ra6 Pe6 Pf5', { white: ['freeze', 'meteor', 'shield'] }),
    async play(a) {
      await a.card('freeze', 'e4', 1000)
      await a.move('a2', 'a3', 700)
      await a.move('d5', 'e4', 1500) // steps on the mine → frozen
      await a.move('c2', 'e4', 1500) // bishop takes the frozen queen
    },
    tail: 1000,
  },

  // Smoke screen: the white army vanishes from black's view.
  smoke: {
    position: pos('Kb1 Nc1 Pa2 Pb2 Qc2 Pe2', 'Ke6 Qd5 Ra6 Pe5 Pf5', { white: ['smoke_screen', 'meteor', 'shield'] }),
    async play(a) {
      await a.card('smoke_screen', 'b2', 1000)
      await a.move('e2', 'e3', 1600) // black's turn: the corner is just smoke
      await a.move('d5', 'd4', 1200)
    },
    tail: 900,
  },

  // Stone wall: the rook smashes into it — and it holds.
  stone: {
    position: pos('Kd1 Pa2 Pb2 Nf1 Pe2', 'Kf6 Rd6 Pe5 Pf5 Qa6', { white: ['barricade', 'meteor', 'shield'] }),
    async play(a) {
      await a.card('barricade', 'd3', 1000)
      await a.move('a2', 'a3', 700)
      await a.move('d6', 'd3', 1500) // hits the stone: 2 HP → 1, rook bounces
      await a.move('b2', 'b3', 900)
    },
    tail: 900,
  },

  // Meme "back rank mate?": boxed king, black rook already on the back
  // rank. Stone on d1 → the rook smashes into it and bounces.
  backrank: {
    position: pos('Ke1 Pd2 Pe2 Pf2 Ne3', 'Kc5 Ra1 Pd5 Pe5', { white: ['barricade', 'meteor', 'shield'] }),
    async play(a) {
      await a.sleep(1200) // still frame for the question
      await a.card('barricade', 'd1', 1000) // a card doesn't end the turn
      await a.move('e3', 'c2', 700)
      await a.move('a1', 'd1', 1600) // hits the stone: 2 HP → 1, rook bounces
    },
    tail: 900,
  },

  // "Grandmaster theory": Morphy's Opera Game (1858) after 15...Nxd7 —
  // 16.Qb8+! Nxb8 17.Rd8#. In Mischess black still has a turn: Shield on
  // the king, the king eats the rook, and the guarding bishop bonks off. 8×8, real position.
  opera: {
    position: {
      board: { rows: 8, cols: 8, blockedCells: [] },
      white: army('white', 'Kc1 Qb3 Rd1 Bg5 Pa2 Pb2 Pc2 Pe4 Pf2 Pg2 Ph2'),
      black: army('black', 'Ke8 Qe6 Rh8 Bf8 Nd7 Pa7 Pe5 Pf7 Pg7 Ph7'),
      cards: { white: ['meteor', 'freeze', 'barricade'], black: ['shield', 'meteor', 'barricade'] },
    },
    async play(a) {
      await a.sleep(1200) // still frame for the intro
      await a.move('b3', 'b8', 1100) // 16.Qb8+!!
      await a.move('d7', 'b8', 1100) // 16...Nxb8
      await a.move('d1', 'd8', 2200) // 17.Rd8# — the famous mate
      await a.card('shield', 'e8', 1100) // ...but black has cards
      await a.move('e8', 'd8', 1000) // the shielded king eats the mating rook
      await a.move('g5', 'd8', 1800) // the bishop goes for the king — bonks off
    },
    tail: 1200,
  },

  // "World championship so far": the Petrov from the 2026 title match
  // (1.e4 e5 2.Nf3 Nf6 3.Nxe5 d6 4.Nf3 Nxe4 5.d4 d5), then the Mischess
  // version: Meteor on the black queen, black answers with Unstable on the
  // white queen, two moves later — impact. Draws.jsx; 8×8, real position.
  petrov: {
    position: {
      board: { rows: 8, cols: 8, blockedCells: [] },
      white: army('white', 'Ke1 Qd1 Ra1 Rh1 Bc1 Bf1 Nb1 Nf3 Pa2 Pb2 Pc2 Pd4 Pf2 Pg2 Ph2'),
      black: army('black', 'Ke8 Qd8 Ra8 Rh8 Bc8 Bf8 Nb8 Ne4 Pa7 Pb7 Pc7 Pd5 Pf7 Pg7 Ph7'),
      cards: { white: ['meteor', 'freeze', 'shield'], black: ['unstable', 'barricade', 'smoke_screen'] },
    },
    async play(a) {
      await a.sleep(1200) // still frame: the "draw" part
      await a.card('meteor', 'd8', 1000) // white: meteor on the black queen
      await a.move('h2', 'h3', 900)
      await a.card('unstable', 'd1', 1400) // black: the white queen starts mutating
      await a.move('h7', 'h6', 900)
      await a.move('a2', 'a3', 900)
      await a.move('a7', 'a6', 2600) // black's 2nd move → impact on d8
    },
    tail: 1500,
  },

  // Same Petrov, one card only (v2 after "too chaotic"): Meteor on the
  // black queen, then quiet moves; black's 2nd move → impact on d8.
  petrov2: {
    position: {
      board: { rows: 8, cols: 8, blockedCells: [] },
      white: army('white', 'Ke1 Qd1 Ra1 Rh1 Bc1 Bf1 Nb1 Nf3 Pa2 Pb2 Pc2 Pd4 Pf2 Pg2 Ph2'),
      black: army('black', 'Ke8 Qd8 Ra8 Rh8 Bc8 Bf8 Nb8 Ne4 Pa7 Pb7 Pc7 Pd5 Pf7 Pg7 Ph7'),
      cards: { white: ['meteor', 'freeze', 'shield'], black: ['barricade', 'smoke_screen'] },
    },
    async play(a) {
      await a.sleep(1200)
      await a.card('meteor', 'd8', 1000)
      await a.move('h2', 'h3', 1200)
      await a.move('h7', 'h6', 1200) // black's 1st move
      await a.move('a2', 'a3', 1200)
      await a.move('a7', 'a6', 2800) // black's 2nd move → impact
    },
    tail: 1500,
  },

  // Unstable: the enemy queen starts shape-shifting.
  unstable: {
    position: pos('Ke1 Qc1 Pa2 Pb2 Nb1', 'Kf6 Qd4 Ra6 Pe5 Pf5', { white: ['unstable', 'meteor', 'shield'] }),
    async play(a) {
      await a.card('unstable', 'd4', 1000)
      await a.move('a2', 'a3', 800)
      await a.move('a6', 'a5', 800)
      await a.move('b2', 'b3', 800)
      await a.move('a5', 'a4', 1300)
    },
    tail: 900,
  },
}
