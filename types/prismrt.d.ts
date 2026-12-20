// PrismRT TypeScript 型別宣告（手動維護；涵蓋 src/index.js 全部具名匯出，無外部 import）
// 座標系：右手系、Y 向上、相機看向 -Z；長度單位公尺；Camera.fov / Light.angle 為度，三角函式與 anisotropyRotation 為弧度。

// ============================================================================
// 共用結構型別
// ============================================================================

/** 任何具有 x / y 的物件（Vec2 或 plain object） */
export interface Vec2Like {
  x: number;
  y: number;
}

/** 任何具有 x / y / z 的物件（Vec3 或 plain object） */
export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** 任何具有 x / y / z / w 的物件（Vec4 或 plain object） */
export interface Vec4Like {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** 任何具有 x / y / z / w 的物件（Quat 或 plain object） */
export type QuatLike = Vec4Like;

/** 任何具有 origin / direction 的射線狀物件（Ray 或 plain object） */
export interface RayLike {
  origin: Vec3Like;
  direction: Vec3Like;
}

export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];

/** 數值陣列或 TypedArray */
export type NumericArray = ArrayLike<number>;

/** 接受 Vec3、{x,y,z}、[x,y,z] 或任何數值 TypedArray */
export type Vec3Input = Vec3 | Vec3Like | Vec3Tuple | NumericArray;

/** 接受 [x,y]、{x,y} 或數值 TypedArray（至少 2 分量） */
export type Point2Input = NumericArray | Vec2Like;

/** 接受 [x,z] 或 {x,z} */
export type XZInput = NumericArray | { x: number; z: number };

/** 顏色輸入：sRGB hex（0xRRGGBB）、linear RGB [r,g,b] / TypedArray 或 Vec3 */
export type ColorInput = number | Vec3 | NumericArray;

/** 高度場函式 (x, z) => y */
export type HeightFunction = (x: number, z: number) => number;

/** 2D 邊界（XZ 平面） */
export interface XZBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

// ============================================================================
// Math — src/core/math.js
// ============================================================================

export const EPSILON: number;
export const PI: number;
export const TWO_PI: number;
export const DEG2RAD: number;
export const RAD2DEG: number;

export function clamp(x: number, min: number, max: number): number;
export function lerp(a: number, b: number, t: number): number;
export function smoothstep(edge0: number, edge1: number, x: number): number;
export function degToRad(d: number): number;
export function radToDeg(r: number): number;
export function srgbToLinear(c: number): number;
export function linearToSrgb(c: number): number;
/** 0xRRGGBB（sRGB）→ linear RGB 三元組 */
export function colorFromHex(hex: number): [number, number, number];

export class Vec2 {
  isVector2: true;
  x: number;
  y: number;
  constructor(x?: number, y?: number);
  set(x: number, y: number): this;
  copy(v: Vec2Like): this;
  clone(): Vec2;
  add(v: Vec2Like): this;
  sub(v: Vec2Like): this;
  scale(s: number): this;
  dot(v: Vec2Like): number;
  length(): number;
  normalize(): this;
  distanceTo(v: Vec2Like): number;
  toArray(): [number, number];
}

export class Vec3 {
  isVector3: true;
  x: number;
  y: number;
  z: number;
  constructor(x?: number, y?: number, z?: number);
  set(x: number, y: number, z: number): this;
  copy(v: Vec3Like): this;
  clone(): Vec3;
  add(v: Vec3Like): this;
  addVectors(a: Vec3Like, b: Vec3Like): this;
  addScaledVector(v: Vec3Like, s: number): this;
  sub(v: Vec3Like): this;
  subVectors(a: Vec3Like, b: Vec3Like): this;
  mul(v: Vec3Like): this;
  scale(s: number): this;
  negate(): this;
  dot(v: Vec3Like): number;
  cross(v: Vec3Like): this;
  crossVectors(a: Vec3Like, b: Vec3Like): this;
  lengthSq(): number;
  length(): number;
  normalize(): this;
  setLength(l: number): this;
  lerp(v: Vec3Like, t: number): this;
  distanceTo(v: Vec3Like): number;
  distanceToSquared(v: Vec3Like): number;
  applyMat4(m: Mat4): this;
  transformQuat(q: QuatLike): this;
  angleTo(v: Vec3Like): number;
  equals(v: Vec3Like, eps?: number): boolean;
  fromArray(a: ArrayLike<number>, offset?: number): this;
  toArray(a?: number[], offset?: number): number[];
}

export class Vec4 {
  isVector4: true;
  x: number;
  y: number;
  z: number;
  w: number;
  constructor(x?: number, y?: number, z?: number, w?: number);
  set(x: number, y: number, z: number, w: number): this;
  copy(v: Vec4Like): this;
  clone(): Vec4;
  dot(v: Vec4Like): number;
  toArray(): [number, number, number, number];
}

export type EulerOrder = 'XYZ' | 'YXZ';

export class Quat {
  isQuaternion: true;
  x: number;
  y: number;
  z: number;
  w: number;
  constructor(x?: number, y?: number, z?: number, w?: number);
  set(x: number, y: number, z: number, w: number): this;
  copy(q: QuatLike): this;
  clone(): Quat;
  identity(): this;
  setFromAxisAngle(axis: Vec3Like, angle: number): this;
  setFromEuler(x: number, y: number, z: number, order?: EulerOrder): this;
  setFromRotationMatrix(m: Mat4): this;
  multiply(q: QuatLike): this;
  premultiply(q: QuatLike): this;
  multiplyQuaternions(a: QuatLike, b: QuatLike): this;
  conjugate(): this;
  invert(): this;
  normalize(): this;
  slerp(qb: QuatLike, t: number): this;
  rotateVec3(v: Vec3): Vec3;
  equals(q: QuatLike, eps?: number): boolean;
  toArray(): [number, number, number, number];
}

export class Mat4 {
  /** column-major Float32Array(16)，與 WGSL mat4x4f 記憶體排列一致 */
  elements: Float32Array;
  constructor(elements?: ArrayLike<number>);
  identity(): this;
  /** 以 row-major 順序傳入 16 個分量（與 three.js 相同慣例） */
  set(
    n11: number, n12: number, n13: number, n14: number,
    n21: number, n22: number, n23: number, n24: number,
    n31: number, n32: number, n33: number, n34: number,
    n41: number, n42: number, n43: number, n44: number,
  ): this;
  copy(m: Mat4): this;
  clone(): Mat4;
  fromArray(a: ArrayLike<number>, offset?: number): this;
  toArray(a?: number[], offset?: number): number[];
  multiply(m: Mat4): this;
  premultiply(m: Mat4): this;
  multiplyMatrices(a: Mat4, b: Mat4): this;
  makeTranslation(x: number, y: number, z: number): this;
  makeRotationX(theta: number): this;
  makeRotationY(theta: number): this;
  makeRotationZ(theta: number): this;
  makeRotationAxis(axis: Vec3Like, angle: number): this;
  makeScale(x: number, y: number, z: number): this;
  compose(position: Vec3Like, quaternion: QuatLike, scale: Vec3Like): this;
  decompose(position: Vec3Like, quaternion: QuatLike, scale: Vec3Like): this;
  transpose(): this;
  determinant(): number;
  invert(): this;
  /** 透視投影（WebGPU clip z ∈ [0,1]）；fovYRad 為弧度 */
  perspective(fovYRad: number, aspect: number, near: number, far: number): this;
  /** 正交投影（view 空間 z 為負，near/far 為正距離；WebGPU clip z ∈ [0,1]） */
  orthographic(left: number, right: number, top: number, bottom: number, near: number, far: number): this;
  /** 建立 view matrix（世界 → 相機），回傳 this */
  lookAt(eye: Vec3Like, target: Vec3Like, up: Vec3Like): this;
  transformPoint(v: Vec3): Vec3;
  transformDirection(v: Vec3Like): Vec3;
  getTranslation(target?: Vec3): Vec3;
  equalsApprox(m: Mat4, eps?: number): boolean;
}

export class AABB {
  min: Vec3;
  max: Vec3;
  constructor(min?: Vec3Like, max?: Vec3Like);
  set(min: Vec3Like, max: Vec3Like): this;
  copy(b: AABB): this;
  clone(): AABB;
  makeEmpty(): this;
  isEmpty(): boolean;
  expandByPoint(p: Vec3Like): this;
  expandByAABB(b: AABB): this;
  grow(margin: number): this;
  getCenter(target?: Vec3): Vec3;
  getSize(target?: Vec3): Vec3;
  surfaceArea(): number;
  containsPoint(p: Vec3Like): boolean;
  intersectsAABB(b: AABB): boolean;
  /** 回傳進入距離，未命中回傳 null */
  intersectRay(ray: RayLike, tMin?: number, tMax?: number): number | null;
  /** 由 8 個角點變換後重建 AABB（保守） */
  transform(m: Mat4): this;
}

export class Ray {
  origin: Vec3;
  direction: Vec3;
  constructor(origin?: Vec3, direction?: Vec3);
  set(origin: Vec3Like, direction: Vec3Like): this;
  at(t: number, target?: Vec3): Vec3;
  clone(): Ray;
}

