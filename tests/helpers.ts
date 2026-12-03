import { loadScene, type BodyDesc, type Scene, type World, type WorldOptions } from '../src/core'

export function world(bodies: BodyDesc[], opts: WorldOptions = {}, extra: Partial<Scene> = {}) {
  const scene: Scene = { version: 1, bodies, ...extra }
  return loadScene(scene, opts)
}

export function ground(y = 0, halfWidth = 50, friction = 0.5): BodyDesc {
  return {
    id: 'ground',
    shape: { kind: 'box', width: halfWidth * 2, height: 1 },
    position: { x: 0, y: y - 0.5 },
    static: true,
    friction,
    restitution: 0,
  }
}

export function steps(w: World, n: number): void {
  for (let i = 0; i < n; i++) w.step()
}

export function pos(w: World, id: string) {
  const b = w.getBody(id)
  if (!b) throw new Error(`no body ${id}`)
  return b.position
}
