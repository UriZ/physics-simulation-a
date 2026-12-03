import type { Scene } from '../core'

/** The benchmark scenes, in menu order. Filenames are fixed by the spec. */
export const SCENE_FILES = [
  '01-projectile',
  '02-stack',
  '03-ramp-friction',
  '04-pendulum',
  '05-newtons-cradle',
  '06-attractor',
  '07-domino-rules',
  '08-stress-300',
] as const

const SCENE_BASE = 'scenes/'

/** Resolve a scene reference from the menu or from ?scene= to a URL. */
export function sceneUrl(ref: string): string {
  if (/^(https?:)?\/\//.test(ref) || ref.startsWith('/') || ref.includes('/')) return ref
  const stem = ref.replace(/\.json$/i, '')
  return `${SCENE_BASE}${stem}.json`
}

export async function fetchScene(ref: string): Promise<Scene> {
  const url = new URL(sceneUrl(ref), document.baseURI).toString()
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const text = await res.text()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    // A dev server usually answers an unknown path with index.html rather
    // than a 404, so say what actually went wrong.
    throw new Error(`no scene at ${url}`)
  }
  return validateScene(data)
}

export function validateScene(data: unknown): Scene {
  if (!data || typeof data !== 'object') throw new Error('scene must be a JSON object')
  const scene = data as Scene
  if (scene.version !== 1) throw new Error(`unsupported scene version: ${String(scene.version)}`)
  if (scene.bodies && !Array.isArray(scene.bodies)) throw new Error('scene.bodies must be an array')
  return scene
}

export async function readSceneFile(file: File): Promise<Scene> {
  const text = await file.text()
  return validateScene(JSON.parse(text))
}

export function downloadScene(scene: Scene, filename: string): void {
  const blob = new Blob([JSON.stringify(scene, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.json') ? filename : `${filename}.json`
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
