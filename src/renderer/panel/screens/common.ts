// Piezas compartidas por las pantallas de juego: lista de preguntas del banco, pasos del flujo, botón grande.
import { DIF_LABEL, DIFICULTADES, isPlayable, questionKey, type Question } from '../../../shared/questions'
import { cleanFilter, emptyFilter, matchFilter, tagsOf, type QFilter } from '../../../shared/qfilter'
import type { LibType } from '../../../shared/library'
import type { CurrentQuestion, QuizAction } from '../../../shared/quiz'
import { imageView } from '../../../shared/questionImage'
import type { QuizGameId } from '../../../shared/scene'
import type { GameState } from '../../../shared/types'
import { askConfirm, btn, h, icon, ICONS, kbd, openDialog, type Ctx } from '../ui'
import { applyMix, mixDialog } from './mix'

const store = {
  get: (k: string): string | null => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v === null) localStorage.removeItem(k)
      else localStorage.setItem(k, v)
    } catch {
      /* sin almacenamiento */
    }
  }
}

/** Banco elegido en cada juego (se recuerda). */
export function bankFor(ctx: Ctx, tipo: LibType): string | null {
  const saved = store.get(`konk.bank.${tipo}`)
  const banks = ctx.lib.banksOf(tipo)
  if (saved && banks.some((b) => b.ref === saved)) return saved
  return banks[0]?.ref ?? null
}
export const setBankFor = (tipo: LibType, ref: string | null) => store.set(`konk.bank.${tipo}`, ref)

/** Preguntas completas del banco en el orden elegido (barajado o el del archivo). */
export function orderedQuestions(ctx: Ctx, ref: string | null): Question[] {
  return orderedAll(ctx, ref).filter(isPlayable)
}

function orderedAll(ctx: Ctx, ref: string | null): Question[] {
  const bank = ctx.lib.peek(ref)
  if (!bank) return []
  const raw = store.get(`konk.order.${ref}`)
  if (!raw) return bank.preguntas
  try {
    const order: string[] = JSON.parse(raw)
    const by = new Map(bank.preguntas.map((q) => [q.id, q]))
    const out = order.map((id) => by.get(id)).filter(Boolean) as Question[]
    for (const q of bank.preguntas) if (!order.includes(q.id)) out.push(q)
    return out
  } catch {
    return bank.preguntas
  }
}

/** Vuelve al orden del archivo (p. ej. un banco que se acaba de rehacer). */
export const clearOrder = (ref: string) => store.set(`konk.order.${ref}`, null)

export function shuffleBank(ctx: Ctx, ref: string): void {
  const bank = ctx.lib.peek(ref)
  if (!bank) return
  const ids = bank.preguntas.map((q) => q.id)
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
  }
  store.set(`konk.order.${ref}`, JSON.stringify(ids))
}

/** Filtro recordado de la lista de la derecha para un banco (etiqueta, dificultad, sin usar). */
export const listFilter = (ctx: Ctx, ref: string | null): QFilter => (ref ? cleanFilter(ctx.state.prefs.filters[`lista|${ref}`]) : emptyFilter())

/** Siguiente pregunta sin usar del banco (después de la actual), dentro del filtro de la lista. */
export function nextUnused(ctx: Ctx, ref: string | null, currentKey?: string): Question | undefined {
  const f = listFilter(ctx, ref)
  const list = orderedQuestions(ctx, ref).filter((q) => matchFilter(q, { ...f, unused: false, text: '' }))
  const i = currentKey ? list.findIndex((q) => questionKey(ref ?? '', q.id) === currentKey) : -1
  return [...list.slice(i + 1), ...list.slice(0, i + 1)].find((q) => !q.usada && questionKey(ref ?? '', q.id) !== currentKey)
}

