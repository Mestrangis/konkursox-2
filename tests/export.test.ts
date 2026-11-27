// «Exportar todo» y «Importar»: lo que sale de una carpeta llega igual a otra.
// Usa una copia de la carpeta real (Documentos\KONKURSOX\preguntas) si existe; si no (CI), una de prueba.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { packArchive, unpackArchive, walk } from '../src/main/archive'
import { hydrate, persistable } from '../src/shared/state'

const REAL = join(homedir(), 'Documents', 'KONKURSOX', 'preguntas')
const TRIVIA = join(__dirname, '..', 'resources', 'trivia')
const tmp = mkdtempSync(join(tmpdir(), 'konk-export-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''))
const tree = (root: string) => new Map(walk(root).map((p) => [relative(root, p).split(sep).join('/'), createHash('sha1').update(readFileSync(p)).digest('hex')]))
const questions = (root: string) =>
  walk(join(root, 'preguntas'))
    .filter((p) => p.endsWith('.json') && !p.includes(`${sep}_`))
    .flatMap((p) => {
      try {
        const b = readJson(p)
        return Array.isArray(b.preguntas) ? b.preguntas : []
      } catch {
        return []
      }
    })

function makeSource(): string {
  const root = join(tmp, 'origen', 'KONKURSOX')
  const pre = join(root, 'preguntas')
  if (existsSync(REAL) && !process.env.CI) cpSync(REAL, pre, { recursive: true })
  else {
    // carpeta de prueba: el pack de Trivia instalado, una pregunta usada y una imagen
    for (const t of ['test', 'sino']) cpSync(join(TRIVIA, t), join(pre, t), { recursive: true })
    const f = join(pre, 'test', 'opentdb-trivia.json')
    const b = readJson(f)
    b.preguntas[0].usada = '2026-11-27'
    b.preguntas[1].imagen = 'foto.png'
    writeFileSync(f, JSON.stringify(b, null, 2))
    mkdirSync(join(pre, 'imagenes'), { recursive: true })
    writeFileSync(join(pre, 'imagenes', 'foto.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  }
  // una partida mezclada guardada (apunta a las preguntas originales)
  const trivia = readJson(join(pre, 'test', 'opentdb-trivia.json'))
  const picks = trivia.preguntas.slice(0, 3)
  writeFileSync(
    join(pre, 'test', 'partida-mezclada-prueba.json'),
    JSON.stringify(
      {
        formato: 'konkursox-banco',
        version: 1,
        nombre: 'Partida mezclada',
        mezcla: true,
        preguntas: picks.map((q: { id: string }, i: number) => ({ ...q, id: `m${i + 1}`, origen: { ref: 'test/opentdb-trivia.json', id: q.id } }))
      },
      null,
      2
    )
  )
  return root
}

describe('Exportar todo e Importar', () => {
  it('lleva la Trivia, las etiquetas, las usadas, las imágenes, los filtros y las partidas mezcladas a otra carpeta', async () => {
    const root = makeSource()
    // configuración con filtros recordados y recetas de «Mezclar…»
    const st = hydrate({
      prefs: {
        filters: {
          'lista|test/opentdb-trivia.json': { tags: ['Cine', 'Videojuegos'], dif: 'dificil', unused: true, noImage: false, text: '' },
          'escalera|*': { tags: ['Geografía'], dif: 'facil', unused: false, noImage: true, text: '' }
        },
        mixes: { test: [{ src: 'c:Videojuegos', dif: 'dificil', count: 10 }], escalera: [{ src: 'c:*', dif: '', count: 15 }] }
      }
    })
    const estado = persistable(st)
    const file = join(tmp, 'concurso.konkursox')
    const info = await packArchive(file, { root, appVersion: '0.9.3', estado, mando: { ablyKey: 'clave-de-prueba', channel: 'konk-x' } })
    expect(info.files).toBe(walk(root).length)
    expect(info.hasKey).toBe(true)

    const dest = join(tmp, 'otro-ordenador', 'KONKURSOX')
    const got = await unpackArchive(file, dest)

    // los mismos archivos, byte a byte
    const a = tree(root)
    const b = tree(dest)
    expect([...b.keys()].sort()).toEqual([...a.keys()].sort())
    for (const [k, h] of a) expect(b.get(k), k).toBe(h)

    // Trivia y descartadas, con categoría (etiqueta) y dificultad
    for (const t of ['test', 'sino'])
      for (const f of ['opentdb-trivia.json', 'opentdb-descartadas.json']) {
        const bank = readJson(join(dest, 'preguntas', t, f))
        expect(bank.grupo).toBe('Trivia')
        expect(bank.preguntas.length).toBeGreaterThan(0)
        expect(bank.preguntas.every((q: { etiquetas?: string[]; dificultad?: string }) => q.etiquetas?.length && q.dificultad)).toBe(true)
      }
    // usadas, imágenes y partida mezclada
    const used = (r: string) => questions(r).filter((q: { usada?: string }) => q.usada).length
    expect(used(dest)).toBe(used(root))
    expect(used(dest)).toBeGreaterThan(0)
    const imgs = (r: string) => walk(join(r, 'preguntas', 'imagenes')).length
    expect(imgs(dest)).toBe(imgs(root))
    expect(imgs(dest)).toBeGreaterThan(0)
    const mix = readJson(join(dest, 'preguntas', 'test', 'partida-mezclada-prueba.json'))
    expect(mix.mezcla).toBe(true)
    expect(mix.preguntas[0].origen.ref).toBe('test/opentdb-trivia.json')

    // configuración: filtros recordados y recetas de mezcla iguales; la clave del mando también
    const back = hydrate(got.estado)
    expect(back.prefs).toEqual(st.prefs)
    expect(persistable(back)).toEqual(estado)
    expect(got.mando).toEqual({ ablyKey: 'clave-de-prueba', channel: 'konk-x' })
  }, 60_000)
})