/** 決定性 PRNG（mulberry32） */
export class PRNG {
  state: number;
  constructor(seed?: number);
  nextU32(): number;
  /** [0, 1) */
  next(): number;
  range(a: number, b: number): number;
  int(n: number): number;
  sign(): -1 | 1;
  unitVec3(): Vec3;
}

export function computeNormals(positions: ArrayLike<number>, indices: ArrayLike<number>): Float32Array;
export function computeTangents(
  positions: ArrayLike<number>,
  normals: ArrayLike<number>,
  uvs: ArrayLike<number>,
  indices: ArrayLike<number>,
): Float32Array;
export function computeCurvature(
  positions: ArrayLike<number>,
  normals: ArrayLike<number>,
  indices: ArrayLike<number>,
): Float32Array;

// ============================================================================
// GPU 佈局常數與緩衝工具 — src/core/gpu_buffer.js
// ============================================================================

export const VERTEX_STRIDE: 64;
export const BVH_NODE_STRIDE: 32;
export const INSTANCE_STRIDE: 128;
export const MATERIAL_STRIDE: 320;
export const LIGHT_STRIDE: 64;
export const EMISSIVE_TRI_STRIDE: 64;
export const CAMERA_UBO_SIZE: 128;
export const FRAME_PARAMS_UBO_SIZE: 256;
export const SHADOW_UBO_SIZE: 64;
export const DENOISE_PARAMS_UBO_SIZE: 64;
export const BLIT_PARAMS_UBO_SIZE: 64;
export const SPOT_SHADOW_COUNT: 4;
export const MAX_SPOT_SHADOWS: 4;
export const SPOT_SHADOW_UBO_SIZE: 256;
export const SPOT_LAYER_UBO_SIZE: 16;
export const SSAO_PARAMS_UBO_SIZE: 64;
export const NOISE_VOLUME_SIZE: 64;
export const MAX_LIGHTS: 64;
export const MAX_EMISSIVE_TRIS: 65536;

export const VERTEX_OFFSETS: Readonly<{ pos: 0; normal: 16; tangent: 32; uv: 48 }>;
export const BVH_NODE_OFFSETS: Readonly<{ bmin: 0; leftFirst: 12; bmax: 16; count: 28 }>;
export const INSTANCE_OFFSETS: Readonly<{
  l2w0: 0; l2w1: 16; l2w2: 32; w2l0: 48; w2l1: 64; w2l2: 80; meta: 96; spare: 112;
}>;
export const MATERIAL_OFFSETS: Readonly<{
  baseColor: 0; emissive: 16; attenuationColor: 32; sheenColor: 48; subsurfaceColor: 64;
  pbr: 80; coat: 96; aniso: 112; micro: 128; weathering: 144; weather2: 160;
  albedoRect: 176; normalRect: 192; ormRect: 208; emissiveRect: 224; uvParams: 240;
  translucency: 256; flags: 272; reserved0: 288; reserved1: 304;
}>;
export const LIGHT_OFFSETS: Readonly<{ position: 0; direction: 16; color: 32; params: 48 }>;
export const EMISSIVE_TRI_OFFSETS: Readonly<{ p0: 0; p1: 16; p2: 32; emission: 48 }>;
export const CAMERA_OFFSETS: Readonly<{
  camPos: 0; tanHalfFovY: 12; camRight: 16; aspect: 28; camUp: 32; near: 44;
  camForward: 48; far: 60; lens: 64; resolution: 80; reserved0: 96; reserved1: 112;
}>;
export const FRAME_PARAM_OFFSETS: Readonly<{
  info: 0; flags: 16; clamp: 32; skySun: 48; skyParams: 64; skyGround: 80; wind: 96; water: 112;
  viewport: 128; emissive: 144; misc: 160; fogAlbedo: 176;
  reserved0: 192; reserved1: 208; reserved2: 224; reserved3: 240;
}>;
export const SHADOW_UBO_OFFSETS: Readonly<{ right: 0; up: 16; dir: 32; origin: 48 }>;
export const DENOISE_PARAM_OFFSETS: Readonly<{ info: 0; res: 16; sigmas: 32; mix: 48 }>;
export const BLIT_PARAM_OFFSETS: Readonly<{ resolution: 0; output: 16; reserved0: 32; reserved1: 48 }>;
export const SSAO_PARAM_OFFSETS: Readonly<{ res: 0; params: 16; reserved0: 32; reserved1: 48 }>;

export const TEX_FLAG: Readonly<{
  ALBEDO: 1; NORMAL: 2; ORM: 4; EMISSIVE: 8;
  ALBEDO_TILE: 16; NORMAL_TILE: 32; ORM_TILE: 64; EMISSIVE_TILE: 128;
}>;
export const MATERIAL_FLAG: Readonly<{ DOUBLE_SIDED: 1 }>;
export const INSTANCE_FLAG: Readonly<{ WIND: 1; WATER: 2; EMISSIVE_LISTED: 4 }>;
export const FRAME_FLAG: Readonly<{
  WIND: 1; SKY: 2; EMISSIVE_NEE: 4; WATER: 8; FOG: 16; SUN_SHADOW: 32;
}>;

export function alignTo(value: number, alignment: number): number;
export function assertAlignment(byteLength: number, alignment: number, label?: string): void;
export function nextPowerOfTwo(value: number): number;

/** 可成長的 TypedArray 寫入器：以 byte 為單位追蹤游標，支援 f32/u32 混合 */
export class BufferWriter {
  constructor(initialBytes?: number);
  byteLength: number;
  align(alignment?: number): this;
  f32(...values: number[]): this;
  u32(...values: number[]): this;
  vec2(x: number, y: number): this;
  vec3(x: number, y: number, z: number): this;
  vec4(x: number, y: number, z: number, w: number): this;
  mat4(elements: ArrayLike<number>): this;
  bytes(u8: Uint8Array): this;
  f32Bits(value: number): this;
  setU32At(byteOffset: number, value: number): this;
  setF32At(byteOffset: number, value: number): this;
  finish(): ArrayBuffer;
}

export interface CreateGPUBufferOptions {
  label?: string;
  data?: ArrayBuffer | ArrayBufferView | null;
  size?: number | null;
  /** 例如 GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST */
  usage: number;
}

export function createGPUBuffer(device: GPUDevice, options: CreateGPUBufferOptions): GPUBuffer;
export function writeGPUBuffer(
  device: GPUDevice,
  buffer: GPUBuffer,
  byteOffset: number,
  data: ArrayBuffer | ArrayBufferView,
): void;

/** 具名 GPU 緩衝登錄表：replace() 建立新緩衝並 destroy() 舊緩衝 */
export class GPUBufferRegistry {
  device: GPUDevice;
  label: string;
  constructor(device: GPUDevice, label?: string);
  create(key: string, options: CreateGPUBufferOptions): GPUBuffer;
  replace(key: string, options: CreateGPUBufferOptions): GPUBuffer;
  get(key: string): GPUBuffer;
  has(key: string): boolean;
  destroy(key: string): void;
  destroyAll(): void;
}

// ============================================================================
// Scene — src/core/scene.js
// ============================================================================

export type LightType = 'directional' | 'point' | 'spot';

export const LIGHT_TYPES: Readonly<{ directional: 0; point: 1; spot: 2 }>;

export interface LightParams {
  name?: string;
  /** sRGB hex 0xRRGGBB 或 linear [r,g,b]；預設 0xffffff */
  color?: number | ArrayLike<number>;
  intensity?: number;
  position?: Vec3Input;
  target?: Vec3Input;
  range?: number;
  /** spot 半角（度） */
  angle?: number;
  penumbra?: number;
  sourceRadius?: number;
  castShadow?: boolean;
}

export interface CameraParams {
  fov?: number;
  near?: number;
  far?: number;
  aspect?: number;
  aperture?: number;
  focusDistance?: number;
  autoFocus?: boolean;
  name?: string;
  position?: Vec3Input;
  target?: Vec3Input;
}

export interface MeshOptions {
  name?: string;
  castShadow?: boolean;
  wind?: boolean;
  water?: boolean;
}

export class Object3D {
  name: string;
  parent: Object3D | null;
  children: Object3D[];
  position: Vec3;
  quaternion: Quat;
  scale: Vec3;
  visible: boolean;
  userData: Record<string, any>;
  matrix: Mat4;
  matrixWorld: Mat4;
  constructor();
  add(...objects: Object3D[]): this;
  remove(object: Object3D): this;
  clear(): this;
  getObjectByName(name: string): Object3D | undefined;
  traverse(fn: (object: Object3D) => void): void;
  traverseVisible(fn: (object: Object3D) => void): void;
  updateMatrix(): this;
  updateMatrixWorld(parentWorld?: Mat4 | boolean | null): this;
  getWorldPosition(target?: Vec3): Vec3;
  localToWorld(v: Vec3): Vec3;
  worldToLocal(v: Vec3): Vec3;
  /** 預設：局部 +Z 軸指向 target（Camera / Light 覆寫為 -Z） */
  lookAt(target: Vec3Input, up?: Vec3Input): this;
  addSocket(name: string, position?: Vec3, quaternion?: Quat): Object3D;
  getSocket(name: string): Object3D | null;
}