/** Lista de preguntas a la derecha (banco, barajar, buscar). */
export function questionList(ctx: Ctx, tipo: LibType, onPick: (q: Question, ref: string) => void) {
  const bankSel = h('select', 'inp', { height: 34, flex: 'none' })
  const search = h('input', 'inp', { height: 34 })
  search.placeholder = 'Buscar pregunta'
  search.setAttribute('aria-label', 'Buscar pregunta')
  const items = h('div', 'items')
  const title = h('span', 'lbl', { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })
  const shuffle = btn(
    [icon(ICONS.shuffle, 14, '#ececef'), 'Barajar'],
    () => {
      const ref = bankFor(ctx, tipo)
      if (ref) shuffleBank(ctx, ref)
      render(ctx.state)
    },
    'b sm'
  )
  // en la escalera el orden del banco es el de los niveles: no se baraja
  if (tipo === 'escalera') shuffle.style.display = 'none'
  // partida mezclada: varios bancos o filtros a la vez
  const mix = btn(
    'Mezclar…',
    async () => {
      if (tipo !== 'test' && tipo !== 'sino') return
      const picks = await mixDialog(ctx, tipo)
      if (!picks) return
      const ref = await applyMix(ctx, tipo, picks)
      if (!ref) return
      clearOrder(ref)
      setBankFor(tipo, ref)
      ctx.toast(`Partida mezclada: ${picks.length} preguntas`)
      render(ctx.state)
    },
    'b sm'
  )
  mix.title = 'Partida mezclada: varios bancos, etiquetas o dificultades a la vez'
  if (tipo !== 'test' && tipo !== 'sino') mix.style.display = 'none'
  // reiniciar las usadas del banco elegido
  const resetUsed = btn(
    'Reiniciar usadas',
    async () => {
      const ref = bankFor(ctx, tipo)
      const bank = ctx.lib.peek(ref)
      if (!ref || !bank) return
      const ids = bank.preguntas.filter((x) => x.usada).map((x) => x.id)
      if (!ids.length) return ctx.toast('No hay preguntas usadas en este banco')
      if (!(await askConfirm(`¿Marcar las ${ids.length} preguntas usadas como sin usar?`, '', 'Reiniciar'))) return
      ctx.lib.markUsed(ref, ids, false)
    },
    'b sm ghost'
  )
  resetUsed.style.flex = 'none'
  bankSel.onchange = () => {
    setBankFor(tipo, bankSel.value || null)
    render(ctx.state)
  }
  search.oninput = () => render(ctx.state)
  // fila compacta de filtros (se recuerda por banco); en la escalera manda el orden de los escalones
  const tagSel = h('select', 'inp', { height: 30, fontSize: 12, flex: 1, minWidth: 0 })
  tagSel.setAttribute('aria-label', 'Etiqueta')
  const difSel = h('select', 'inp', { height: 30, fontSize: 12, flex: 1, minWidth: 0 })
  difSel.setAttribute('aria-label', 'Dificultad')
  const unusedBtn = h('button', 'chip', { height: 30, flex: 'none' }, ['Sin usar'])
  const setFilter = (patch: Partial<QFilter>) => {
    const ref = bankFor(ctx, tipo)
    if (!ref) return
    ctx.send({ type: 'setFilterPref', key: `lista|${ref}`, filter: { ...listFilter(ctx, ref), ...patch, text: '' } })
  }
  tagSel.onchange = () => setFilter({ tags: tagSel.value ? [tagSel.value] : [] })
  difSel.onchange = () => setFilter({ dif: difSel.value as QFilter['dif'] })
  unusedBtn.onclick = () => setFilter({ unused: !listFilter(ctx, bankFor(ctx, tipo)).unused })
  const filterRow = h('div', 'qfilters', { display: tipo === 'escalera' ? 'none' : 'flex', gap: 6 }, [tagSel, difSel, unusedBtn])
  const filterCount = h('span', 'mut', { fontSize: 11, display: 'none' })
  const el = h('div', 'pnl qlist', {}, [
    h('div', '', { display: 'flex', alignItems: 'center', gap: 8 }, [title, mix, shuffle]),
    bankSel,
    filterRow,
    filterCount,
    h('div', '', { display: 'flex', gap: 6 }, [search, resetUsed]),
    items,
    h('span', 'mut', { fontSize: 11 }, ['Tachadas: ya usadas (al revelarlas). ↺ o clic derecho para desmarcar.'])
  ])

  function render(s: GameState, current?: CurrentQuestion | null): void {
    const banks = ctx.lib.banksOf(tipo)
    const ref = bankFor(ctx, tipo)
    if (document.activeElement !== bankSel) {
      bankSel.replaceChildren(
        ...(banks.length ? [] : [h('option', '', {}, ['No hay bancos: créalos en Biblioteca'])]),
        ...banks.map((b) => {
          const o = h('option', '', {}, [`${b.nombre} (${b.count - b.used} sin usar)`])
          o.value = b.ref
          o.selected = b.ref === ref
          return o
        })
      )
    }
    const info = ctx.lib.info(ref)
    title.textContent = `Preguntas · ${info?.nombre ?? '-'}`
    const list = orderedQuestions(ctx, ref)
    const f: QFilter = tipo === 'escalera' ? { ...emptyFilter(), text: search.value } : { ...listFilter(ctx, ref), text: search.value }
    const opt = (sel: HTMLSelectElement, opts: [string, string][], value: string) => {
      if (document.activeElement === sel) return
      sel.replaceChildren(
        ...opts.map(([v, t]) => {
          const o = h('option', '', {}, [t])
          o.value = v
          o.selected = v === value
          return o
        })
      )
    }
    const tags = tagsOf(list)
    opt(tagSel, [['', tags.length ? 'Todas las etiquetas' : 'Sin etiquetas'], ...tags.map((t) => [t, t] as [string, string])], f.tags[0] ?? '')
    tagSel.disabled = !tags.length
    opt(difSel, [['', 'Cualquier dificultad'], ...DIFICULTADES.map((d) => [d, DIF_LABEL[d]] as [string, string])], f.dif)
    unusedBtn.classList.toggle('on', f.unused)
    const shown = list.map((x, i) => ({ x, i })).filter(({ x }) => matchFilter(x, f))
    filterCount.textContent = shown.length < list.length ? `${shown.length} de ${list.length} preguntas con este filtro` : ''
    filterCount.style.display = shown.length < list.length ? '' : 'none'
    items.replaceChildren(
      ...shown.map(({ x, i }) => {
        const isCur = current?.key === questionKey(ref ?? '', x.id)
        const unmark = () => ref && ctx.lib.markUsed(ref, [x.id], false)
        const undo = h('button', 'x', { flex: 'none', fontSize: 14 }, ['↺'])
        undo.title = 'Desmarcar como usada'
        undo.onclick = (e) => {
          e.stopPropagation()
          unmark()
        }
        const row = h('div', `ql${isCur ? ' cur' : x.usada ? ' used' : ''}`, {}, [h('span', 'n', {}, [String(i + 1)]), h('span', 'qx', {}, [x.enunciado]), ...(x.usada ? [undo] : [])])
        row.title = x.usada ? `${x.enunciado}\n(usada: clic derecho para desmarcarla)` : x.enunciado
        row.onclick = () => ref && onPick(x, ref)
        row.oncontextmenu = (e) => {
          if (!x.usada) return
          e.preventDefault()
          unmark()
        }
        return row
      })
    )
    if (ref && list.length && !shown.length) items.append(h('div', 'mut', { padding: 8, fontSize: 12 }, ['Ninguna pregunta cumple el filtro.']))
    if (ref && !list.length) items.append(h('div', 'mut', { padding: 8, fontSize: 12 }, [ctx.lib.peek(ref) ? 'Banco vacío: añade preguntas en Biblioteca.' : 'Cargando…']))
    void s
  }
  return { el, render }
}

