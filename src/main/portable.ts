// Llevar el concurso a otro ordenador: un único archivo .konkursox (zip) con toda la carpeta
// Documentos\KONKURSOX y toda la configuración del programa (incluida la clave del mando).
// También "Borrar mis datos de este ordenador" (deja el programa como recién instalado).
import { cpSync, existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, session } from 'electron'
import { persistable } from '../shared/state'
import { packArchive, unpackArchive, walk, type ArchiveInfo } from './archive'
import { byeRemote, remoteCfgRaw, replaceRemoteCfg, stopRemote } from './remote'
import type { RemoteCfg } from './remoteCfg'
import { flushSave, freezeStore, getState } from './store'
import { getPanel, getPlato } from './windows'

export { inspectArchive, type ArchiveInfo } from './archive'
export const docsDir = (): string => join(app.getPath('documents'), 'KONKURSOX')
export const statePath = (): string => join(app.getPath('userData'), 'konkursox-state.json')

/** ¿Es la primera vez en este ordenador? (ni configuración ni carpeta de datos). Se mira antes de crear nada. */
export function isFreshInstall(): boolean {
  return !existsSync(statePath()) && !existsSync(docsDir())
}

/** Exporta todo a un archivo .konkursox (carpeta de datos, configuración con las preferencias y el mando). */
export async function exportAll(dest: string): Promise<ArchiveInfo> {
  flushSave()
  const st = getState()
  return packArchive(dest, { root: docsDir(), audioDir: st.audio.dir, appVersion: app.getVersion(), estado: persistable(st), mando: remoteCfgRaw() as unknown as Record<string, unknown> })
}

/** Quita ventanas que puedan tener archivos abiertos (vídeos del plató) antes de tocar la carpeta. */
function releaseFiles(): void {
  stopRemote()
  getPlato()?.destroy()
}

const rmDir = (p: string) => rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })

/**
 * Importa un .konkursox: primero lo descomprime aparte (si algo falla, no se ha tocado nada),
 * luego cambia la carpeta de datos y la configuración, y reinicia el programa.
 */
export async function importAll(file: string): Promise<void> {
  const root = docsDir()
  const staging = root + '.importando'
  const { estado, mando: m } = await unpackArchive(file, staging)
  const mando = (m ?? null) as RemoteCfg | null

  // a partir de aquí se sustituye lo de este ordenador
  freezeStore()
  releaseFiles()
  const old = root + '.anterior'
  rmDir(old)
  try {
    if (existsSync(root)) renameSync(root, old)
  } catch {
    // la carpeta está abierta en el Explorador (no se puede renombrar): se vacía en su sitio
    for (const e of readdirSync(root)) rmDir(join(root, e))
  }
  try {
    if (existsSync(root)) {
      cpSync(staging, root, { recursive: true })
      rmDir(staging)
    } else renameSync(staging, root)
  } catch (err) {
    // si no se pudo dejar en su sitio, se recupera lo que había
    if (!existsSync(root) && existsSync(old)) renameSync(old, root)
    throw err
  }
  rmDir(old)
  // la música viaja dentro de Documentos\KONKURSOX\audio: la carpeta del otro ordenador no existe aquí
  const st = estado as { audio?: { dir?: string | null } }
  if (st.audio) st.audio.dir = null
  writeFileSync(statePath(), JSON.stringify(estado, null, 2), 'utf8')
  replaceRemoteCfg(mando)
  restart()
}

/** Borra todo lo de este ordenador: carpeta de datos, configuración, clave del mando y datos del panel. */
export async function wipeAll(): Promise<void> {
  await byeRemote()
  freezeStore()
  releaseFiles()
  rmDir(docsDir())
  rmDir(docsDir() + '.importando')
  rmDir(docsDir() + '.anterior')
  replaceRemoteCfg(null)
  for (const f of [statePath(), statePath() + '.tmp']) rmSync(f, { force: true })
  // preferencias del panel (pestañas, bancos elegidos...) y caché
  await session.defaultSession.clearStorageData()
  await session.defaultSession.clearCache()
  restart()
}

function restart(): void {
  getPanel()?.destroy()
  app.relaunch()
  app.exit(0)
}

/** Para la ventana de exportar: tamaño aproximado de lo que se va a guardar. */
export function exportSize(): { files: number; bytes: number } {
  const files = walk(docsDir())
  return { files: files.length, bytes: files.reduce((a, f) => a + statSync(f).size, 0) }
}