export class Group extends Object3D {
  constructor(name?: string);
}

export class Mesh extends Object3D {
  geometry: Geometry;
  material: Material;
  castShadow: boolean;
  wind: boolean;
  water: boolean;
  /** 由 GLB 載入或 applyMorphTargets 使用（可選） */
  morphTargets?: MorphTargetData[];
  morphWeights?: Float32Array | number[] | null;
  restPositions?: Float32Array;
  restNormals?: Float32Array | null;
  constructor(geometry: Geometry, material: Material, options?: MeshOptions);
}

export interface InstanceTransform {
  position?: Vec3Like;
  quaternion?: QuatLike;
  scale?: Vec3Like;
}

export class InstancedMesh extends Object3D {
  geometry: Geometry;
  material: Material;
  castShadow: boolean;
  wind: boolean;
  water: boolean;
  count: number;
  instanceMatrix: Float32Array;
  bounds: AABB | null;
  /** 逐實例 seed 覆寫（Uint32Array）；null 時 renderer 使用 (material.seed + i + 1) */
  instanceSeeds: Uint32Array | null;
  constructor(
    geometry: Geometry,
    material: Material,
    countOrTransforms: number | Array<Mat4 | InstanceTransform>,
    options?: MeshOptions,
  );
  setMatrixAt(index: number, matrix: Mat4 | InstanceTransform, scratch?: Mat4 | null): this;
  getMatrixAt(index: number, target?: Mat4): Mat4;
  setTransformAt(index: number, position: Vec3Like, quaternion?: QuatLike, scale?: Vec3Like): this;
  setSeeds(seeds: ArrayLike<number>): this;
  computeBounds(): AABB;
}

export class Light extends Object3D {
  type: LightType;
  color: Vec3;
  intensity: number;
  range: number;
  /** spot 半角（度） */
  angle: number;
  penumbra: number;
  sourceRadius: number;
  castShadow: boolean;
  constructor(type?: LightType, params?: LightParams);
  /** 設定光行進方向（局部 -Z 對齊 dir） */
  setDirection(dir: Vec3Input): this;
  /** 光線由自身位置指向 target（局部 -Z） */
  lookAt(target: Vec3Input, up?: Vec3Input): this;
  /** 回傳光行進方向（世界空間，-Z） */
  getDirection(target?: Vec3): Vec3;
}

export class Camera extends Object3D {
  fov: number;
  near: number;
  far: number;
  aspect: number;
  aperture: number;
  focusDistance: number;
  autoFocus: boolean;
  constructor(params?: CameraParams);
  setPosition(x: number, y: number, z: number): this;
  /** 相機局部 -Z 指向 target */
  lookAt(target: Vec3Input, up?: Vec3Input): this;
  getWorldDirection(target?: Vec3): Vec3;
  getViewMatrix(out?: Mat4): Mat4;
  getProjectionMatrix(aspectOverride?: number | null, out?: Mat4): Mat4;
}

export class Scene extends Object3D {
  isScene: true;
  constructor();
  computeBounds(): AABB;
}

export interface AttachToSocketOptions {
  preserveWorld?: boolean;
}

export function attachToSocket<T extends Object3D>(
  socketOwner: Object3D,
  socketName: string,
  child: T,
  options?: AttachToSocketOptions,
): T;

export interface CameraPose {
  position: ArrayLike<number>;
  target: ArrayLike<number>;
}

export function lerpCameraPose(camera: Camera, from: CameraPose, to: CameraPose, t: number): Camera;

// ============================================================================
// Geometry — src/core/geometry.js
// ============================================================================

export interface GeometryParams {
  positions: ArrayLike<number>;
  normals?: ArrayLike<number> | null;
  uvs?: ArrayLike<number> | null;
  tangents?: ArrayLike<number> | null;
  curvature?: ArrayLike<number> | null;
  indices: ArrayLike<number>;
  name?: string;
}

export class Geometry {
  positions: Float32Array;
  normals: Float32Array | null;
  uvs: Float32Array;
  tangents: Float32Array | null;
  curvature: Float32Array;
  indices: Uint32Array;
  name: string;
  bounds: AABB | null;
  /** 供外部快取失效；蒙皮／morph 更新 positions 時自動遞增 */
  version: number;
  constructor(params: GeometryParams);
  readonly vertexCount: number;
  readonly triangleCount: number;
  computeBounds(): AABB;
  computeNormals(): Float32Array;
  computeTangents(): Float32Array;
  ensureAttributes(): this;
  clone(): Geometry;
}

export interface BeveledBoxParams {
  width?: number;
  height?: number;
  depth?: number;
  radius?: number;
  bevelSegments?: number;
  segments?: number;
  pivot?: 'center' | 'bottom';
}

export interface LatheParams {
  profile: Array<[number, number] | ArrayLike<number>>;
  segments?: number;
  phiStart?: number;
  phiLength?: number;
}

export interface SweepParams {
  path: Vec3Input[];
  radius?: number | ArrayLike<number>;
  radialSegments?: number;
  closed?: boolean;
  capStart?: boolean;
  capEnd?: boolean;
}

export interface TubeParams {
  path: Vec3Input[];
  radius?: number | ArrayLike<number>;
  radialSegments?: number;
  closed?: boolean;
}

export interface BeveledExtrudeParams {
  shape: Point2Input[];
  holes?: Point2Input[][];
  depth?: number;
  bevelSize?: number;
  bevelSegments?: number;
}

export interface HoledWallHole {
  x?: number;
  y?: number;
  radius?: number;
  width?: number;
  height?: number;
  shape?: Point2Input[];
}

export interface HoledWallParams {
  width?: number;
  height?: number;
  thickness?: number;
  holes?: HoledWallHole[];
  bevel?: number;
  bevelSegments?: number;
}

export interface CylinderParams {
  radiusTop?: number;
  radiusBottom?: number;
  height?: number;
  radialSegments?: number;
  heightSegments?: number;
  capTop?: boolean;
  capBottom?: boolean;
}

export interface SphereParams {
  radius?: number;
  widthSegments?: number;
  heightSegments?: number;
}

export interface TerrainParams {
  width?: number;
  depth?: number;
  widthSegments?: number;
  depthSegments?: number;
  heightFunction: HeightFunction;
}

export interface PlaneParams {
  width?: number;
  depth?: number;
  widthSegments?: number;
  depthSegments?: number;
}

export interface ScatterOptions {
  bounds: XZBounds;
  count: number;
  seed?: number;
  minSpacing?: number;
  minNormalY?: number;
}

export interface ScatterPoint {
  position: Vec3;
  normal: Vec3;
}

export function createBeveledBox(params?: BeveledBoxParams): Geometry;
export function createLathe(params: LatheParams): Geometry;
export function createSweep(params: SweepParams): Geometry;
export function createTube(params: TubeParams): Geometry;
/** M22：Catmull-Clark 細分（三角網格 → 每面 3 個四邊形 / 6 三角，level ∈ [0,4]） */
export function subdivideCatmullClark(geometry: Geometry, options?: { level?: number }): Geometry;
export function createBeveledExtrude(params: BeveledExtrudeParams): Geometry;
export function createHoledWall(params?: HoledWallParams): Geometry;
export function createCylinder(params?: CylinderParams): Geometry;
export function createSphere(params?: SphereParams): Geometry;
export function createTerrain(params: TerrainParams): Geometry;
export function createPlane(params?: PlaneParams): Geometry;

export function evaluateHeightFieldNormal(heightFn: HeightFunction, x: number, z: number, eps?: number): Vec3;
export function mergeGeometries(geometries: Geometry[]): Geometry;
export function transformGeometry(geometry: Geometry, matrix: Mat4): Geometry;
export function filterByMinSpacing<T>(points: T[], minSpacing: number, getXZ?: (point: T) => [number, number]): T[];
export function scatterOnHeightField(heightFn: HeightFunction, options: ScatterOptions): ScatterPoint[];
export function snapToHeight<T extends { position: Vec3 }>(points: T[], heightFn: HeightFunction, offset?: number): T[];

export type GeometryGenerator = (params?: any) => Geometry;

export function registerGeometryGenerator(name: string, fn: GeometryGenerator): GeometryGenerator;
export function getGeometryGenerator(name: string): GeometryGenerator;
export function createGeometry(name: string, params?: any): Geometry;
export function listGeometryGenerators(): string[];

// ============================================================================
// Material — src/core/material.js
// ============================================================================

export const PROCEDURAL_IDS: Readonly<{
  none: 0; concrete: 1; wood: 2; brushedMetal: 3; fabric: 4; stone: 5; asphalt: 6; soil: 7;
  moss: 8; plaster: 9; leaf: 10; glassMicro: 11; ceramic: 12; jade: 13;
}>;

export interface MaterialMapInput {
  rect: ArrayLike<number>;
  tile?: boolean;
}

export interface MaterialMap {
  rect: [number, number, number, number];
  tile: boolean;
}

export interface MaterialMapsInput {
  albedo?: MaterialMapInput | null;
  normal?: MaterialMapInput | null;
  orm?: MaterialMapInput | null;
  emissive?: MaterialMapInput | null;
}

