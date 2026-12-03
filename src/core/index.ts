/**
 * Public surface of the simulation core.
 *
 * This module is importable in plain Node: nothing under src/core touches the
 * DOM, `window`, `requestAnimationFrame`, a canvas, or any module outside
 * src/core.
 */

export type {
  Vec2,
  ShapeDesc,
  PrimitiveShapeDesc,
  CompoundPart,
  BodyDesc,
  BodyState,
  Region,
  FieldDesc,
  JointDesc,
  RuleAction,
  RuleDesc,
  EventName,
  SimEvent,
  WorldOptions,
  WorldStats,
  World,
  Scene,
  MaterialDesc,
  SceneRuntime,
  RaycastHit,
} from './types.ts'

export { createWorld, loadScene, cloneScene } from './serialize.ts'

// ---- additional exports (the UI and the tests use these) ----
export { WorldImpl } from './world.ts'
export { Body } from './body.ts'
export { Rng } from './rng.ts'
export { Broadphase } from './broadphase.ts'
export {
  Contact,
  ContactManager,
  mixFriction,
  mixRestitution,
} from './contact.ts'
export {
  collideCircles,
  collidePolygonCircle,
  collidePolygons,
  collideShapes,
  worldManifold,
  emptyWorldManifold,
  LINEAR_SLOP,
  SPECULATIVE_MARGIN,
} from './collide.ts'
export type { Manifold, ManifoldPoint, WorldManifold } from './collide.ts'
export { buildShapes, computeMass, shapeAABB } from './shapes.ts'
export type { Shape, MassData } from './shapes.ts'
export { DistanceJoint, RevoluteJoint, MouseJoint, Joint, WORLD_BODY } from './joints.ts'
export { inRegion } from './fields.ts'
export { raycastWorld } from './raycast.ts'
export * as vec from './math.ts'