/** Pasos del flujo (Pregunta · Opciones · Revelar · Siguiente). */
export function flowSteps(labels: string[], step: number): HTMLElement[] {
  return labels.map((t, i) => h('span', `stp${i < step ? ' done' : i === step ? ' cur' : ''}`, {}, [h('i', '', {}, [i < step ? '✓' : String(i + 1)]), t]))
}

/** Botón grande del siguiente paso. */
export function goButton(): { el: HTMLButtonElement; set(label: string, after: string, run: (() => void) | null, warm?: boolean): void } {
  const lab = h('b')
  const sub = h('span')
  const el = h('button', 'go', {}, [icon(ICONS.play, 30, '#fff'), h('span', 'lab', {}, [lab, sub]), h('span', 'spacer'), kbd('Espacio')])
  let action: (() => void) | null = null
  el.onclick = () => action?.()
  return {
    el,
    set(label, after, run, warm = false) {
      lab.textContent = label
      sub.textContent = after
      action = run
      el.disabled = !run
      el.classList.toggle('warm', warm)
    }
  }
}

/** Botones de las imágenes de la pregunta en curso (I pregunta, U respuesta, F pantalla completa). */
export function imageButtons(ctx: Ctx, cur: CurrentQuestion | null | undefined, send: (a: QuizAction) => void): HTMLElement[] {
  if (!cur) return []
  const q = cur.question
  const v = imageView({ ...cur, showAnswerImage: cur.showAnswerImage ?? null })
  const out: HTMLElement[] = []
  if (q.imagen)
    out.push(
      btn(
        v.qVisible ? 'Ocultar imagen' : q.imagen_modo === 'manual' ? 'Mostrar imagen' : cur.phase === 'ready' ? 'Imagen: sale sola' : 'Mostrar imagen',
        () => send({ type: 'quizToggleImage', which: 'q' }),
        `b ghost${v.qVisible ? ' on' : ''}`,
        'I'
      )
    )
  if (q.imagen_respuesta)
    out.push(
      btn(
        v.aVisible ? 'Ocultar imagen respuesta' : cur.phase === 'revealed' ? 'Mostrar imagen respuesta' : 'Imagen respuesta (al revelar)',
        () => send({ type: 'quizToggleImage', which: 'a' }),
        `b ghost${v.aVisible ? ' on' : ''}`,
        'U'
      )
    )
  if (q.imagen || q.imagen_respuesta) {
    const full = btn(v.full ? 'Quitar pantalla completa' : 'Pantalla completa', () => send({ type: 'quizImageFull' }), `b ghost${v.full ? ' on' : ''}`, 'F')
    full.disabled = !v.file
    out.push(full)
  }
  // la imagen que falta: buscarla
  const missing = [!q.imagen && q.imagen_sugerida, !q.imagen_respuesta && q.imagen_respuesta_sugerida].filter(Boolean) as string[]
  for (const m of missing) out.push(btn(`Falta imagen: buscar «${m.slice(0, 30)}»`, () => void window.konk.libSearchImage(m), 'b ghost warn'))
  void ctx
  return out
}