export interface MaterialMaps {
  albedo: MaterialMap | null;
  normal: MaterialMap | null;
  orm: MaterialMap | null;
  emissive: MaterialMap | null;
}

export interface MaterialParams {
  name?: string;
  /** 由既有 preset 繼承（可再以其他參數覆寫） */
  preset?: string;
  /** sRGB hex 別名 → baseColor */
  color?: ColorInput;
  baseColor?: ColorInput;
  /** sRGB hex 別名 → emissive */
  emissiveColor?: ColorInput;
  emissive?: ColorInput;
  emissiveStrength?: number;
  attenuationColor?: ColorInput;
  attenuationDistance?: number;
  sheenColor?: ColorInput;
  sheenRoughness?: number;
  subsurfaceColor?: ColorInput;
  subsurface?: number;
  metallic?: number;
  roughness?: number;
  ior?: number;
  normalScale?: number;
  opacity?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  sheen?: number;
  transmission?: number;
  anisotropy?: number;
  /** 弧度 */
  anisotropyRotation?: number;
  /** > 0：薄片玻璃（單面介面）；= 0：實體介面追蹤 */
  thickness?: number;
  dispersion?: number;
  microBump?: number;
  procedural?: string | number;
  proceduralScale?: number;
  proceduralDetail?: number;
  proceduralStrength?: number;
  cavity?: number;
  edgeWear?: number;
  edgeWearWidth?: number;
  bottomWet?: number;
  wetHeight?: number;
  scratches?: number;
  dirt?: number;
  translucency?: number;
  translucencyColor?: ColorInput;
  roughnessVariation?: number;
  doubleSided?: boolean;
  waterSurface?: boolean;
  castShadow?: boolean;
  seed?: number;
  uvScale?: ArrayLike<number>;
  uvOffset?: ArrayLike<number>;
  maps?: MaterialMapsInput;
}

export class Material {
  name: string;
  baseColor: Vec3;
  emissive: Vec3;
  emissiveStrength: number;
  attenuationColor: Vec3;
  attenuationDistance: number;
  sheenColor: Vec3;
  sheenRoughness: number;
  subsurfaceColor: Vec3;
  subsurface: number;
  metallic: number;
  roughness: number;
  ior: number;
  normalScale: number;
  opacity: number;
  clearcoat: number;
  clearcoatRoughness: number;
  sheen: number;
  transmission: number;
  anisotropy: number;
  anisotropyRotation: number;
  thickness: number;
  dispersion: number;
  microBump: number;
  proceduralScale: number;
  proceduralDetail: number;
  proceduralStrength: number;
  cavity: number;
  edgeWear: number;
  edgeWearWidth: number;
  bottomWet: number;
  wetHeight: number;
  scratches: number;
  dirt: number;
  translucency: number;
  translucencyColor: Vec3;
  roughnessVariation: number;
  procedural: string | number;
  proceduralId: number;
  doubleSided: boolean;
  waterSurface: boolean;
  castShadow: boolean;
  seed: number;
  uvScale: Vec2;
  uvOffset: Vec2;
  maps: MaterialMaps;
  constructor(params?: MaterialParams);
  static fromPreset(name: string, overrides?: MaterialParams): Material;
  static fromParams(material: Material): Material;
  clone(): Material;
}

export function writeMaterialToViews(
  material: Material,
  f32: Float32Array,
  u32: Uint32Array,
  byteOffset: number,
  index?: number,
): void;
export function packMaterialBuffer(materials: Material[]): ArrayBuffer;

export type MaterialPresetDefinition = MaterialParams | ((overrides: MaterialParams) => MaterialParams);

export function registerMaterialPreset(name: string, definition: MaterialPresetDefinition): MaterialPresetDefinition;
export function getMaterialPreset(name: string): MaterialPresetDefinition;
export function hasMaterialPreset(name: string): boolean;
export function listMaterialPresets(): string[];

export interface ProceduralTextureDefinition {
  /** 必須定義 fn prismProc_<name>(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample */
  wgsl: string;
}

export interface CustomProceduralEntry {
  id: number;
  wgsl: string;
  fnName: string;
}

export function registerProceduralTexture(name: string, definition: ProceduralTextureDefinition): number;
export function getProceduralId(name?: string | number | null): number;
export function getCustomProceduralEntries(): CustomProceduralEntry[];
export function getProceduralVersion(): number;
export function listProceduralTextures(): string[];

// ============================================================================
// TextureAtlas — src/core/texture_atlas.js
// ============================================================================

export interface TextureAtlasOptions {
  maxSize?: number;
  padding?: number;
  name?: string;
  /** M19：單張超限貼圖自動 2x2 box 降採樣至可放入（預設 true；false 則超限 throw） */
  autoDownsample?: boolean;
}

export interface AtlasImage {
  width: number;
  height: number;
  /** RGBA8，長度必須為 width * height * 4 */
  data: Uint8Array | Uint8ClampedArray;
}

export interface AtlasRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AtlasPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export class TextureAtlas {
  name: string;
  maxSize: number;
  padding: number;
  autoDownsample: boolean;
  constructor(options?: TextureAtlasOptions);
  readonly tileCount: number;
  readonly isBuilt: boolean;
  /** build() 完成後為 { width, height, data }；未 build 前為 null */
  readonly pixels: AtlasPixels | null;
  has(key: string): boolean;
  add(key: string, image: AtlasImage): this;
  build(): this;
  getRect(key: string): AtlasRect;
  uvRect(key: string): [number, number, number, number];
}

// ============================================================================
// BVH / TLAS — src/core/bvh.js
// ============================================================================

export interface BVHOptions {
  maxLeafSize?: number;
  bins?: number;
}

/** GPU 走訪堆疊（array<u32, 64>）可容納的最大樹深（見 AGENTS.md §7） */
export const GPU_BVH_MAX_DEPTH: number;

export interface BVHNodes {
  u32: Uint32Array;
  f32: Float32Array;
  count: number;
}

export interface BVHHit {
  t: number;
  tri: number;
  u: number;
  v: number;
}

export class BVH {
  maxLeafSize: number;
  bins: number;
  nodes: BVHNodes;
  nodeCount: number;
  maxDepth: number;
  triOrder: Uint32Array;
  bounds: AABB;
  constructor(options?: BVHOptions);
  build(positions: ArrayLike<number>, indices: ArrayLike<number>): this;
  intersect(ray: RayLike, tMin?: number, tMax?: number): BVHHit | null;
}

export interface TLASOptions {
  maxLeafSize?: number;
}

export interface TLASBox {
  min: NumericArray;
  max: NumericArray;
}

export class TLAS {
  maxLeafSize: number;
  nodes: BVHNodes;
  nodeCount: number;
  maxDepth: number;
  bounds: AABB;
  constructor(options?: TLASOptions);
  build(boxes: TLASBox[]): this;
}

// ============================================================================
// Procedural Noise — src/core/procedural_noise.js
// ============================================================================

export function generateNoiseVolume(size?: number, seed?: number): Uint8Array;

// ============================================================================
// OrbitControls — src/core/controls.js
// ============================================================================

export interface MacroChangeInfo {
  radius: number;
  near: number;
  macro: boolean;
}

export interface OrbitControlsOptions {
  target?: Vec3Input;
  minDistance?: number;
  maxDistance?: number;
  enableDamping?: boolean;
  dampingFactor?: number;
  rotateSpeed?: number;
  panSpeed?: number;
  zoomSpeed?: number;
  keySpeed?: number;
  autoNear?: boolean;
  /** 預設為瀏覽器 window；傳 null 關閉鍵盤監聽 */
  keyTarget?: EventTarget | null;
  onMacroChange?: ((info: MacroChangeInfo) => void) | null;
}

export class OrbitControls {
  camera: Camera;
  canvas: HTMLCanvasElement | OffscreenCanvas;
  keyTarget: EventTarget | null;
  enabled: boolean;
  minDistance: number;
  maxDistance: number;
  enableDamping: boolean;
  dampingFactor: number;
  rotateSpeed: number;
  panSpeed: number;
  zoomSpeed: number;
  keySpeed: number;
  autoNear: boolean;
  onMacroChange: ((info: MacroChangeInfo) => void) | null;
  target: Vec3;
  constructor(camera: Camera, canvas: HTMLCanvasElement | OffscreenCanvas, options?: OrbitControlsOptions);
  /** 程式化按鍵輸入；keyTarget 為 null 時仍可使用 */
  handleKey(code: string, pressed: boolean): void;
  /** 阻尼收斂並更新相機；回傳本次是否有變動 */
  update(dt?: number): boolean;
  reset(immediate?: boolean): void;
  dispose(): void;
}

// ============================================================================
// Animation — src/core/animation.js
// ============================================================================

export type AnimationTrackType = 'translation' | 'rotation' | 'scale' | 'weights';
export type AnimationInterpolation = 'LINEAR' | 'STEP' | 'CUBICSPLINE';

export interface TransformAnimationTrack {
  type: 'translation' | 'rotation' | 'scale';
  target: Object3D | string;
  times: ArrayLike<number>;
  /** translation/scale 每 key 3 分量；rotation 每 key 4 分量四元數 [x,y,z,w]；CUBICSPLINE 每 key 為 3 倍（inTangent, value, outTangent） */
  values: ArrayLike<number>;
  interpolation?: AnimationInterpolation;
}

