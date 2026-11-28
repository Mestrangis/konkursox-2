// El rosco: 1 concursante o 2 alternándose (cada uno con su rosco y su reloj).
import { ROSCO_ALPHABET, type Question } from './questions'
import { applyDelta, type Target } from './quiz'
import type { GameState } from './types'

export type LetterStatus = 'pend' | 'ok' | 'ko' | 'pasa'

export interface RoscoLetter {
  letra: string
  modo: 'empieza' | 'contiene'
  definicion: string
  respuesta: string
  qid: string
  status: LetterStatus
}

export interface RoscoPlayer {
  target: Target
  letters: RoscoLetter[]
  current: number
  remainingMs: number
  /** marca de tiempo en que se acaba si el reloj corre */
  endsAt: number | null
  done: boolean
  /** se le acabó el tiempo (el turno no pasa solo: espera a "Pasar turno") */
  timeUp?: boolean
}

export interface RoscoState {
  active: boolean
  bankFile: string | null
  /** banco del segundo concursante (cada uno su rosco) */
  bankFile2: string | null
  players: RoscoPlayer[]
  turn: number
  seconds: number
  pointsPerHit: number
  /** bote por completar el rosco sin fallos (0 = sin bote) */
  jackpot: number
  finished: boolean
  awarded: boolean
  /** último fallo marcado (para poder perdonarlo) */
  lastKo?: { player: number; index: number } | null
  /**
   * Tras un fallo, un pasapalabra o acabarse el tiempo: el turno se queda con quien jugaba (reloj parado,
   * su cámara y su rosco en el plató) hasta pulsar "Pasar turno" (o "Continuar" si no hay otro).
   * index = la letra en la que estaba (el plató sigue enseñando esa definición).
   */
  pending?: { player: number; index: number; result: 'ko' | 'pasa' | 'time' } | null
  /** respuesta correcta visible en el plató bajo la definición de la letra en espera */
  showAnswer?: boolean
  /** al fallar, enseñar la respuesta en el plató (Ajuste del rosco; por defecto sí) */
  revealOnKo?: boolean
}

export type RoscoAction =
  | { type: 'roscoConfig'; patch: Partial<Pick<RoscoState, 'bankFile' | 'bankFile2' | 'seconds' | 'pointsPerHit' | 'jackpot' | 'revealOnKo'>> }
  | { type: 'roscoShowAnswer'; show: boolean }
  | { type: 'roscoStart'; players: { target: Target; letters: RoscoLetter[] }[]; now?: number }
  | { type: 'roscoMark'; result: 'ok' | 'ko' | 'pasa'; now: number }
  | { type: 'roscoClock'; run: boolean; now: number }
  | { type: 'roscoTimeUp'; now: number }
  | { type: 'roscoSetTurn'; turn: number; now: number }
  | { type: 'roscoPassTurn'; now: number }
  | { type: 'roscoFix'; player: number; index: number; status: 'ok' | 'pasa'; now: number }
  | { type: 'roscoUndo'; index: number; status: LetterStatus }
  | { type: 'roscoFinish' }
  | { type: 'roscoStop' }

export function defaultRosco(): RoscoState {
  return { active: false, bankFile: null, bankFile2: null, players: [], turn: 0, seconds: 150, pointsPerHit: 10, jackpot: 0, finished: false, awarded: false, revealOnKo: true }
}

/** Una definición por letra (al azar entre las que haya), evitando las de `exclude`. Letras sin definición se omiten. */
export function buildLetters(questions: Question[], exclude: Set<string> = new Set(), rnd: () => number = Math.random): RoscoLetter[] {
  const out: RoscoLetter[] = []
  for (const letra of ROSCO_ALPHABET) {
    const all = questions.filter((q) => q.tipo === 'rosco' && q.letra === letra)
    const pool = all.filter((q) => !exclude.has(q.id))
    const list = pool.length ? pool : all
    if (!list.length) continue
    const q = list[Math.floor(rnd() * list.length)]
    out.push({ letra, modo: q.modo ?? 'empieza', definicion: q.enunciado, respuesta: q.respuesta ?? '', qid: q.id, status: 'pend' })
  }
  return out
}