/** Una línea con el estado de las imágenes (para el panel de la pregunta). */
export function imageStatus(cur: CurrentQuestion): HTMLElement | null {
  const q = cur.question
  if (!q.imagen && !q.imagen_respuesta) return null
  const v = imageView({ ...cur, showAnswerImage: cur.showAnswerImage ?? null })
  const parts: string[] = []
  if (q.imagen) parts.push(`Imagen (${q.imagen_modo === 'manual' ? 'manual' : 'sale sola después del texto'}): ${v.qVisible && v.which === 'q' ? 'en el plató' : 'oculta'}`)
  if (q.imagen_respuesta) parts.push(`Imagen de la respuesta: ${v.which === 'a' ? 'en el plató' : cur.phase === 'revealed' ? 'oculta' : 'sale al revelar'}`)
  if (v.full) parts.push('a pantalla completa')
  return h('div', 'mut', { fontSize: 12 }, [parts.join(' · ')])
}

/** "Plató: ..." con el punto rojo. */
export function onAirLabel(s: GameState, game: QuizGameId | 'rosco', what: string): HTMLElement {
  const live = s.scene === 'juego' && s.liveGame === game
  return h('span', 'mut', { fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }, [
    h('span', 'dotlive', { background: live ? '#ff5a5f' : '#55555d' }),
    live ? `Plató: ${what}` : s.liveGame === game ? 'Plató: este juego, pero la escena en el aire es otra (F3)' : 'Este juego no está en el aire'
  ])
}