export interface WeightsAnimationTrack {
  type: 'weights';
  target: Mesh | SkinnedMesh | string | { morphWeights?: ArrayLike<number> | null; [key: string]: any };
  times: ArrayLike<number>;
  /** 每 key 為 weightCount（LINEAR/STEP）或 3 × weightCount（CUBICSPLINE） */
  values: ArrayLike<number>;
  interpolation?: AnimationInterpolation;
  weightCount?: number;
}

export type AnimationTrack = TransformAnimationTrack | WeightsAnimationTrack;

/** AnimationClip 內部正規化後的軌道 { type, target, times, values, interpolation, weightCount? } */
export interface AnimationTrackData {
  type: AnimationTrackType;
  target: any;
  times: ArrayLike<number>;
  values: ArrayLike<number>;
  interpolation: AnimationInterpolation;
  weightCount?: number;
}

export interface AnimationClipOptions {
  name?: string;
  /** 秒；≤ 0 時自動取所有 track 的最大 key time */
  duration?: number;
  tracks?: AnimationTrack[];
}

export class AnimationClip {
  name: string;
  duration: number;
  tracks: AnimationTrackData[];
  constructor(options?: AnimationClipOptions);
}

export interface AnimationAction {
  clip: AnimationClip;
  time: number;
  timeScale: number;
  paused: boolean;
  loop: boolean;
  enabled: boolean;
  weight: number;
  play(): AnimationAction;
  stop(): AnimationAction;
}

export class AnimationMixer {
  root: Object3D;
  constructor(root: Object3D);
  clipAction(clip: AnimationClip): AnimationAction;
  /** 推進所有 enabled 且未 paused 的 action；回傳本次是否有任何軌被套用 */
  update(dt: number): boolean;
  stopAllAction(): this;
}

// ============================================================================
// Skinning / Morph — src/core/skinning.js
// ============================================================================

export interface MorphTargetData {
  positions?: ArrayLike<number> | null;
  normals?: ArrayLike<number> | null;
}

export interface SkinnedMeshOptions {
  name?: string;
  bones?: Bone[];
  /** 16 × joints，column-major */
  inverseBindMatrices: ArrayLike<number>;
  /** 每頂點 4 個關節索引 */
  skinIndices: ArrayLike<number>;
  /** 每頂點 4 個權重（建構時正規化為和 1） */
  skinWeights: ArrayLike<number>;
  bindMatrixInverse?: Mat4 | null;
  morphTargets?: MorphTargetData[];
  morphWeights?: ArrayLike<number> | null;
}

export class Bone extends Object3D {
  isBone: true;
  constructor(name?: string);
}

export class SkinnedMesh extends Mesh {
  isSkinnedMesh: true;
  bones: Bone[];
  inverseBindMatrices: Float32Array;
  skinIndices: Uint16Array | Uint32Array;
  skinWeights: Float32Array;
  bindMatrixInverse: Mat4;
  restPositions: Float32Array;
  restNormals: Float32Array | null;
  morphTargets: { positions?: Float32Array; normals?: Float32Array }[];
  morphWeights: Float32Array | null;
  constructor(geometry: Geometry, material: Material, options: SkinnedMeshOptions);
  /** CPU LBS：呼叫前需先對場景根節點執行 updateMatrixWorld() */
  updateSkin(): this;
}

export function applyMorphTargets<T extends Mesh>(mesh: T): T;

// ============================================================================
// Raycaster — src/core/raycaster.js
// ============================================================================

export interface RaycasterCoords {
  x: number;
  y: number;
}

export interface RaycasterHit {
  distance: number;
  point: Vec3;
  /** 世界空間、單位化並面向射線（雙面命中） */
  normal: Vec3;
  object: Object3D;
  /** geometry 三角形索引 */
  faceIndex: number;
  uv: [number, number] | null;
  /** InstancedMesh 的實例索引；普通 Mesh 為 null */
  instanceId: number | null;
}

export class Raycaster {
  ray: Ray;
  near: number;
  far: number;
  constructor();
  /** origin / direction 接受 Vec3 或 [x,y,z]；direction 正規化（零向量 throw） */
  set(origin: Vec3Input, direction: Vec3Input): this;
  /** coords 為 NDC { x, y } ∈ [-1, 1] */
  setFromCamera(coords: RaycasterCoords, camera: Camera): this;
  intersectObject(object: Object3D, recursive?: boolean): RaycasterHit[];
  intersectObjects(objects: Object3D[], recursive?: boolean): RaycasterHit[];
}

// ============================================================================
// Frustum — src/core/frustum.js
// ============================================================================

export class Frustum {
  /** 6 個正規化平面 (a,b,c,d)：left、right、bottom、top、near、far；內側 a·x+b·y+c·z+d ≥ 0 */
  planes: Float32Array;
  constructor(matrix?: Mat4 | null);
  /** 由 column-major view-projection 矩陣（WebGPU clip z ∈ [0,1]）取出 6 個平面 */
  setFromProjectionMatrix(m: Mat4): this;
  intersectsAABB(aabb: AABB): boolean;
  intersectsSphere(center: Vec3, radius: number): boolean;
}

// ============================================================================
// Builders — src/builders/arch_builder.js
// ============================================================================

export interface PavilionParams {
  width?: number;
  depth?: number;
  height?: number;
  slabThickness?: number;
  roofThickness?: number;
  columnSize?: number;
  beamSize?: number;
  columnMargin?: number;
  overhang?: number;
  bevel?: number;
  bevelSegments?: number;
  floorMaterial?: Material | null;
  columnMaterial?: Material | null;
  beamMaterial?: Material | null;
  roofMaterial?: Material | null;
  floorSegments?: number;
}

export interface StaircaseParams {
  steps?: number;
  width?: number;
  rise?: number;
  run?: number;
  thickness?: number;
  bevel?: number;
  bevelSegments?: number;
  material?: Material | null;
}

export interface WindowFrameParams {
  width?: number;
  height?: number;
  frameWidth?: number;
  frameDepth?: number;
  bevel?: number;
  bevelSegments?: number;
  mullions?: number;
  frameMaterial?: Material | null;
  glassMaterial?: Material | null;
  withGlass?: boolean;
}

export interface WallPanelParams {
  width?: number;
  height?: number;
  thickness?: number;
  holes?: HoledWallHole[];
  bevel?: number;
  bevelSegments?: number;
  material?: Material | null;
}

export function createPavilion(options?: PavilionParams): Group;
export function createStaircase(options?: StaircaseParams): Mesh;
export function createWindowFrame(options?: WindowFrameParams): Group;
export function createWallPanel(options?: WallPanelParams): Mesh;

// ============================================================================
// Builders — src/builders/hard_surface_builder.js
// ============================================================================

export interface ScrewGeometryParams {
  headRadius?: number;
  headHeight?: number;
  segments?: number;
  bevel?: number;
}

export interface ScrewArrayParams extends ScrewGeometryParams {
  rows?: number;
  cols?: number;
  spacing?: number;
  jitterRotation?: number;
  seed?: number;
  scaleJitter?: number;
  margin?: number | null;
  material?: Material | null;
  baseThickness?: number;
  baseBevel?: number;
  baseMaterial?: Material | null;
  withBase?: boolean;
}

export interface MetalPanelParams {
  width?: number;
  height?: number;
  thickness?: number;
  bevel?: number;
  bevelSegments?: number;
  rows?: number;
  cols?: number;
  margin?: number;
  withScrews?: boolean;
  material?: Material | null;
  screwMaterial?: Material | null;
}

export type GlasswareType = 'tumbler' | 'bottle' | 'vase';

export interface GlasswareParams {
  type?: GlasswareType;
  height?: number;
  radius?: number;
  wall?: number;
  segments?: number;
  material?: Material | null;
}

export function createScrewGeometry(options?: ScrewGeometryParams): Geometry;
export function createScrewArray(options?: ScrewArrayParams): Group;
export function createMetalPanel(options?: MetalPanelParams): Group;
export function createGlassware(options?: GlasswareParams): Mesh;

// ============================================================================
// Builders — src/builders/botany_builder.js
// ============================================================================

export interface LeafGeometryParams {
  length?: number;
  width?: number;
  fold?: number;
  droop?: number;
}

export interface TreeParams {
  seed?: number;
  height?: number;
  trunkRadius?: number;
  levels?: number;
  branchesPerLevel?: number;
  branchLengthDecay?: number;
  branchRadiusDecay?: number;
  /** 弧度，(0, 1.25] */
  branchAngle?: number;
  leafCount?: number;
  leafLength?: number;
  leafWidth?: number;
  leafFold?: number;
  leafDroop?: number;
  petioleLength?: number;
  petioleRadius?: number;
  leafMaterial?: Material | null;
  barkMaterial?: Material | null;
  petioleMaterial?: Material | null;
  petioleTaper?: number;
  sunDir?: Vec3Input;
  innerLeafRatio?: number;
  yellowLeafRatio?: number;
  wind?: boolean;
  radialSegments?: number;
  crownSpread?: number;
}

