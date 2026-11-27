// Formato del archivo .konkursox (un zip): documentos/... (toda la carpeta Documentos\KONKURSOX),
// config/estado.json (configuración y preferencias), config/mando.json y la cabecera konkursox.json.
// Sin Electron: lo usan «Exportar todo» / «Importar» (portable.ts) y los tests.
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import yauzl from 'yauzl'
import yazl from 'yazl'

export const FORMAT = 'konkursox'
export const FORMAT_VERSION = 1

export interface ArchiveInfo {
  createdAt: string
  appVersion: string
  files: number
  bytes: number
  hasKey: boolean
  computer?: string
}

export function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile()) out.push(p)
  }
  return out
}

// lo que ya va comprimido (audio, vídeo, imágenes) se guarda tal cual: más rápido y ocupa lo mismo
const STORED = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.webm', '.mp4', '.mov', '.m4v', '.mkv', '.ogv', '.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.woff2', '.zip'])
export const inside = (parent: string, child: string): boolean => {
  const r = relative(parent, child)
  return !!r && !r.startsWith('..') && !isAbsolute(r)
}

export interface PackInput {
  /** Documentos\KONKURSOX */
  root: string
  /** carpeta de música fuera de root (va a documentos/audio/) */
  audioDir?: string | null
  appVersion: string
  estado: unknown
  mando: { ablyKey?: string | null } & Record<string, unknown>
}

/** Escribe el .konkursox. */
export async function packArchive(dest: string, input: PackInput): Promise<ArchiveInfo> {
  const zip = new yazl.ZipFile()
  const { root, audioDir } = input
  const entries: { abs: string; name: string }[] = walk(root).map((abs) => ({ abs, name: 'documentos/' + relative(root, abs).split(sep).join('/') }))
  if (audioDir && existsSync(audioDir) && !inside(root, audioDir) && resolve(audioDir) !== resolve(root)) {
    const taken = new Set(entries.map((e) => e.name.toLowerCase()))
    for (const abs of walk(audioDir)) {
      const name = 'documentos/audio/' + relative(audioDir, abs).split(sep).join('/')
      if (!taken.has(name.toLowerCase())) entries.push({ abs, name })
    }
  }
  let bytes = 0
  for (const e of entries) {
    bytes += statSync(e.abs).size
    zip.addFile(e.abs, e.name, { compress: !STORED.has(extname(e.abs).toLowerCase()) })
  }
  const info: ArchiveInfo = { createdAt: new Date().toISOString(), appVersion: input.appVersion, files: entries.length, bytes, hasKey: !!input.mando.ablyKey }
  zip.addBuffer(Buffer.from(JSON.stringify({ format: FORMAT, version: FORMAT_VERSION, ...info }, null, 2)), 'konkursox.json')
  zip.addBuffer(Buffer.from(JSON.stringify(input.estado, null, 2)), 'config/estado.json')
  zip.addBuffer(Buffer.from(JSON.stringify(input.mando, null, 2)), 'config/mando.json')
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = dest + '.part'
  await new Promise<void>((ok, ko) => {
    const out = createWriteStream(tmp)
    out.on('close', () => ok())
    out.on('error', ko)
    zip.outputStream.on('error', ko)
    zip.outputStream.pipe(out)
    zip.end()
  })
  rmSync(dest, { force: true })
  renameSync(tmp, dest)
  return info
}

// ---------------------------------------------------------------- leer un .konkursox

const openZip = (file: string) => new Promise<yauzl.ZipFile>((ok, ko) => yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, z) => (err || !z ? ko(err ?? new Error('zip')) : ok(z))))

function readEntry(z: yauzl.ZipFile, e: yauzl.Entry): Promise<Buffer> {
  return new Promise((ok, ko) =>
    z.openReadStream(e, (err, s) => {
      if (err || !s) return ko(err ?? new Error('zip'))
      const parts: Buffer[] = []
      s.on('data', (c: Buffer) => parts.push(c))
      s.on('end', () => ok(Buffer.concat(parts)))
      s.on('error', ko)
    })
  )
}

function pipeEntry(z: yauzl.ZipFile, e: yauzl.Entry, to: string): Promise<void> {
  return new Promise((ok, ko) =>
    z.openReadStream(e, (err, s) => {
      if (err || !s) return ko(err ?? new Error('zip'))
      mkdirSync(dirname(to), { recursive: true })
      const out = createWriteStream(to)
      out.on('close', () => ok())
      out.on('error', ko)
      s.on('error', ko)
      s.pipe(out)
    })
  )
}

/** Recorre las entradas del zip una a una. */
async function eachEntry(file: string, fn: (z: yauzl.ZipFile, e: yauzl.Entry) => Promise<void>): Promise<void> {
  const z = await openZip(file)
  try {
    await new Promise<void>((ok, ko) => {
      z.on('entry', (e: yauzl.Entry) => {
        fn(z, e).then(() => z.readEntry(), ko)
      })
      z.on('end', () => ok())
      z.on('error', ko)
      z.readEntry()
    })
  } finally {
    z.close()
  }
}

/** Lee la cabecera de un .konkursox (para avisar antes de importar). */
export async function inspectArchive(file: string): Promise<ArchiveInfo> {
  let info: ArchiveInfo | null = null
  await eachEntry(file, async (z, e) => {
    if (e.fileName === 'konkursox.json') {
      const m = JSON.parse((await readEntry(z, e)).toString('utf8'))
      if (m.format !== FORMAT) throw new Error('No es un archivo de KONKURSOX')
      info = { createdAt: m.createdAt, appVersion: m.appVersion, files: m.files, bytes: m.bytes, hasKey: !!m.hasKey }
    }
  })
  if (!info) throw new Error('No es un archivo de KONKURSOX (le falta la cabecera)')
  return info
}

const rmDir = (p: string) => rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })

/** Descomprime la carpeta de datos en `staging` y devuelve la configuración. Si algo falla, borra staging. */
export async function unpackArchive(file: string, staging: string): Promise<{ estado: unknown; mando: unknown }> {
  await inspectArchive(file)
  rmDir(staging)
  mkdirSync(staging, { recursive: true })
  let estado: unknown = null
  let mando: unknown = null
  try {
    await eachEntry(file, async (z, e) => {
      const name = e.fileName
      if (name.endsWith('/')) return
      if (name === 'config/estado.json') estado = JSON.parse((await readEntry(z, e)).toString('utf8'))
      else if (name === 'config/mando.json') mando = JSON.parse((await readEntry(z, e)).toString('utf8'))
      else if (name.startsWith('documentos/')) {
        const to = resolve(staging, name.slice('documentos/'.length))
        // nada fuera de la carpeta (rutas con ".." o absolutas en un zip manipulado)
        if (!inside(staging, to)) return
        await pipeEntry(z, e, to)
      }
    })
  } catch (err) {
    rmDir(staging)
    throw err
  }
  if (!estado) {
    rmDir(staging)
    throw new Error('Al archivo le falta la configuración')
  }
  return { estado, mando }
}
