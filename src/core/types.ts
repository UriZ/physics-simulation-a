/**
 * Public type surface of the simulation core (SPEC §2) plus a small number of
 * strictly additive extensions, each marked EXTENSION.
 */

export interface Vec2 {
  x: number
  y: number
}

/** EXTENSION: one part of a compound (welded multi-shape) body. */
export interface CompoundPart {
  shape: PrimitiveShapeDesc
  /** offset of the part in the body's local frame, default {0,0} */
  position?: Vec2
  /** rotation of the part in the body's local frame, default 0 */
  angle?: number
}

export type PrimitiveShapeDesc =
  | { kind: 'circle'; radius: number }
  | { kind: 'box'; width: number; height: number }
  | { kind: 'polygon'; points: Vec2[] } // convex, counter-clockwise

export type ShapeDesc =
  | PrimitiveShapeDesc
  /** EXTENSION: several shapes welded into one rigid body. */
  | { kind: 'compound'; parts: CompoundPart[] }

export interface BodyDesc {
  shape: ShapeDesc
  position: Vec2
  id?: string // if omitted, the world assigns one
  angle?: number // radians, default 0
  velocity?: Vec2 // default zero
  angularVelocity?: number // default 0
  static?: boolean // default false; static bodies never move
  material?: string // key into the scene's `materials` table
  density?: number // kg/m^2, default 1; overrides the material
  restitution?: number // 0..1, default 0.2; overrides the material
  friction?: number // >= 0, default 0.3; overrides the material
  sensor?: boolean // default false; sensors detect but never collide
  tags?: string[] // used by interaction rules

  // ---- EXTENSIONS ----
  /** collision layer bits this body belongs to (default 1) */
  layer?: number
  /** collision layer bits this body collides with (default all) */
  mask?: number
  /**
   * One-way platform: contacts are only solved when the contact normal points
   * (within 90 degrees) along this world-space direction. Given in world space.
   */
  oneWay?: Vec2
  /** Conveyor belt: tangential surface speed (m/s) along the surface tangent. */
  surfaceVelocity?: number
  /** Body is removed this many seconds after being created (particles). */
  lifetime?: number
  /** Body cannot be put to sleep. */
  neverSleep?: boolean
  /** Gravity multiplier for this body (default 1). */
  gravityScale?: number
}

export interface BodyState {
  id: string
  position: Vec2
  angle: number
  velocity: Vec2
  angularVelocity: number
  mass: number // Infinity for static bodies
  inertia: number // Infinity for static bodies
  asleep: boolean
  tags: string[]
}

export type Region =
  | { kind: 'all' }
  | { kind: 'aabb'; min: Vec2; max: Vec2 }
  | { kind: 'circle'; center: Vec2; radius: number }

export type FieldDesc =
  | { kind: 'uniform'; force: Vec2; region?: Region } // force per unit mass
  | {
      kind: 'radial'
      center: Vec2
      strength: number
      region?: Region
      falloff?: 'none' | 'linear' | 'inverseSquare'
    } // +strength attracts
  | { kind: 'drag'; linear: number; angular?: number; region?: Region }
  /** EXTENSION: depth dependent buoyancy plus drag inside the region. */
  | {
      kind: 'buoyancy'
      /** fluid surface height in world Y (bodies below this are submerged) */
      surfaceY: number
      /** fluid density kg/m^2 */
      density: number
      linearDrag?: number
      angularDrag?: number
      region?: Region
    }
  /** EXTENSION: one-shot radial impulse, removed after it fires. */
  | { kind: 'explosion'; center: Vec2; impulse: number; radius: number }

export type JointDesc =
  | {
      kind: 'distance'
      a: string
      b: string | null
      anchorA?: Vec2
      anchorB?: Vec2
      length?: number
      stiffness?: number
      damping?: number
      /** EXTENSION: joint is removed when its impulse exceeds this (N*s). */
      breakImpulse?: number
    } // b: null => world
  // stiffness is in Hz (oscillation frequency) and damping is a ratio where 1 is critical.
  // Omitting stiffness means a rigid joint.
  | {
      kind: 'revolute'
      a: string
      b: string | null
      anchor: Vec2
      motorSpeed?: number
      maxMotorTorque?: number
      limits?: [number, number]
      /** EXTENSION: exact per-body anchors, written by serialize(). */
      anchorA?: Vec2
      anchorB?: Vec2
      /** EXTENSION: relative angle at creation, written by serialize(). */
      referenceAngle?: number
      /** EXTENSION: joint is removed when its impulse exceeds this (N*s). */
      breakImpulse?: number
    }
  /**
   * EXTENSION: soft point-to-point drag constraint used by the editor's
   * "grab" tool. The body is pulled towards `target` by a spring with a
   * bounded force, so a dragged body still collides and shoves the world.
   */
  | {
      kind: 'mouse'
      a: string
      b?: null
      /** world-space point to pull towards; update with setJointTarget() */
      target: Vec2
      /** world-space point on the body that is held, default its centre */
      anchor?: Vec2
      /** maximum force in newtons, default 1000 * body mass */
      maxForce?: number
      /** spring frequency in Hz, default 5 */
      stiffness?: number
      /** damping ratio, default 0.7 */
      damping?: number
    }