export interface LeafClusterParams {
  count?: number;
  radius?: number;
  seed?: number;
  leafMaterial?: Material | null;
  leafLength?: number;
  leafWidth?: number;
  leafFold?: number;
  leafDroop?: number;
  petioleLength?: number;
  petioleRadius?: number;
  petioleMaterial?: Material | null;
  petioleTaper?: number;
  wind?: boolean;
  innerLeafRatio?: number;
  yellowLeafRatio?: number;
  sunDir?: Vec3Input;
}

export function createLeafGeometry(params?: LeafGeometryParams): Geometry;
export function createTree(params?: TreeParams): Group;
export function createLeafCluster(params?: LeafClusterParams): Group;

export interface SakuraTreeParams {
  seed?: number;
  height?: number;
  trunkRadius?: number;
  levels?: number;
  branchesPerLevel?: number;
  branchLengthDecay?: number;
  branchRadiusDecay?: number;
  blossomCount?: number;
  blossomLength?: number;
  blossomWidth?: number;
  blossomFold?: number;
  blossomDroop?: number;
  petioleLength?: number;
  petioleRadius?: number;
  leafMaterial?: Material | null;
  barkMaterial?: Material | null;
  wind?: boolean;
  radialSegments?: number;
  crownSpread?: number;
}

export function createSakuraTree(params?: SakuraTreeParams): Group;

// ============================================================================
// Builders — src/builders/east_asian_builder.js (M11)
// ============================================================================

export interface EastAsianMaterials {
  vermilion?: Material | null;
  darkWood?: Material | null;
  plaster?: Material | null;
  roof?: Material | null;
  gold?: Material | null;
  stone?: Material | null;
  lantern?: Material | null;
}

export interface PagodaParams {
  tiers?: number;
  baseWidth?: number;
  tierHeight?: number;
  baseTierHeight?: number;
  taper?: number;
  roofOverhang?: number;
  roofThickness?: number;
  eaveLift?: number;
  eaveCurve?: number;
  columnRadius?: number;
  railing?: boolean;
  brackets?: boolean;
  lanterns?: boolean;
  spireHeight?: number;
  core?: boolean;
  materials?: EastAsianMaterials | null;
}

export interface TempleHallParams {
  width?: number;
  depth?: number;
  height?: number;
  roofHeight?: number;
  roofOverhang?: number;
  eaveLift?: number;
  eaveCurve?: number;
  columns?: number;
  wallPanels?: boolean;
  steps?: number;
  ridgeOrnaments?: boolean;
  materials?: EastAsianMaterials | null;
}

export interface ToriiGateParams {
  width?: number;
  height?: number;
  pillarRadius?: number;
  topBeam?: number;
  materials?: EastAsianMaterials | null;
}

export interface RedBridgeParams {
  span?: number;
  width?: number;
  rise?: number;
  segments?: number;
  railHeight?: number;
  railPosts?: number;
  deckThickness?: number;
  materials?: EastAsianMaterials | null;
}

export interface StoneLanternParams {
  height?: number;
  baseWidth?: number;
  lightColor?: number;
  lightStrength?: number;
  material?: Material | null;
}

export interface PaperLanternParams {
  radius?: number;
  height?: number;
  color?: number;
  strength?: number;
  ribs?: number;
}

export function createPagoda(params?: PagodaParams): Group;
export function createTempleHall(params?: TempleHallParams): Group;
export function createToriiGate(params?: ToriiGateParams): Group;
export function createRedBridge(params?: RedBridgeParams): Group;
export function createStoneLantern(params?: StoneLanternParams): Group;
export function createPaperLantern(params?: PaperLanternParams): Mesh;

// ============================================================================
// Builders — src/builders/city_builder.js (M11)
// ============================================================================

export interface LatticeTowerParams {
  height?: number;
  baseWidth?: number;
  topWidth?: number;
  segments?: number;
  legRadius?: number;
  braceRadius?: number;
  style?: 'tokyo' | 'skytree';
  deckFloors?: number[];
  deckRadius?: number;
  antennaHeight?: number;
  materials?: EastAsianMaterials | null;
}

export interface BuildingBlockParams {
  width?: number;
  depth?: number;
  height?: number;
  floors?: number;
  style?: 'office' | 'apartment' | 'shop';
  facadeMaterial?: Material | null;
  windowMaterial?: Material | null;
  ledge?: number;
  parapet?: number;
  rooftop?: boolean;
  windowMargin?: number;
  windowHeight?: number;
}

export interface StreetLampParams {
  height?: number;
  armLength?: number;
  doubleArm?: boolean;
  poleRadius?: number;
  headColor?: number;
  headStrength?: number;
  materials?: EastAsianMaterials | null;
}

export function createLatticeTower(params?: LatticeTowerParams): Group;
export function createBuildingBlock(params?: BuildingBlockParams): Group;
export function createStreetLamp(params?: StreetLampParams): Group;

// ============================================================================
// Builders — src/builders/landscape_builder.js (M11)
// ============================================================================

export interface MountainParams {
  radius?: number;
  height?: number;
  radialSegments?: number;
  rings?: number;
  craterRadius?: number;
  craterDepth?: number;
  ridgeNoise?: number;
  seed?: number;
  shoulder?: number;
}

export function createMountain(params?: MountainParams): Geometry;

// ============================================================================
// Builders — src/builders/env_builder.js
// ============================================================================

export interface GroundParams {
  width?: number;
  depth?: number;
  thickness?: number;
  bevel?: number;
  bevelSegments?: number;
  material?: Material | null;
  y?: number;
}

export interface ReflectingPoolParams {
  width?: number;
  depth?: number;
  rimWidth?: number;
  rimHeight?: number;
  basinDepth?: number;
  waterDrop?: number;
  bevel?: number;
  bevelSegments?: number;
  rimMaterial?: Material | null;
  basinMaterial?: Material | null;
  waterMaterial?: Material | null;
}

export interface StonePathParams {
  path?: XZInput[];
  slabWidth?: number;
  slabLength?: number;
  thickness?: number;
  gap?: number;
  jitter?: number;
  rotJitter?: number;
  bevel?: number;
  bevelSegments?: number;
  seed?: number;
  heightFn?: HeightFunction | null;
  material?: Material | null;
}

export interface GrassPatchParams {
  bounds?: XZBounds;
  count?: number;
  seed?: number;
  bladeHeight?: number;
  bladeWidth?: number;
  heightFn?: HeightFunction | null;
  material?: Material | null;
  minSpacing?: number;
  wind?: boolean;
}

export function createGround(params?: GroundParams): Mesh;
export function createReflectingPool(params?: ReflectingPoolParams): Group;
export function createStonePath(params?: StonePathParams): Group;
export function createGrassPatch(params?: GrassPatchParams): InstancedMesh;

// ============================================================================
// Importers — src/importers/obj_loader.js
// ============================================================================

export type TextureMapKind = 'albedo' | 'emissive' | 'normal' | 'roughness';

export interface MTLTextureEntry {
  albedo?: string;
  emissive?: string;
  normal?: string;
  roughness?: string;
}

export interface ParseMTLResult {
  materials: Map<string, Material>;
  warnings: string[];
  textures: Map<string, MTLTextureEntry>;
}

export interface OBJTextureRequest {
  material: Material;
  kind: TextureMapKind;
  path: string;
}

export interface ParseOBJOptions {
  mtlText?: string | null;
  flipV?: boolean;
  name?: string;
}

export interface ParseOBJResult {
  root: Group;
  materials: Material[];
  warnings: string[];
  textureRequests: OBJTextureRequest[];
}

export interface DecodedImage {
  width: number;
  height: number;
  /** RGBA8 */
  data: Uint8Array | Uint8ClampedArray;
}

export type DecodeImageHook = (bytes: Uint8Array, mimeType: string) => DecodedImage | Promise<DecodedImage>;
export type LoadTextureHook = (path: string, kind: TextureMapKind) => DecodedImage | Promise<DecodedImage>;

export interface LoadOBJOptions extends ParseOBJOptions {
  mtlUrl?: string | null;
  decodeImage?: DecodeImageHook | null;
  loadTexture?: LoadTextureHook | null;
}

export function parseMTL(text: string): ParseMTLResult;
export function parseOBJ(text: string, options?: ParseOBJOptions): ParseOBJResult;
export function loadOBJ(url: string, options?: LoadOBJOptions): Promise<Group>;

// ============================================================================
// Importers — src/importers/glb_loader.js
// ============================================================================

export interface Ktx2Info {
  width: number;
  height: number;
  vkFormat: number;
  supercompression: number;
  levelCount: number;
  levelByteOffset: number;
  levelByteLength: number;
  /** 僅原生支援格式（未壓縮 RGBA8 UNORM/SRGB）為 level 0 RGBA8；其餘 null */
  data: Uint8Array | null;
  error: string | null;
}

export interface Ktx2DecodeInfo {
  width: number;
  height: number;
  vkFormat: number;
}

export type DecodeKtx2Hook = (bytes: Uint8Array, info: Ktx2DecodeInfo) => DecodedImage | Promise<DecodedImage>;

export interface GLBParseOptions {
  decodeImage?: DecodeImageHook | null;
  decodeKtx2?: DecodeKtx2Hook | null;
  atlasMaxSize?: number;
  baseUrl?: string | null;
}

