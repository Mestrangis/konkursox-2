// Preparar la escalera: preguntas de cualquier banco de Tipo test o Sí o no (o un banco de escalera ya guardado), en orden.
import { DIF_LABEL, DIFICULTADES, isPlayable, type Question } from '../../../shared/questions'
import { byDifficulty, cleanFilter, isFiltering, matchFilter, tagsOf, type QFilter } from '../../../shared/qfilter'
import { TRIVIA_DISCARDED_FILE } from '../../../shared/trivia'
import type { LadderPick } from '../../../shared/quiz'
import { btn, h, openDialog, type Ctx } from '../ui'
import { mixDialog } from './mix'

/** Pregunta de una entrada del plan (null si ya no existe o el banco no se ha leído). */
export function planQuestion(ctx: Ctx, pick: LadderPick): Question | null {
  return ctx.lib.peek(pick.ref)?.preguntas.find((q) => q.id === pick.id) ?? null
}

export async function editLadderPlan(ctx: Ctx): Promise<void> {
  const sources = [...ctx.lib.banksOf('test'), ...ctx.lib.banksOf('sino')]
  const saved = ctx.lib.banksOf('escalera')
  // lee todos los bancos antes de abrir
  await Promise.all([...sources, ...saved].map((b) => ctx.lib.get(b.ref)))
  let plan: LadderPick[] = [...ctx.state.quiz.ladder.plan]
  const levels = ctx.state.quiz.ladder.levels.length
  /** "*" = todos los bancos (sin las descartadas de la Trivia) o un banco */
  let srcRef = '*'
  // filtros como en la Biblioteca, recordados por banco
  const fkey = () => `escalera|${srcRef}`
  let filt: QFilter = cleanFilter(ctx.state.prefs.filters[fkey()])
  const saveFilter = () => ctx.send({ type: 'setFilterPref', key: fkey(), filter: { ...filt, text: '' } })
  const chosen = new Set<string>()
  const LIMIT = 300

  const listEl = h('div', '', { display: 'flex', flexDirection: 'column', gap: 4, overflow: 'auto', maxHeight: 460, minHeight: 200 })
  const pickEl = h('div', '', { display: 'flex', flexDirection: 'column', gap: 4, overflow: 'auto', maxHeight: 400 })
  const count = h('span', 'mut', { fontSize: 12 })

  let dragFrom = -1
  function paintPlan(): void {
    count.textContent = `${plan.length} preguntas · la escalera tiene ${levels} escalones${plan.length < levels ? ` · faltan ${levels - plan.length}` : ''}`
    listEl.replaceChildren(
      ...plan.map((p, i) => {
        const q = planQuestion(ctx, p)
        const row = h('div', 'pnl', { padding: '6px 8px', display: 'flex', alignItems: 'center', gap: 8, cursor: 'grab', background: i < levels ? '' : '#2a1d1d' }, [
          h('span', 'nm', { flex: 'none' }, [`${i + 1}`]),
          h('span', '', { flex: 1, minWidth: 0, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, [q?.enunciado ?? '(pregunta borrada)']),
          h('span', 'mut', { fontSize: 11, flex: 'none' }, [q?.tipo === 'sino' ? 'Sí/No' : (ctx.lib.info(p.ref)?.nombre ?? '')]),
          (() => {
            const x = h('button', 'x', {}, ['×'])
            x.title = 'Quitar de la escalera'
            x.onclick = () => {
              plan.splice(i, 1)
              paintPlan()
              paintPick()
            }
            return x
          })()
        ])
        row.draggable = true
        row.ondragstart = () => (dragFrom = i)
        row.ondragover = (e) => e.preventDefault()
        row.ondrop = (e) => {
          e.preventDefault()
          if (dragFrom < 0 || dragFrom === i) return
          const [m] = plan.splice(dragFrom, 1)
          plan.splice(i, 0, m)
          dragFrom = -1
          paintPlan()
        }
        return row
      })
    )
    if (!plan.length)
      listEl.append(h('div', 'mut', { padding: 12, fontSize: 13 }, ['Añade preguntas desde la derecha, o carga un banco de escalera guardado. Arrastra para ordenarlas (1 = la más fácil).']))
  }

  const keyOf = (ref: string, id: string) => `${ref}::${id}`
  const scope = () => (srcRef === '*' ? sources.filter((b) => b.file !== TRIVIA_DISCARDED_FILE) : sources.filter((b) => b.ref === srcRef))
  /** preguntas del ámbito que no están ya en la escalera */
  function candidates(): { ref: string; q: Question }[] {
    const inPlan = new Set(plan.map((p) => keyOf(p.ref, p.id)))
    return scope().flatMap((b) => (ctx.lib.peek(b.ref)?.preguntas ?? []).filter((q) => isPlayable(q) && !inPlan.has(keyOf(b.ref, q.id))).map((q) => ({ ref: b.ref, q })))
  }
  /** añade (ordenadas de fácil a difícil, detrás de las que ya hay) */
  function add(items: { ref: string; q: Question }[]): void {
    if (!items.length) return ctx.toast('No hay preguntas que añadir')
    for (const it of byDifficulty(items, (x) => x.q)) plan.push({ ref: it.ref, id: it.q.id })
    for (const it of items) chosen.delete(keyOf(it.ref, it.q.id))
    paintPlan()
    paintPick()
  }

  const chipsEl = h('div', '', { display: 'flex', flexDirection: 'column', gap: 4 })
  const actionsEl = h('div', '', { display: 'flex', gap: 6, flexWrap: 'wrap' })
  function paintPick(): void {
    const all = candidates()
    const shown = all.filter((x) => matchFilter(x.q, filt))
    const chip = (label: string, on: boolean, act: () => void, n?: number) => {
      const c = h('button', `chip${on ? ' on' : ''}`, {}, [label, ...(n === undefined ? [] : [h('span', 'chip-n', {}, [String(n)])])])
      c.onclick = () => {
        act()
        saveFilter()
        paintPick()
      }
      return c
    }
    // etiquetas / categorías del ámbito, con cuántas quedan de cada una con el resto de filtros
    const count = new Map<string, number>()
    for (const x of all) if (matchFilter(x.q, { ...filt, tags: [] })) for (const t of x.q.etiquetas ?? []) count.set(t, (count.get(t) ?? 0) + 1)
    const tags = tagsOf(all.map((x) => x.q))
    chipsEl.replaceChildren(
      ...(tags.length
        ? [
            h('div', 'chips', { maxHeight: 76, overflow: 'auto' }, [
              chip('Todas', !filt.tags.length, () => (filt.tags = [])),
              ...tags.map((t) => chip(t, filt.tags.includes(t), () => (filt.tags = filt.tags.includes(t) ? filt.tags.filter((x) => x !== t) : [...filt.tags, t]), count.get(t) ?? 0))
            ])
          ]
        : []),
      h('div', 'chips', {}, [
        chip('Cualquier dificultad', !filt.dif, () => (filt.dif = '')),
        ...DIFICULTADES.map((d) => chip(DIF_LABEL[d], filt.dif === d, () => (filt.dif = filt.dif === d ? '' : d))),
        chip('Sin usar', filt.unused, () => (filt.unused = !filt.unused)),
        chip('Falta imagen', filt.noImage, () => (filt.noImage = !filt.noImage))
      ])
    )
    const missing = levels - plan.length
    const n = missing > 0 ? missing : levels
    const picked = shown.filter((x) => chosen.has(keyOf(x.ref, x.q.id)))
    actionsEl.replaceChildren(
      ...(picked.length ? [btn(`Añadir las elegidas (${picked.length})`, () => add(picked), 'b sm acc')] : []),
      btn(`Añadir las filtradas (${shown.length})`, () => add(shown), 'b sm'),
      btn(
        `Añadir ${n} al azar de las filtradas`,
        () => {
          const a = [...shown]
          for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1))
            ;[a[i], a[j]] = [a[j], a[i]]
          }
          add(a.slice(0, n))
        },
        'b sm'
      )
    )
    const many = srcRef === '*'
    pickEl.replaceChildren(
      ...shown.slice(0, LIMIT).map((x) => {
        const k = keyOf(x.ref, x.q.id)
        const chk = h('input', 'chk')
        chk.type = 'checkbox'
        chk.checked = chosen.has(k)
        chk.setAttribute('aria-label', 'Elegir esta pregunta')
        chk.onchange = () => {
          if (chk.checked) chosen.add(k)
          else chosen.delete(k)
          paintPick()
        }
        const meta = [x.q.dificultad ? DIF_LABEL[x.q.dificultad] : '', ...(x.q.etiquetas ?? []).slice(0, 1), many ? (ctx.lib.info(x.ref)?.nombre ?? '') : '', x.q.usada ? 'usada' : '']
          .filter(Boolean)
          .join(' · ')
        const row = h('label', '', { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 2px', cursor: 'pointer' }, [
          chk,
          h('span', '', { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1, opacity: x.q.usada ? 0.55 : 1 }, [
            h('span', '', { fontSize: 13 }, [x.q.enunciado]),
            h('span', 'mut', { fontSize: 11 }, [meta])
          ]),
          btn('Añadir', () => add([x]), 'b sm ghost')
        ])
        return row
      })
    )
    if (shown.length > LIMIT) pickEl.append(h('div', 'mut', { padding: 8, fontSize: 12 }, [`y ${shown.length - LIMIT} más: usa los filtros para verlas`]))
    if (!shown.length) pickEl.append(h('div', 'mut', { padding: 10, fontSize: 13 }, [all.length ? 'Ninguna pregunta cumple los filtros.' : 'No hay más preguntas jugables aquí.']))
    clearBtn.style.display = isFiltering(filt) ? '' : 'none'
  }

  const srcSel = h('select', 'inp')
  const allOpt = h('option', '', {}, ['Todos los bancos (sin las descartadas)'])
  allOpt.value = '*'
  srcSel.append(allOpt)
  for (const b of sources) {
    const o = h('option', '', {}, [`${b.tipo === 'sino' ? 'Sí o no' : 'Test'} · ${b.nombre} (${b.count})`])
    o.value = b.ref
    srcSel.append(o)
  }
  srcSel.value = srcRef
  srcSel.onchange = () => {
    srcRef = srcSel.value
    const text = filt.text
    filt = { ...cleanFilter(ctx.state.prefs.filters[fkey()]), text }
    chosen.clear()
    paintPick()
  }
  const search = h('input', 'inp', { flex: 1, minWidth: 0 })
  search.placeholder = 'Buscar'
  search.oninput = () => {
    filt.text = search.value
    paintPick()
  }
  const clearBtn = btn(
    'Quitar filtros',
    () => {
      filt = { tags: [], dif: '', unused: false, noImage: false, text: '' }
      search.value = ''
      saveFilter()
      paintPick()
    },
    'b sm ghost'
  )
  const savedSel = h('select', 'inp', { flex: 'none' })
  savedSel.append(h('option', '', {}, [saved.length ? 'Cargar un banco de escalera guardado…' : 'No hay bancos de escalera guardados']))
  ;(savedSel.firstChild as HTMLOptionElement).value = ''
  for (const b of saved) {
    const o = h('option', '', {}, [`${b.nombre} (${b.count})`])
    o.value = b.ref
    savedSel.append(o)
  }
  savedSel.onchange = () => {
    const bank = ctx.lib.peek(savedSel.value)
    if (!bank) return
    plan = bank.preguntas.filter(isPlayable).map((q) => ({ ref: savedSel.value, id: q.id }))
    savedSel.value = ''
    paintPlan()
    paintPick()
  }

  paintPlan()
  paintPick()
  await openDialog(
    'Preguntas de la escalera',
    (close) => [
      h('div', '', { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }, [
        h('div', '', { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }, [
          h('span', 'lbl', {}, ['En orden (escalón 1 arriba)']),
          savedSel,
          count,
          listEl,
          h('div', '', { display: 'flex', gap: 8 }, [
            btn(
              'Mezclar…',
              async () => {
                // la mezcla abre su propio diálogo: este se cierra y se vuelve a abrir con el plan nuevo
                close()
                const picks = await mixDialog(ctx, 'escalera')
                if (picks?.length) {
                  ctx.send({ type: 'ladderSetPlan', plan: picks.map((x) => ({ ref: x.ref, id: x.q.id })) })
                  ctx.toast(`Escalera: ${picks.length} preguntas de fácil a difícil`)
                } else if (picks) ctx.toast('No hay preguntas sin usar que cumplan eso')
                void editLadderPlan(ctx)
              },
              'b sm acc'
            ),
            btn(
              'Vaciar',
              () => {
                plan = []
                paintPlan()
                paintPick()
              },
              'b sm ghost'
            )
          ])
        ]),
        h('div', '', { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }, [
          h('span', 'lbl', {}, ['Añadir de Tipo test o Sí o no']),
          srcSel,
          chipsEl,
          h('div', '', { display: 'flex', gap: 6 }, [search, clearBtn]),
          actionsEl,
          pickEl
        ])
      ]),
      h('div', 'dlg-actions', {}, [
        btn('Cancelar', close, 'b'),
        btn(
          'Guardar',
          () => {
            ctx.send({ type: 'ladderSetPlan', plan })
            close()
          },
          'b acc'
        )
      ])
    ],
    1040
  )
}
