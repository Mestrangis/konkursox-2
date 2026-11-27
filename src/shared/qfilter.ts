// Filtros de preguntas compartidos: Biblioteca, «Preparar preguntas» de la escalera, lista de la derecha
// en los juegos y el mando. Se recuerdan por banco en el estado (y viajan con «Exportar todo»).
import { missingImage, normText, type Dificultad, type Question } from './questions'

export interface QFilter {
  /** etiquetas / categorías elegidas (vale cualquiera de ellas); vacío = todas */
  tags: string[]
  dif: '' | Dificultad
  /** solo las que no se han usado */
  unused: boolean
  /** solo las que tienen una imagen sugerida sin poner */
  noImage: boolean
  text: string
}

export const emptyFilter = (): QFilter => ({ tags: [], dif: '', unused: false, noImage: false, text: '' })

export function cleanFilter(v: unknown): QFilter {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<QFilter>
  return {
    tags: Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === 'string') : [],
    dif: o.dif === 'facil' || o.dif === 'media' || o.dif === 'dificil' ? o.dif : '',
    unused: o.unused === true,
    noImage: o.noImage === true,
    text: typeof o.text === 'string' ? o.text : ''
  }
}

export const isFiltering = (f: QFilter): boolean => !!(f.tags.length || f.dif || f.unused || f.noImage || f.text.trim())

export function matchFilter(q: Question, f: QFilter): boolean {
  if (f.tags.length && !(q.etiquetas ?? []).some((t) => f.tags.includes(t))) return false
  if (f.dif && q.dificultad !== f.dif) return false
  if (f.unused && q.usada) return false
  if (f.noImage && !missingImage(q)) return false
  if (f.text.trim()) {
    const t = normText(f.text)
    if (!normText([q.enunciado, ...q.opciones, q.autor ?? '', q.nota_presentador ?? '', ...(q.etiquetas ?? [])].join(' ')).includes(t)) return false
  }
  return true
}

/** Etiquetas de un conjunto de preguntas, en orden alfabético. */
export const tagsOf = (qs: Question[]): string[] => [...new Set(qs.flatMap((q) => q.etiquetas ?? []))].sort((a, b) => a.localeCompare(b, 'es'))

const DIF_ORDER: Record<string, number> = { facil: 0, media: 1, '': 1, dificil: 2 }
/** De fácil a difícil (estable: dentro de cada dificultad se respeta el orden de entrada). */
export function byDifficulty<T>(items: T[], q: (x: T) => Question): T[] {
  return items
    .map((x, i) => ({ x, i }))
    .sort((a, b) => DIF_ORDER[q(a.x).dificultad ?? ''] - DIF_ORDER[q(b.x).dificultad ?? ''] || a.i - b.i)
    .map((y) => y.x)
}