export interface PrismAtlases {
  albedo: TextureAtlas | null;
  normal: TextureAtlas | null;
  orm: TextureAtlas | null;
}

export interface AtlasSetInput {
  albedo?: TextureAtlas | null;
  normal?: TextureAtlas | null;
  orm?: TextureAtlas | null;
}

export interface ParseGLBResult {
  root: Group;
  atlases: PrismAtlases | null;
  materials: Material[];
  warnings: string[];
  animations: AnimationClip[];
  skins: SkinnedMesh[];
  lights: Light[];
}

export function readKtx2(bytes: ArrayBuffer | ArrayBufferView): Ktx2Info;
export function parseGLB(arrayBuffer: ArrayBuffer | ArrayBufferView, options?: GLBParseOptions): Promise<ParseGLBResult>;
export function loadGLB(url: string, options?: GLBParseOptions): Promise<Group>;

// ============================================================================
// Importers — src/importers/hdr_loader.js（M16：Radiance .hdr 解碼）
// ============================================================================

export interface ParsedHDR {
  width: number;
  height: number;
  data: Float32Array;
  exposure?: number;
}

export type HDRSource = string | Uint8Array | ArrayBuffer | ArrayBufferView | ParsedHDR | { url: string };

export function parseHDR(input: Uint8Array | ArrayBuffer | ArrayBufferView): ParsedHDR;
export function loadHDR(source: HDRSource): Promise<ParsedHDR>;
export function floatToHalf(value: number): number;
export function hdrToRGBA16F(hdr: ParsedHDR): Uint16Array;

// ============================================================================
// Importers — src/importers/image_loader.js（M20：雙模式貼圖載入）
// ============================================================================

export interface DecodedImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export function resolveAssetURL(source: string): string;
export function loadImagePixels(source: string | Blob | ArrayBuffer | ArrayBufferView, options?: { mimeType?: string }): Promise<DecodedImage>;
export function loadTextureInto(atlas: TextureAtlas, key: string, source: string | Blob | ArrayBuffer | ArrayBufferView, options?: { mimeType?: string }): Promise<DecodedImage>;

// ============================================================================
// Exporters — src/exporters/glb_exporter.js
// ============================================================================

export interface ExportGLBOptions {
  animations?: AnimationClip[];
  includeMaterials?: boolean;
}

export function exportGLB(root: Object3D, options?: ExportGLBOptions): ArrayBuffer;

// ============================================================================
// Renderer — src/renderer/renderer.js
// ============================================================================

export type RenderMode = 'pathtrace' | 'hybrid';
export type TonemapMode = 'agx' | 'neutral';

export type PassHookStage =
  | 'beforePathtrace'
  | 'afterPathtrace'
  | 'beforeDenoise'
  | 'afterDenoise'
  | 'beforeBlit'
  | 'afterBlit'
  | 'beforeShadow'
  | 'beforeHybrid'
  | 'afterHybrid';

export interface DenoiseOptions {
  enabled?: boolean;
  iterations?: number;
  sigmaNormal?: number;
  sigmaDepth?: number;
  sigmaAlbedo?: number;
  blendSamples?: number;
}

export interface SsaoOptions {
  enabled?: boolean;
  radius?: number;
  intensity?: number;
  bias?: number;
  power?: number;
}

export interface BloomOptions {
  enabled?: boolean;
  threshold?: number;
  strength?: number;
}

export interface FogNoiseOptions {
  /** 密度調變強度（0 = 均勻解析霧；1 = 完全受 3D 噪聲調變） */
  amount?: number;
  /** 3D 噪聲世界頻率（> 0） */
  scale?: number;
}

export interface FogOptions {
  enabled?: boolean;
  density?: number;
  heightMin?: number;
  heightMax?: number;
  anisotropy?: number;
  albedo?: [number, number, number];
  /** M17：異質介質霧（false 關閉 / true 用預設 amount=0.6 scale=0.15） */
  noise?: FogNoiseOptions | boolean;
}

export interface SkyOptions {
  rayleigh?: number;
  mie?: number;
  mieG?: number;
  intensity?: number;
  /** sRGB hex 或 linear [r,g,b] */
  groundColor?: number | [number, number, number];
  horizonBlend?: number;
  sunAngularRadius?: number;
  /** M16：HDRI 環境圖（URL / { url } / parseHDR 結果）；設定後取代解析天空與雲星 */
  hdri?: string | { url: string } | ParsedHDR | null;
}

export interface WindOptions {
  enabled?: boolean;
  strength?: number;
  speed?: number;
  turbulence?: number;
}

export interface WaterOptions {
  enabled?: boolean;
  scale?: number;
  strength?: number;
}

export interface RendererStats {
  mode: RenderMode;
  frame: number;
  samples: number;
  width: number;
  height: number;
  canvasWidth: number;
  canvasHeight: number;
  triangles: number;
  instances: number;
  materials: number;
  lights: number;
  emissiveTris: number;
  drawCalls: number;
  /** 當幀被 hybrid 視錐體剔除的 draw 數（PT 為 0） */
  culled: number;
  blasNodes: number;
  tlasNodes: number;
  spotShadowCount: number;
  frameTimeMs: number;
  fps: number;
}

export interface FlareOptions {
  enabled?: boolean;
  threshold?: number;
  strength?: number;
  arms?: number;
  length?: number;
  sharpness?: number;
  halo?: number;
  rotation?: number;
  tint?: [number, number, number];
}

/** M12：混合模式 image-based lighting；false 停用、true 用預設值，或完整選項 */
export interface IBLOptions {
  enabled?: boolean;
  quality?: 'low' | 'medium' | 'high';
  intensity?: number;
}

export interface RendererOptions {
  mode?: RenderMode;
  exposure?: number;
  tonemap?: TonemapMode;
  maxBounces?: number;
  clampIndirect?: number;
  clampRadiance?: number;
  rrStartBounce?: number;
  rrFactor?: number;
  denoise?: DenoiseOptions | false;
  sky?: SkyOptions | false;
  /** false 停用；true 使用預設值；物件啟用 PT 介質霧（hybrid 不套用） */
  fog?: FogOptions | boolean;
  wind?: WindOptions;
  water?: WaterOptions;
  resolutionScale?: number;
  maxPixelRatio?: number;
  autoResize?: boolean;
  shadowMapSize?: number;
  spotShadowMapSize?: number;
  ssao?: SsaoOptions | false;
  bloom?: BloomOptions | false;
  /** 螢幕空間星芒眩光（flare.wgsl，PT 與 hybrid 共用 blit） */
  flare?: FlareOptions | false;
  /** M12：真 IBL（僅 hybrid）；false 停用、true 用預設值 */
  ibl?: IBLOptions | boolean;
  /** hybrid 逐 draw 世界 AABB 視錐體剔除（預設 true） */
  frustumCulling?: boolean;
  msaa?: 1 | 2 | 4;
  emissiveSampling?: boolean;
  /** M18：PT temporal reprojection（預設 true；false 恢復「相機移動即重置累積」） */
  temporalReprojection?: boolean;
  atlasMaxSize?: number;
  onLost?: ((info: GPUDeviceLostInfo) => void) | null;
  onStats?: ((stats: RendererStats) => void) | null;
}

export interface PrismRTOptions extends RendererOptions {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  scene: Object3D;
  camera?: Camera | null;
}

export interface RenderFrameInfo {
  sampleIndex: number;
  time: number;
  mode: RenderMode;
  width: number;
  height: number;
  frameIndex: number;
  denoiseMix: number;
}

export interface PassHookContext {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
  renderer: PrismRT;
  frame: RenderFrameInfo;
}

export type PassHookFn = (context: PassHookContext) => void;

export interface ResolvedSkyOptions {
  rayleigh: number;
  mie: number;
  mieG: number;
  intensity: number;
  groundColor: [number, number, number];
  horizonBlend: number;
  sunAngularRadius: number;
}

/** 合併預設值後的 renderer.options 形狀 */
export interface ResolvedRendererOptions {
  mode: RenderMode;
  exposure: number;
  tonemap: TonemapMode;
  maxBounces: number;
  clampIndirect: number;
  clampRadiance: number;
  rrStartBounce: number;
  rrFactor: number;
  denoise: Required<DenoiseOptions> | false;
  wind: Required<WindOptions>;
  water: Required<WaterOptions>;
  sky: ResolvedSkyOptions | false;
  resolutionScale: number;
  maxPixelRatio: number;
  shadowMapSize: number;
  spotShadowMapSize: number;
  ssao: Required<SsaoOptions> | false;
  bloom: Required<BloomOptions> | false;
  fog: Required<FogOptions> | false;
  /** M12：解析後的 IBL 設定（false 或完整必要欄位） */
  ibl: false | Required<IBLOptions>;
  frustumCulling: boolean;
  msaa: 1 | 2 | 4;
  autoResize: boolean;
  emissiveSampling: boolean;
  atlasMaxSize: number;
  onLost: ((info: GPUDeviceLostInfo) => void) | null;
  onStats: ((stats: RendererStats) => void) | null;
}