/** Siguiente letra pendiente o pasada, en orden circular después de `from`. null si no queda ninguna. */
export function nextLetter(letters: RoscoLetter[], from: number): number | null {
  for (let k = 1; k <= letters.length; k++) {
    const i = (from + k) % letters.length
    if (letters[i].status === 'pend' || letters[i].status === 'pasa') return i
  }
  return null
}

export function roscoStats(p: RoscoPlayer): { ok: number; ko: number; pending: number } {
  let ok = 0
  let ko = 0
  for (const l of p.letters) {
    if (l.status === 'ok') ok++
    else if (l.status === 'ko') ko++
  }
  return { ok, ko, pending: p.letters.length - ok - ko }
}

export function remainingMs(p: RoscoPlayer, now: number): number {
  return p.endsAt !== null ? Math.max(0, p.endsAt - now) : p.remainingMs
}

const pause = (p: RoscoPlayer, now: number): RoscoPlayer => (p.endsAt === null ? p : { ...p, endsAt: null, remainingMs: Math.max(0, p.endsAt - now) })
const run = (p: RoscoPlayer, now: number): RoscoPlayer => (p.endsAt !== null || p.done || p.remainingMs <= 0 ? p : { ...p, endsAt: now + p.remainingMs })

/** Tras un cambio, pasa el turno si toca (y arranca el reloj del otro) y detecta el final.
 *  Si al de turno se le acabó el tiempo, el turno NO pasa solo: se espera a "Pasar turno". */
function settle(s: RoscoState, switchTurn: boolean, now: number): RoscoState {
  let players = s.players
  let turn = s.turn
  const other = players.length === 2 ? 1 - turn : -1
  if (other >= 0 && !players[other].done && !players[turn].timeUp && (switchTurn || players[turn].done)) {
    turn = other
    players = players.map((p, i) => (i === turn ? run(p, now) : p))
  }
  const finished = players.length > 0 && players.every((p) => p.done)
  return { ...s, players, turn, finished }
}

/** Acierto, fallo o pasapalabra sobre la letra actual del concursante en turno. */
export function roscoMark(s: RoscoState, result: 'ok' | 'ko' | 'pasa', now: number): RoscoState {
  if (!s.active || s.finished) return s
  const p = s.players[s.turn]
  if (!p || p.done) return s
  const cur = p.letters[p.current]
  if (!cur || (cur.status !== 'pend' && cur.status !== 'pasa')) return s
  const letters = p.letters.map((l, i) => (i === p.current ? { ...l, status: result } : l))
  let np: RoscoPlayer = { ...p, letters }
  if (result !== 'ok') np = pause(np, now)
  const next = nextLetter(letters, p.current)
  if (next === null) np = { ...pause(np, now), done: true }
  else np = { ...np, current: next }
  const players = s.players.map((x, i) => (i === s.turn ? np : x))
  const lastKo = result === 'ko' ? { player: s.turn, index: p.current } : (s.lastKo ?? null)
  // acierto: todo sigue igual (mismo concursante, el reloj no se para)
  if (result === 'ok') return settle({ ...s, players, lastKo }, false, now)
  // fallo o pasapalabra: se para y el turno se queda con él hasta "Pasar turno" / "Continuar"
  const finished = players.every((x) => x.done)
  return { ...s, players, lastKo, finished, pending: finished ? null : { player: s.turn, index: p.current, result }, showAnswer: !finished && result === 'ko' && s.revealOnKo !== false }
}

/**
 * Perdonar un fallo del rosco: la letra pasa a acierto o a pasapalabra (vuelve a quedar pendiente).
 * Los puntos se recalculan solos; si ya se habían sumado, se ajusta la diferencia.
 */