// motorSpeed and limits describe `a` relative to `b`, positive counter-clockwise.
// Joint anchors are given in world coordinates as of the moment the joint is created.

export type RuleAction =
  | { do: 'destroy'; target: 'a' | 'b' }
  | { do: 'spawn'; body: BodyDesc; at?: 'contact' | 'a' | 'b' }
  | { do: 'applyImpulse'; target: 'a' | 'b'; impulse: Vec2 }
  | { do: 'setMaterial'; target: 'a' | 'b'; material: string }
  | { do: 'score'; amount: number }
  | { do: 'emit'; name: string }

export interface RuleDesc {
  id?: string
  when:
    | { event: 'contact'; a: string; b: string } // a, b are tags
    | { event: 'sensor'; a: string; b: string } // a is the sensor's tag
    | { event: 'interval'; everySeconds: number }
  then: RuleAction[]
}

export type EventName =
  | 'contactBegin'
  | 'contactEnd'
  | 'sensorEnter'
  | 'sensorExit'
  | 'ruleFired'
  | 'bodyAdded'
  | 'bodyRemoved'
  | 'emit'

export interface SimEvent {
  type: EventName
  a?: string // body id
  b?: string // body id
  point?: Vec2 // contact point, when applicable
  normal?: Vec2 // contact normal, a -> b
  impulse?: number // normal impulse magnitude, for contactBegin
  name?: string // for 'emit'
  ruleId?: string // for 'ruleFired'
}

export interface WorldOptions {
  gravity?: Vec2 // default { x: 0, y: -9.81 }
  fixedTimeStep?: number // seconds, default 1/60
  seed?: number // default 0
  // ---- EXTENSIONS ----
  velocityIterations?: number
  positionIterations?: number
  /** disable island sleeping */
  allowSleep?: boolean
  /** max continuous-collision sub-steps per fixed step */
  maxSubSteps?: number
}

export interface WorldStats {
  bodyCount: number
  contactCount: number
  steps: number
  stepTimeMs: number // duration of the most recent step
}

export interface MaterialDesc {
  density?: number
  restitution?: number
  friction?: number
}

/** Internal runtime state that the scene format proper does not cover (EXTENSION). */
export interface SceneRuntime {
  steps?: number
  score?: number
  accumulator?: number
  time?: number
  nextId?: number
  rngState?: number
  bodies?: Array<{ id: string; asleep?: boolean; sleepTime?: number; age?: number }>
  contacts?: Array<{
    a: string
    b: string
    si: number
    sj: number
    touching?: boolean
    points: Array<{ id: number; normalImpulse: number; tangentImpulse: number }>
  }>
  joints?: Array<{ index: number; impulse?: number; motorImpulse?: number; limitImpulse?: number }>
  ruleTimers?: Array<{ index: number; timer: number }>
}

export interface Scene {
  version: 1
  name?: string
  world?: WorldOptions
  materials?: Record<string, MaterialDesc>
  bodies?: BodyDesc[]
  fields?: FieldDesc[]
  joints?: JointDesc[]
  rules?: RuleDesc[]
  /** EXTENSION: exact-state round trip support. Safe to omit in hand authored scenes. */
  runtime?: SceneRuntime
}

/** EXTENSION: raycast result. */
export interface RaycastHit {
  bodyId: string
  point: Vec2
  normal: Vec2
  fraction: number
}

export interface World {
  addBody(desc: BodyDesc): string
  removeBody(id: string): void
  getBody(id: string): BodyState | undefined
  bodies(): BodyState[] // stable, deterministic order
  addField(desc: FieldDesc): string
  addJoint(desc: JointDesc): string
  addRule(desc: RuleDesc): string
  remove(handleId: string): void // field, joint or rule
  step(dt?: number): void // dt omitted => fixedTimeStep
  on(event: EventName, cb: (e: SimEvent) => void): () => void // returns an unsubscribe fn
  score(): number
  serialize(): Scene
  stats(): WorldStats
}