/**
 * PrismRT — WebGPU 渲染器主類別（pathtrace / hybrid 雙模式 + 共用 blit 色調映射）。
 * 靜態擴充登錄：PrismRT.registerMaterialPreset、PrismRT.registerProceduralTexture、PrismRT.registerGeometryGenerator。
 */
export class PrismRT {
  /** 由 src/index.js 掛載：與具名匯出 registerMaterialPreset 相同函式 */
  static registerMaterialPreset: typeof registerMaterialPreset;
  /** 由 src/index.js 掛載：與具名匯出 registerProceduralTexture 相同函式 */
  static registerProceduralTexture: typeof registerProceduralTexture;
  /** 由 src/index.js 掛載：與具名匯出 registerGeometryGenerator 相同函式 */
  static registerGeometryGenerator: typeof registerGeometryGenerator;

  constructor(options: PrismRTOptions);

  canvas: HTMLCanvasElement | OffscreenCanvas;
  scene: Object3D;
  camera: Camera;
  options: ResolvedRendererOptions;
  mode: RenderMode;
  time: number;
  animateTime: boolean;
  onUpdate: ((dt: number, time: number) => void) | null;
  autoResize: boolean;
  initialized: boolean;
  lost: boolean;
  lastError: Error | null;
  lastValidationError: string | null;
  atlases: AtlasSetInput | null;
  atlasViews: { albedo: GPUTextureView; normal: GPUTextureView; orm: GPUTextureView } | null;
  internalSize: { width: number; height: number };
  drawList: { opaque: any[]; transparent: any[] };
  stats: RendererStats;
  adapter?: GPUAdapter;
  device?: GPUDevice | null;
  /** init() 後建立：場景緩衝登錄表 */
  gpuBuffers?: GPUBufferRegistry;
  context?: GPUCanvasContext;
  format?: string;
  sunLight?: Light | null;

  /** 取得 adapter/device、設定 canvas、建立噪聲體積與 atlas、上傳場景、初始化 PT/Hybrid/Blit 管線 */
  init(): Promise<this>;
  start(): this;
  stop(): this;
  renderFrame(dt?: number): RendererStats;
  setMode(mode: RenderMode): this;
  setScene(scene: Object3D): this;
  setCamera(camera: Camera): this;
  setAtlases(atlases: AtlasSetInput | null): this;
  markDirty(): this;
  resetAccumulation(): this;
  resize(width: number, height: number): this;
  addPassHook(stage: PassHookStage, fn: PassHookFn): this;
  removePassHook(stage: PassHookStage, fn: PassHookFn): this;
  dispose(): void;
}

// ============================================================================
// Collision — src/core/collision.js (M13)
// ============================================================================

/** { min, max } 盒狀輸入；亦接受 AABB 實例 */
export interface BoxInput {
  min: Vec3Input;
  max: Vec3Input;
}
export interface AabbShape extends BoxInput {
  type?: 'aabb';
}
export interface SphereShape {
  type?: 'sphere';
  center: Vec3Input;
  radius: number;
}
export interface CapsuleShape {
  type?: 'capsule';
  a: Vec3Input;
  b: Vec3Input;
  radius: number;
}
/** 省略 type 時依欄位推斷：min/max → aabb、center → sphere、a/b → capsule */
export type CollisionShape = AabbShape | SphereShape | CapsuleShape;
export type CollisionBox = BoxInput | AABB;

export interface CollisionProxy {
  object: Object3D;
  instanceId: number | null;
  box: AABB;
}

export interface SweepOptions {
  maxDistance?: number;
  recursive?: boolean;
  near?: number;
}

/** sweepSphere 最近命中；字段與 RaycasterHit 對齊 */
export interface SweepHit {
  distance: number;
  point: Vec3;
  normal: Vec3;
  object: Object3D;
  faceIndex: number;
  instanceId: number | null;
  uv: [number, number] | null;
}

export function aabbOverlap(a: CollisionBox, b: CollisionBox): boolean;
export function sphereOverlap(a: SphereShape, b: SphereShape): boolean;
export function capsuleOverlap(a: CapsuleShape, b: CapsuleShape): boolean;
export function sphereAabbOverlap(sphere: SphereShape, box: CollisionBox): boolean;
export function capsuleSphereOverlap(capsule: CapsuleShape, sphere: SphereShape): boolean;
/** 取樣近似；samples 越大越精確 */
export function capsuleAabbOverlap(capsule: CapsuleShape, box: CollisionBox, samples?: number): boolean;
/** 依形狀類型自動派遣；options.samples 供 capsule-aabb 使用 */
export function overlap(a: CollisionShape, b: CollisionShape, options?: { samples?: number }): boolean;

export interface CollisionWorldOptions {
  [key: string]: unknown;
}

/** 由 Scene / Object3D 集合建立 AABB proxy；每次 update() 重算 */
export class CollisionWorld {
  constructor(objects?: Object3D | Object3D[], options?: CollisionWorldOptions);
  objects: Object3D[];
  proxies: CollisionProxy[];
  version: number;
  update(): this;
  query(box: CollisionBox, out?: CollisionProxy[]): CollisionProxy[];
  readonly count: number;
}

export function createCollisionWorld(objects: Object3D | Object3D[], options?: CollisionWorldOptions): CollisionWorld;
export function sweepSphere(
  origin: Vec3Input,
  direction: Vec3Input,
  radius: number,
  objects: Object3D | Object3D[],
  options?: SweepOptions,
): SweepHit | null;

export interface ResolveOptions {
  iterations?: number;
  skin?: number;
}

export interface SphereResolveResult {
  position: Vec3;
  contacts: number;
}

export interface CapsuleResolveOptions extends ResolveOptions {
  /** 沿線段取樣數（>= 2）；預設 3 */
  samples?: number;
}

export interface CapsuleResolveResult {
  a: Vec3;
  b: Vec3;
  radius: number;
  contacts: number;
}

export function resolveSphere(
  position: Vec3Input,
  radius: number,
  worldOrObjects: CollisionWorld | Object3D | Object3D[],
  options?: ResolveOptions,
): SphereResolveResult;
/** 取樣近似：沿線段推球後平均位移套用至兩端點 */
export function resolveCapsule(
  capsule: CapsuleShape,
  worldOrObjects: CollisionWorld | Object3D | Object3D[],
  options?: CapsuleResolveOptions,
): CapsuleResolveResult;

// ============================================================================
// LOD — src/core/lod.js (M14)
// ============================================================================

export interface LODLevelOptions {
  geometry: Geometry;
  /** 切換至此關卡的最小相機距離（升序）；預設 0 */
  distance?: number;
  name?: string;
}

export class LODLevel {
  constructor(params: LODLevelOptions);
  geometry: Geometry;
  name: string;
  distance: number;
  readonly version: number;
  readonly triangleCount: number;
  getBounds(): AABB;
}

export interface LODGroupOptions {
  name?: string;
  position?: Vec3Input;
  /** Object3D-like（具 getWorldPosition 或 position） */
  object?: Object3D | null;
  levels?: Array<LODLevel | LODLevelOptions>;
}

export interface LODUpdateResult {
  level: LODLevel;
  index: number;
  distance: number;
  culled: boolean;
  visible: boolean;
}

/** 依相機距離選級 + M10 Frustum 視錐剔除；純 CPU，不碰渲染器 */
export class LODGroup {
  constructor(options?: LODGroupOptions);
  name: string;
  position: Vec3;
  object: Object3D | null;
  visible: boolean;
  levels: LODLevel[];
  addLevel(level: LODLevel | LODLevelOptions): LODLevel;
  clearLevels(): this;
  setPosition(p: Vec3Input): this;
  getWorldPosition(target?: Vec3): Vec3;
  distanceTo(cameraPosition: Vec3Input): number;
  getBounds(target?: AABB): AABB;
  getWorldBounds(target?: AABB): AABB;
  select(cameraPosition: Vec3Input): LODLevel;
  update(cameraPosition: Vec3Input, frustum?: Frustum | null): LODUpdateResult;
  /** duck-typing：設定 mesh.geometry 與 mesh.visible */
  applyTo(mesh: { geometry: Geometry; visible: boolean }, cameraPosition: Vec3Input, frustum?: Frustum | null): LODUpdateResult;
}

export type LODFactory = (options?: Record<string, unknown>) => LODGroup;
export function registerLOD(name: string, factory: LODFactory): LODFactory;
export function getLOD(name: string): LODFactory;
export function createLOD(name: string, options?: Record<string, unknown>): LODGroup;
export function listLODs(): string[];

// ============================================================================
// Blue noise & FFT ocean — src/core/blue_noise.js / src/core/water.js（M23 / M24）
// ============================================================================

export function generateBlueNoiseTile(size?: number, seed?: number): Uint8Array;
export function generateBlueNoiseRGBA(size?: number, seed?: number): Uint8Array;

export interface OceanWaveField {
  resolution: number;
  height: Float32Array;
  min: number;
  max: number;
}

export interface OceanWaveOptions {
  resolution?: number;
  worldSize?: number;
  windSpeed?: number;
  windDirection?: number;
  time?: number;
  gravity?: number;
  seed?: number;
}

export function createOceanWaveField(options?: OceanWaveOptions): OceanWaveField;
