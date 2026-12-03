import type { Scene, World, WorldOptions } from './types.ts'
import { WorldImpl } from './world.ts'

export function createWorld(options: WorldOptions = {}): World {
  return new WorldImpl(options)
}

/**
 * Build a world from a scene. `options` wins over the scene's own `world`
 * block, so a caller can override gravity or the timestep when loading.
 */
export function loadScene(scene: Scene, options: WorldOptions = {}): World {
  if (!scene || typeof scene !== 'object') throw new Error('loadScene: scene must be an object')
  if (scene.version !== 1) throw new Error(`loadScene: unsupported version ${scene.version}`)
  const merged: WorldOptions = { ...(scene.world ?? {}), ...options }
  const world = new WorldImpl(merged)
  world.name = scene.name
  world.materials = scene.materials ? JSON.parse(JSON.stringify(scene.materials)) : {}

  for (const b of scene.bodies ?? []) world.addBody(b)
  for (const f of scene.fields ?? []) world.addField(f)
  for (const j of scene.joints ?? []) world.addJoint(j)
  for (const r of scene.rules ?? []) world.addRule(r)
  if (scene.runtime) world.applyRuntime(scene.runtime)
  return world
}

/** Deep structural clone of a scene (no DOM, no structuredClone dependency). */
export function cloneScene(scene: Scene): Scene {
  return JSON.parse(JSON.stringify(scene)) as Scene
}