export function roscoFix(g: GameState, player: number, index: number, status: 'ok' | 'pasa'): GameState {
  const r = g.rosco
  const p = r.players[player]
  if (!p || p.letters[index]?.status !== 'ko') return g
  const before = roscoPoints(r)
  const letters = p.letters.map((l, i) => (i === index ? { ...l, status } : l))
  let np: RoscoPlayer = { ...p, letters }
  // si era su última letra y ahora queda una pendiente, vuelve a jugar (salvo que se le acabara el tiempo)
  if (status === 'pasa' && p.done && !p.timeUp && p.remainingMs > 0) np = { ...np, done: false, current: index }
  const players = r.players.map((x, i) => (i === player ? np : x))
  const finished = players.length > 0 && players.every((x) => x.done)
  let rosco: RoscoState = { ...r, players, finished, lastKo: r.lastKo && r.lastKo.player === player && r.lastKo.index === index ? null : r.lastKo }
  let next: GameState = { ...g, rosco }
  if (r.awarded) {
    if (finished) {
      // ya sumados: solo la diferencia
      const after = roscoPoints(rosco)
      r.players.forEach((x, i) => (next = applyDelta(next, x.target, after[i] - before[i])))
    } else {
      // vuelve a estar en juego: se quitan los puntos y se sumarán al terminar
      r.players.forEach((x, i) => (next = applyDelta(next, x.target, -before[i])))
      rosco = { ...rosco, awarded: false }
      next = { ...next, rosco }
    }
  }
  return next
}

/** Se acaba el tiempo del concursante en turno. */
export function roscoTimeUp(s: RoscoState, now: number): RoscoState {
  if (!s.active || s.finished) return s
  const p = s.players[s.turn]
  if (!p || p.endsAt === null || p.endsAt > now) return s
  const players = s.players.map((x, i) => (i === s.turn ? { ...x, endsAt: null, remainingMs: 0, done: true, timeUp: true } : x))
  const finished = players.every((x) => x.done)
  return { ...s, players, finished, pending: finished ? null : { player: s.turn, index: p.current, result: 'time' }, showAnswer: false }
}

/** A quién pasa el turno al pulsar el botón: el otro si puede jugar; si no, el mismo ("Continuar"). null = nadie. */
export function roscoNextTurn(s: RoscoState): number | null {
  if (!s.active || s.finished) return null
  const other = s.players.length === 2 ? 1 - s.turn : -1
  if (other >= 0 && !s.players[other].done) return other
  return s.players[s.turn] && !s.players[s.turn].done ? s.turn : null
}

/**
 * "Pasar turno" (Espacio): juega el otro y arranca SU reloj. Con un solo concursante (o si el otro ya terminó)
 * es "Continuar": reanuda su propio reloj en la siguiente letra. También sirve para cambiar de turno a mano (Tab).
 */
export function roscoPassTurn(s: RoscoState, now: number): RoscoState {
  const to = roscoNextTurn(s)
  if (to === null) return s
  // a mano y sin espera, con un solo concursante no hay a quién pasar
  if (to === s.turn && !s.pending) return s
  const players = s.players.map((p, i) => (i === to ? run(p, now) : pause(p, now)))
  return { ...s, players, turn: to, pending: null, showAnswer: false }
}

/** El concursante en turno está parado (fallo, pasapalabra o tiempo) esperando a "Pasar turno" / "Continuar". */
export const roscoWaiting = (s: RoscoState): boolean => s.active && !s.finished && (!!s.pending || !!s.players[s.turn]?.timeUp) && roscoNextTurn(s) !== null

/** Ganador(es): más aciertos; a igualdad, menos fallos. */
export function roscoWinners(s: RoscoState): number[] {
  if (!s.players.length) return []
  const stats = s.players.map(roscoStats)
  const best = stats.reduce((b, x) => (x.ok > b.ok || (x.ok === b.ok && x.ko < b.ko) ? x : b))
  return stats.map((x, i) => (x.ok === best.ok && x.ko === best.ko ? i : -1)).filter((i) => i >= 0)
}

/** Puntos de cada concursante: aciertos x puntos + bote si completa el rosco sin fallos. */
export function roscoPoints(s: RoscoState): number[] {
  return s.players.map((p) => {
    const st = roscoStats(p)
    const full = p.letters.length > 0 && st.ok === p.letters.length
    return st.ok * s.pointsPerHit + (full && s.jackpot > 0 ? s.jackpot : 0)
  })
}

function award(g: GameState): GameState {
  const r = g.rosco
  if (!r.finished || r.awarded) return g
  const pts = roscoPoints(r)
  let next = g
  r.players.forEach((p, i) => (next = applyDelta(next, p.target, pts[i])))
  return { ...next, rosco: { ...next.rosco, awarded: true } }
}