/** Acción de pregunta dirigida a un juego concreto. */
export const toGame = (game: QuizGameId, a: QuizAction): QuizAction => ({ ...a, game }) as QuizAction

/** Insignia "EN EL AIRE" o botón "Poner en el aire" (cabecera de cada pantalla de juego). */
export function airBadge(ctx: Ctx, s: GameState, game: QuizGameId | 'rosco'): HTMLElement {
  const onAir = s.scene === 'juego' && s.liveGame === game
  if (onAir) return h('span', 'air', { fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', display: 'inline-flex', alignItems: 'center', gap: 5 }, [h('span', 'dotlive'), 'EN EL AIRE'])
  return btn('Poner en el aire', () => ctx.send({ type: 'setLiveGame', game, scene: true }), 'b sm acc')
}

/** Controles del temporizador (independiente: nunca arranca solo). T mostrar/ocultar, Y play/pausa. */
export function timerControls(ctx: Ctx): { el: HTMLElement; update(s: GameState): void; toggleShow(): void; togglePlay(): void } {
  const el = h('div', '', { display: 'inline-flex', alignItems: 'center', gap: 6 })
  const toggleShow = () => ctx.send({ type: 'timerConfig', patch: { enabled: !ctx.state.quiz.timer.enabled } })
  const togglePlay = () => {
    const t = ctx.state.quiz.timer
    ctx.send(t.endsAt !== null ? { type: 'timerPause', now: Date.now() } : { type: 'timerStart', now: Date.now() })
  }
  const label = h('span', 'mut', { fontSize: 12, minWidth: 92 })
  const left = (s: GameState) => {
    const t = s.quiz.timer
    const ms = t.endsAt !== null ? Math.max(0, t.endsAt - Date.now()) : (t.remainingMs ?? t.seconds * 1000)
    return Math.ceil(ms / 1000)
  }
  setInterval(() => {
    const s = ctx.state
    if (el.isConnected && s?.quiz.timer.endsAt !== null) label.textContent = `Reloj · ${left(s)} s`
  }, 250)
  return {
    el,
    toggleShow,
    togglePlay,
    update(s) {
      const t = s.quiz.timer
      label.textContent = `Reloj · ${left(s)} s`
      el.replaceChildren(
        label,
        btn(t.enabled ? 'Ocultar reloj' : 'Mostrar reloj', toggleShow, `b sm ghost${t.enabled ? ' on' : ''}`, 'T'),
        btn(t.endsAt !== null ? 'Pausar' : t.remainingMs !== null ? 'Seguir' : 'Arrancar', togglePlay, `b sm ghost${t.endsAt !== null ? ' on' : ''}`, 'Y'),
        btn('Reiniciar', () => ctx.send({ type: 'timerReset' }), 'b sm ghost')
      )
    }
  }
}

/** Tras corregir la respuesta en directo: "¿Guardar el cambio en el banco?" (Sí / Solo para esta partida). */
export async function askSaveFix(ctx: Ctx, cur: CurrentQuestion, fix: (q: Question) => Question): Promise<void> {
  const bank = ctx.lib.peek(cur.bankFile)
  if (!bank || !bank.preguntas.some((q) => q.id === cur.question.id)) return
  let save = false
  await openDialog(
    '¿Guardar el cambio en el banco?',
    (close) => [
      h('span', 'mut', { fontSize: 13 }, [`Pregunta: «${cur.question.enunciado.slice(0, 120)}»`]),
      h('div', 'dlg-actions', {}, [
        btn('Solo para esta partida', close, 'b'),
        btn(
          'Sí, guardar en el banco',
          () => {
            save = true
            close()
          },
          'b acc'
        )
      ])
    ],
    520
  )
  if (!save) return
  const fresh = ctx.lib.peek(cur.bankFile)
  if (!fresh) return
  ctx.lib.update(cur.bankFile, { ...fresh, preguntas: fresh.preguntas.map((q) => (q.id === cur.question.id ? fix(q) : q)) })
  ctx.toast('Guardado en el banco')
}
