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
} from './types'

export { createWorld, loadScene, cloneScene } from './serialize'

// ---- additional exports (the UI and the tests use these) ----
export { WorldImpl } from './world'
export { Body } from './body'
export { Rng } from './rng'
export { Broadphase } from './broadphase'
export {
  Contact,
  ContactManager,
  mixFriction,
  mixRestitution,
} from './contact'
export {
  collideCircles,
  collidePolygonCircle,
  collidePolygons,
  collideShapes,
  worldManifold,
  emptyWorldManifold,
  LINEAR_SLOP,
  SPECULATIVE_MARGIN,
} from './collide'
export type { Manifold, ManifoldPoint, WorldManifold } from './collide'
export { buildShapes, computeMass, shapeAABB } from './shapes'
export type { Shape, MassData } from './shapes'
export { DistanceJoint, RevoluteJoint, MouseJoint, Joint, WORLD_BODY } from './joints'
export { inRegion } from './fields'
export { raycastWorld } from './raycast'
export * as vec from './math'