export function applyRoscoAction(g: GameState, a: RoscoAction): GameState {
  const r = g.rosco
  const set = (rosco: RoscoState) => award({ ...g, rosco })
  switch (a.type) {
    case 'roscoConfig':
      return { ...g, rosco: { ...r, ...a.patch } }
    case 'roscoStart': {
      const players: RoscoPlayer[] = a.players
        .filter((p) => p.letters.length)
        .slice(0, 2)
        .map((p) => ({ target: p.target, letters: p.letters, current: 0, remainingMs: r.seconds * 1000, endsAt: null, done: false }))
      if (!players.length) return g
      // arranca el reloj del primero
      players[0] = run(players[0], a.now ?? Date.now())
      return { ...g, rosco: { ...r, active: true, players, turn: 0, finished: false, awarded: false, lastKo: null, pending: null, showAnswer: false } }
    }
    case 'roscoMark':
      return set(roscoMark(r, a.result, a.now))
    case 'roscoClock': {
      if (!r.active || r.finished) return g
      const players = r.players.map((p, i) => (i === r.turn ? (a.run ? run(p, a.now) : pause(p, a.now)) : p))
      // arrancar el reloj a mano también deja de esperar
      return { ...g, rosco: { ...r, players, ...(a.run ? { pending: null, showAnswer: false } : {}) } }
    }
    case 'roscoShowAnswer':
      return r.pending ? { ...g, rosco: { ...r, showAnswer: a.show } } : g
    case 'roscoTimeUp':
      return set(roscoTimeUp(r, a.now))
    case 'roscoFix': {
      const fixed = roscoFix(g, a.player, a.index, a.status)
      if (fixed === g) return g
      return fixed.quiz.bribe.enabled ? { ...fixed, quiz: { ...fixed.quiz, bribe: { ...fixed.quiz.bribe, at: a.now } } } : fixed
    }
    case 'roscoPassTurn':
      return { ...g, rosco: roscoPassTurn(r, a.now) }
    case 'roscoSetTurn': {
      if (!r.players[a.turn] || r.players[a.turn].done) return g
      const players = r.players.map((p) => pause(p, a.now))
      return { ...g, rosco: { ...r, players, turn: a.turn, pending: null, showAnswer: false } }
    }
    case 'roscoUndo': {
      // corrige el estado de una letra del concursante en turno (por si te equivocas de tecla)
      const p = r.players[r.turn]
      if (!p || !p.letters[a.index] || r.awarded) return g
      const letters = p.letters.map((l, i) => (i === a.index ? { ...l, status: a.status } : l))
      const pending = letters.some((l) => l.status === 'pend' || l.status === 'pasa')
      const np = { ...p, letters, current: a.status === 'pend' || a.status === 'pasa' ? a.index : p.current, done: pending ? p.done && p.remainingMs <= 0 && p.endsAt === null : true }
      const players = r.players.map((x, i) => (i === r.turn ? np : x))
      return { ...g, rosco: { ...r, players, finished: players.every((x) => x.done) } }
    }
    case 'roscoFinish': {
      if (!r.active) return g
      const players = r.players.map((p) => ({ ...p, endsAt: null, done: true }))
      return set({ ...r, players, finished: true })
    }
    case 'roscoStop':
      return { ...g, rosco: { ...r, active: false } }
    default:
      return g
  }
}

/**
 * Letra que se enseña abajo en el plató: mientras espera a "Pasar turno", la letra en la que falló o pasó
 * (con su respuesta si está activado "Mostrar respuesta"); si no, la letra actual del que juega.
 */
export function roscoShownLetter(s: RoscoState): { letter: RoscoLetter | null; answer: string | null } {
  const pd = s.pending
  if (pd && s.players[pd.player]) {
    const letter = s.players[pd.player].letters[pd.index] ?? null
    return { letter, answer: s.showAnswer && letter ? letter.respuesta : null }
  }
  const p = s.players[s.turn]
  return { letter: p?.letters[p.current] ?? null, answer: null }
}
