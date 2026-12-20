# PrismRT API 參考

唯一公開入口為 `src/index.js`（打包後為 `dist/prismrt.js`），全部採具名匯出（無 default export）。合約細節（GPU byte layout、binding、規則）以 [AGENTS.md](AGENTS.md) 為準。

```js
import {
  PrismRT, Scene, Camera, Light, Mesh, InstancedMesh, Group, Object3D, attachToSocket,
  Material, TextureAtlas, Geometry, BVH, TLAS, OrbitControls,
  Vec2, Vec3, Vec4, Quat, Mat4, AABB, Ray, PRNG,
  createBeveledBox, createLathe, createSweep, createTube, createBeveledExtrude, createHoledWall,
  createCylinder, createSphere, createTerrain, createPlane,
  mergeGeometries, transformGeometry, scatterOnHeightField, filterByMinSpacing, snapToHeight, evaluateHeightFieldNormal,
  registerMaterialPreset, registerProceduralTexture, registerGeometryGenerator, createGeometry,
  generateNoiseVolume,
  // builders / importers
  createPavilion, createStaircase, createWindowFrame, createWallPanel,
  createScrewGeometry, createScrewArray, createMetalPanel, createGlassware,
  createLeafGeometry, createTree, createLeafCluster,
  createGround, createReflectingPool, createStonePath, createGrassPatch,
  parseOBJ, loadOBJ, parseMTL, parseGLB, loadGLB,
} from './src/index.js';
```

`PrismRT` 靜態屬性：`PrismRT.registerMaterialPreset`、`PrismRT.registerProceduralTexture`、`PrismRT.registerGeometryGenerator`。

錯誤處理：所有參數錯誤皆 `throw new Error('PrismRT: ...')`；不靜默忽略。

---

## 1. Math（`src/core/math.js`）

常數：`EPSILON, PI, TWO_PI, DEG2RAD, RAD2DEG`。
函式：`clamp(x,min,max)`、`lerp(a,b,t)`、`smoothstep(e0,e1,x)`、`degToRad(d)`、`radToDeg(r)`、`srgbToLinear(c)`、`linearToSrgb(c)`、`colorFromHex(hex) -> [r,g,b]`（hex 視為 sRGB，回傳線性）。
幾何工具：`computeNormals(positions, indices) -> Float32Array(3V)`、`computeTangents(positions, normals, uvs, indices) -> Float32Array(4V)`（xyz 切線 + w 手性 ±1）、`computeCurvature(positions, normals, indices) -> Float32Array(V)`（+凸 −凹，[-1,1]）。

- `Vec2(x=0,y=0)`：set/copy/clone/add/sub/scale/dot/length/normalize/distanceTo/toArray。
- `Vec3(x=0,y=0,z=0)`：set/copy/clone/add/addVectors/addScaledVector/sub/subVectors/mul/scale/negate/dot/cross/crossVectors/lengthSq/length/normalize/setLength/lerp/distanceTo/distanceToSquared/transformQuat/applyMat4/angleTo/equals/fromArray/toArray。
- `Vec4(x,y,z,w)`：set/copy/clone/dot/toArray。
- `Quat(x,y,z,w=1)`：set/copy/clone/identity/setFromAxisAngle(axis, angleRad)/setFromEuler(x,y,z,order='XYZ')/setFromRotationMatrix(m)/multiply/premultiply/multiplyQuaternions/conjugate/invert/normalize/slerp(qb,t)/rotateVec3(v)/equals/toArray。
- `Mat4`：column-major `elements: Float32Array(16)`。`identity/set(...rowMajor16)/copy/clone/multiply/premultiply/multiplyMatrices/makeTranslation/makeRotationX|Y|Z/makeRotationAxis/makeScale/compose(pos,quat,scale)/decompose(pos,quat,scale)/invert/transpose/determinant/perspective(fovYRad, aspect, near, far)（WebGPU z∈[0,1]）/orthographic/lookAt(eye,target,up)（回傳 view 矩陣）/transformPoint/transformDirection/getTranslation/equalsApprox`。
- `AABB(min?, max?)`：set/copy/clone/makeEmpty/isEmpty/expandByPoint/expandByAABB/grow(amount)/getCenter/getSize/surfaceArea/containsPoint/intersectsAABB/intersectRay/transform(mat4)。
- `Ray(origin?, direction?)`。
- `PRNG(seed)`（mulberry32）：`next()` [0,1)、`range(a,b)`、`int(n)`、`unitVec3()`。

座標系：右手系、Y 向上、相機看向 −Z；單位公尺；`Camera.fov`、`Light.angle` 為度，三角函式與 `anisotropyRotation` 為弧度。

---

## 2. GPU 常數與工具（`src/core/gpu_buffer.js`）

- Stride／大小常數：`VERTEX_STRIDE(64)`、`BVH_NODE_STRIDE(32)`、`INSTANCE_STRIDE(128)`、`MATERIAL_STRIDE(320)`、`LIGHT_STRIDE(64)`、`EMISSIVE_TRI_STRIDE(64)`、`CAMERA_UBO_SIZE(128)`、`FRAME_PARAMS_UBO_SIZE(256)`、`SHADOW_UBO_SIZE(64)`、`DENOISE_PARAMS_UBO_SIZE(64)`、`BLIT_PARAMS_UBO_SIZE(64)`、`SPOT_SHADOW_COUNT(4)`、`MAX_SPOT_SHADOWS(4)`、`SPOT_SHADOW_UBO_SIZE(256)`、`SPOT_LAYER_UBO_SIZE(16)`、`SSAO_PARAMS_UBO_SIZE(64)`、`MAX_LIGHTS(64)`、`MAX_EMISSIVE_TRIS(65536)`、`NOISE_VOLUME_SIZE(64)`。
- Offset 表：`VERTEX_OFFSETS、BVH_NODE_OFFSETS、INSTANCE_OFFSETS、MATERIAL_OFFSETS、LIGHT_OFFSETS、EMISSIVE_TRI_OFFSETS、CAMERA_OFFSETS、FRAME_PARAM_OFFSETS（含 misc@160、fogAlbedo@176）、SHADOW_UBO_OFFSETS、DENOISE_PARAM_OFFSETS、BLIT_PARAM_OFFSETS、SSAO_PARAM_OFFSETS`。
- 位元旗標：`TEX_FLAG`（ALBEDO/NORMAL/ORM/EMISSIVE 及 *_TILE）、`MATERIAL_FLAG`（DOUBLE_SIDED）、`INSTANCE_FLAG`（WIND、WATER、EMISSIVE_LISTED）、`FRAME_FLAG`（WIND、SKY、EMISSIVE_NEE、WATER、FOG、SUN_SHADOW）。
- `alignTo(n, alignment)`、`assertAlignment(offset, alignment, label)`、`nextPowerOfTwo(n)`。
- `BufferWriter(initialBytes)`：`align(n)`、`f32(...values)`、`u32(...values)`、`vec3(x,y,z)`、`vec4(...)`、`mat4(elements)`、`bytes(uint8)`、`byteLength`、`finish() -> ArrayBuffer`。
- `createGPUBuffer(device, { label, size, usage, data? })`、`writeGPUBuffer(device, buffer, byteOffset, data)`（`byteOffset` 為位元組偏移；`data` 為 TypedArray 或 ArrayBuffer）、`GPUBufferRegistry`（`create/replace/get/has/destroy/destroyAll`）。
- 材質打包：`packMaterialBuffer(materials) -> ArrayBuffer`、`writeMaterialToViews(material, f32View, u32View, byteOffset, index?)`。

---

## 3. Scene（`src/core/scene.js`）

- `Object3D`：`position: Vec3`、`quaternion: Quat`、`scale: Vec3`、`visible`、`name`、`parent`、`children`、`userData`、`matrix`、`matrixWorld`。`add(...objects)`、`remove(o)`、`clear()`、`getObjectByName(name)`、`traverse(fn)`、`traverseVisible(fn)`、`updateMatrix()`、`updateMatrixWorld(parentWorld?)`、`getWorldPosition(target?)`、`localToWorld(v)`、`worldToLocal(v)`、`lookAt(target, up?)`（+Z 朝向目標）、`addSocket(name, position?, quaternion?) -> Object3D`、`getSocket(name)`。**沒有 Euler `.rotation`**，請用 `quaternion.setFromEuler(x,y,z,'XYZ')`。
- `Group`：空容器。
- `Mesh(geometry, material, { name, castShadow=true, wind=false, water=false })`。
- `InstancedMesh(geometry, material, count | transforms[], { name, castShadow=true, wind=false, water=false })`：`count`、`instanceMatrix: Float32Array(count*16)`、`instanceSeeds: Uint32Array|null`。`setMatrixAt(i, Mat4 | {position, quaternion, scale})`、`getMatrixAt(i, target?)`、`setTransformAt(i, position, quaternion, scale)`、`setSeeds(seeds)`（逐實例 seed，覆寫 `(material.seed + i + 1)`）、`computeBounds() -> AABB`。
- `Light(type='point', { color=0xffffff, intensity=1, position?, target?, range=0, angle=30, penumbra=0.3, sourceRadius=0, castShadow=true, name? })`：`type` ∈ `'directional' | 'point' | 'spot'`（非法 throw）。`angle`（spot 半角，度）、`penumbra` 0..1、`range` ≤ 0 無限、`castShadow` 控制 hybrid 陰影貼圖繪製。`setDirection(dir)`、`lookAt(target)`、`getDirection(target?)`（回傳光行進方向，−Z）。`color` 接受 sRGB hex（轉線性）或線性 `[r,g,b]`；`intensity` 乘上。
- `Camera({ fov=45, near=0.05, far=1000, aspect=1, aperture=0, focusDistance=0, autoFocus=true, position?, target?, name? })`：`lookAt(target, up?)`（−Z 朝向目標）、`getWorldDirection(target?)`、`getViewMatrix(out?)`、`getProjectionMatrix(aspectOverride?, out?)`。`aperture > 0` 啟用薄透鏡景深（焦點距離 `focusDistance`；`autoFocus` 時由 OrbitControls 設為軌道半徑）。
- `Scene extends Object3D`：`computeBounds() -> AABB`。
- `attachToSocket(socketOwner, socketName, child, { preserveWorld=false })`：找不到 socket 或名稱重複皆 throw。
- `lerpCameraPose(camera, from, to, t)`：`from`/`to` 為 `{ position: [x,y,z], target: [x,y,z] }`，線性插值並更新 `camera.position` 與 `camera.lookAt(target)`，回傳 `camera`。
- `LIGHT_TYPES`。

---

## 4. Geometry（`src/core/geometry.js`）

`class Geometry({ positions, normals?, uvs?, tangents?, curvature?, indices, name? })`：`vertexCount`、`triangleCount`、`version`（初始 0，供外部快取失效；蒙皮/morph 更新時自動遞增）、`bounds`、`computeBounds()`（快取；改動頂點後需先 `bounds = null`）、`computeNormals()`（重算並回傳 normals）、`computeTangents()`、`ensureAttributes()`（補齊 normals/uvs/tangents/curvature）、`clone()`。生成器回傳的 Geometry 已含全部屬性。

生成器（全部回傳 `Geometry`，單位公尺；參數非法 throw）：

| 函式 | 參數（預設） | 說明 |
|---|---|---|
| `createBeveledBox` | `{ width=1, height=1, depth=1, radius=0.05, bevelSegments=3, segments=1, pivot='center'\|'bottom' }` | 每面內縮 + 圓角投影；`radius` 夾在最小半邊長；`radius=0` 退化為方盒 |
| `createLathe` | `{ profile:[[r,y],...], segments=48, phiStart=0, phiLength=2π }` | 繞 Y 軸旋轉；剖面由底中心向外再向上（2D 法線 `(dy,−dr)` 朝外） |
| `createSweep` | `{ path:[Vec3\|[x,y,z]...], radius=0.02 \| number[], radialSegments=12, closed=false, capStart=true, capEnd=true }` | 平行移動框架；封閉路徑首尾扭轉均勻補償；半徑可逐點陣列 |
| `createTube` | `{ path, radius, radialSegments=12, closed=false }` | = `createSweep` 無端蓋 |
| `createBeveledExtrude` | `{ shape:[[x,y]...], holes?:[[[x,y]...]], depth=0.02, bevelSize=0.004, bevelSegments=2 }` | 沿 +Z（z∈[0,depth]）；ear clipping + 孔洞橋接；`depth > 2*bevelSize`；自交/重疊孔/越界 throw |
| `createHoledWall` | `{ width, height, thickness, holes:[{x,y,radius}\|{x,y,width,height}\|{x,y,shape}], bevel=0.006, bevelSegments=2 }` | XY 平面、z 置中；圓孔以 32 邊形近似 |
| `createCylinder` | `{ radiusTop=1, radiusBottom=1, height=2, radialSegments=32, heightSegments=1, capTop=true, capBottom=true }` | 圓錐/圓柱，可為 0 半徑作尖錐 |
| `createSphere` | `{ radius=0.5, widthSegments=32, heightSegments=16 }` | 精確極點、無退化三角 |
| `createTerrain` | `{ width=10, depth=10, widthSegments=64, depthSegments=64, heightFunction:(x,z)=>y }` | XZ 平面；UV (u,v) |
| `createPlane` | `{ width=1, depth=1, widthSegments=1, depthSegments=1 }` | XZ 平面、法線 +Y |
| `createTerrain` 等 | 見上 | |

工具：
- `mergeGeometries(geometries) -> Geometry`（空陣列 throw）
- `transformGeometry(geometry, mat4) -> Geometry`（法線 inverse-transpose、切線正交化並依 det 調整手性、det<0 翻轉纏繞）
- `evaluateHeightFieldNormal(heightFn, x, z, eps=0.01) -> Vec3`
- `scatterOnHeightField(heightFn, { bounds:{minX,maxX,minZ,maxZ}, count, seed=1, minSpacing=0, minNormalY? }) -> { position:Vec3, normal:Vec3 }[]`（決定性；無法在 `count*40` 次嘗試內放滿 → throw）
- `filterByMinSpacing(points, minSpacing, getXZ?)`
- `snapToHeight(points, heightFn, offset=0)`
- 登錄表：`registerGeometryGenerator(name, fn)`、`getGeometryGenerator(name)`、`createGeometry(name, params)`、`listGeometryGenerators()`；內建名稱：`beveledBox, lathe, sweep, beveledExtrude, holedWall, cylinder, sphere, terrain, plane, tube`。

---

## 5. Material（`src/core/material.js`）

```js
new Material({
  name, color, baseColor,            // color: sRGB hex 別名 → baseColor（線性）
  emissive, emissiveColor, emissiveStrength,
  attenuationColor, attenuationDistance,   // Beer-Lambert；distance ≤ 0 無吸收
  sheenColor, sheenRoughness, sheen,
  subsurfaceColor, subsurface, translucencyColor, translucency,
  metallic, roughness, ior, normalScale, opacity,
  clearcoat, clearcoatRoughness, transmission,
  anisotropy, anisotropyRotation, thickness, dispersion,
  microBump, procedural, proceduralScale, proceduralDetail, proceduralStrength,
  cavity, edgeWear, edgeWearWidth, bottomWet, wetHeight, scratches, dirt, roughnessVariation,
  doubleSided, waterSurface, castShadow, seed,
  uvScale: [1,1], uvOffset: [0,0],
  maps: { albedo?: { rect:[u0,v0,u1,v1], tile? }, normal?, orm?, emissive? },
});
```

- 顏色：`color`/`emissiveColor` 為 sRGB hex 別名；`baseColor`/`emissive`/`attenuationColor`/`sheenColor`/`subsurfaceColor`/`translucencyColor` 接受線性 `[r,g,b]` 或 hex 數值（視為 sRGB → 線性）。未知參數 throw。
- 欄位型別：`baseColor/emissive/attenuationColor/sheenColor/subsurfaceColor/translucencyColor: Vec3`、`uvScale/uvOffset: Vec2`，其餘數值。
- `Material.fromPreset(name, overrides?)`、`Material.fromParams(m)`、`material.clone()`。
- 內建 preset（67 個）：`default, concrete, wood, oak, walnut, teak, pine, birch, bamboo, darkWood, lacqueredWood, vermilion, brushedMetal, steel, aluminum, brass, copper, bronze, gold, silver, chrome, iron, rust, titanium, fabric, linen, velvet, suede, silk, leather, stone, slate, marble, granite, limestone, sandstone, brick, terracotta, roofTile, gravel, sand, stucco, drywall, asphalt, soil, moss, plaster, glass, frostedGlass, acrylic, ice, mirror, water, leaf, sakura, jade, ceramic, rubber, plastic, glossyPlastic, carPaint, paper, cardboard, wax, foam, cork, snow, emissive`。
- 登錄 API：`registerMaterialPreset(name, paramsOrFactory)`（factory `(overrides) => params`）、`getMaterialPreset(name)`、`hasMaterialPreset(name)`、`listMaterialPresets()`。
- 程序化：`PROCEDURAL_IDS`（`none:0, concrete:1, wood:2, brushedMetal:3, fabric:4, stone:5, asphalt:6, soil:7, moss:8, plaster:9, leaf:10, glassMicro:11, ceramic:12, jade:13, brick:14, roofTile:15`）；`registerProceduralTexture(name, { wgsl })`（name 需為 WGSL 識別碼、wgsl 必須定義 `fn prismProc_<name>(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample`；ID 自 64 起；同名重註冊覆寫並遞增 `getProceduralVersion()`）；`getProceduralId(name)`、`getCustomProceduralEntries()`、`getProceduralVersion()`、`listProceduralTextures()`。
- `ProcSample { albedoMul: vec3f, height: f32, roughnessAdd: f32, ao: f32 }`；`evalProcedural(id, p, n, curv, seed, scale, detail, strength)`。
- `Material.fromPreset('glass')` 預設 `thickness=0.006, transmission=1, doubleSided=true, castShadow=false`；`water` preset 具 `waterSurface=true`、`ior=1.333`、`thickness=0`。

---

## 6. TextureAtlas（`src/core/texture_atlas.js`）

```js
const atlas = new TextureAtlas({ maxSize: 4096, padding: 2, name: 'albedo' });
atlas.add('wood', { width, height, data: Uint8Array /* RGBA8, w*h*4 */ }); // 回傳 this；重複 key / 長度不符 throw
atlas.build();                         // Shelf packing（高度降序、左到右、換列）；溢出 throw 'PrismRT: TextureAtlas overflow ...'
atlas.getRect('wood');                 // { x, y, w, h }（像素；build 前 throw）
atlas.uvRect('wood');                  // [u0, v0, u1, v1] 正規化，v 向下
atlas.pixels;                          // { width, height, data: Uint8ClampedArray, mipLevels: Uint8ClampedArray[] }（build 前 null）
atlas.mipLevelCount;                   // build 後的 mip 層數（至少 1，上限 8）
atlas.has('wood'); atlas.tileCount; atlas.isBuilt;
```

`maxSize` 必須為 2 的冪且 ≥ 16；每張 tile 四周 padding ≥ 2 texel；未 build 取 rect throw。**M12**：`build()` 後產生完整 mip 鏈（每級 2×2 box downsample，最多 8 級）；每張 tile 在各級依 `uvRect` 內縮 1 texel 再 downsample，避免跨 tile 滲色；`mipLevels[i]` 為第 i 級 RGBA8 像素（尺寸逐級減半，最小 1×1）。Shader 以 `atlasSample(..., lod)` / `atlasSampleAuto` 取樣（見 `common.wgsl`）；PT 固定 lod=0，hybrid 以導數自動選級。

---

## 7. BVH / TLAS（`src/core/bvh.js`）

- `new BVH({ maxLeafSize=4, bins=12 })`：`build(positions: Float32Array, indices: Uint32Array)`（SAH 12 bins；葉節點 ≤ maxLeafSize；非法丟 throw）。屬性：`nodes: { u32: Uint32Array, f32: Float32Array, count }`（每節點 8 個 32-bit word，格式同 AGENTS §4.2）、`nodeCount`、`triOrder: Uint32Array`（重排後原始三角形索引）、`bounds: AABB`。`intersect(ray, tMin, tMax) -> { t, tri, u, v } | null`（雙面 Möller–Trumbore；`tri` 為原始三角形索引）。
- `new TLAS({ maxLeafSize=1 })`：`build(boxes: { min:[x,y,z], max:[x,y,z] }[])`；`nodes`、`nodeCount`、`bounds`。葉節點 `leftFirst` 直接對應輸入 instance 索引（`maxLeafSize=1` 時每葉一個）。

---

## 8. Procedural Noise（`src/core/procedural_noise.js`）

`generateNoiseVolume(size=64, seed=1337) -> Uint8Array(size³×4)`：索引 `(z*size + y)*size + x`；R=低頻 FBM、G=中頻 FBM、B=高頻細節、A=Worley F1；全部週期平鋪。`size` 必須為 2 的冪（≥ 4）。

---

## 9. OrbitControls（`src/core/controls.js`）

```js
const controls = new OrbitControls(camera, canvas, {
  target: new Vec3(0, 0.5, 0),
  minDistance: 0.01, maxDistance: 500,
  enableDamping: true, dampingFactor: 0.08,
  rotateSpeed: 1, panSpeed: 1, zoomSpeed: 1, keySpeed: 1,
  autoNear: true, keyTarget: window, onMacroChange: ({ radius, near, macro }) => {},
});
renderer.onUpdate = (dt) => controls.update(dt);
```

- 操作：左鍵拖曳旋轉、右鍵/中鍵或 Shift+左鍵平移、滾輪縮放（向上拉近）、雙指 pinch 縮放與平移；鍵盤 `W/A/S/D` 或方向鍵水平移動、`R` 重置視角；`handleKey(code, pressed)` 可程式化輸入。
- `update(dt)`：阻尼收斂，回傳是否有變動；`reset(immediate=false)`；`dispose()` 完整移除 canvas 與 keyTarget 監聽器；`enabled`。
- 自適應近裁剪：`camera.near = clamp(radius * 0.05, 0.0005, baseNear)`（`baseNear` 為建構時 `camera.near`）；`radius < 0.05` 時 `onMacroChange({ radius, near, macro: true })`。移動/縮放/平移速度隨半徑縮放（半徑 1 m 為基準）。
- 僅在傳入的 canvas 註冊 pointer/wheel/contextmenu，於 `keyTarget`（預設 `window`，傳 `null` 關閉）註冊 keydown/keyup/blur。

---

## 10. Builders（`src/builders/*`）

全部為純 CPU 生成器，回傳 `Mesh` / `InstancedMesh` / `Group`；非法參數 throw。

### arch_builder.js

- `createPavilion({ width=3.2, depth=2.6, height=2.4, slabThickness=0.14, roofThickness=0.16, columnSize=0.18, beamSize=0.14, columnMargin=0.2, overhang=0.4, bevel=0.012, bevelSegments=3, floorMaterial?, columnMaterial?, beamMaterial?, roofMaterial?, floorSegments=1 } = {}) -> Group`
  木構亭：混凝土地台（頂面 y=0）、4 柱、木樑、外伸屋頂、木地板條；子物件 `pavilion_slab / pavilion_column_0..3 / pavilion_beam_* / pavilion_roof / pavilion_floor_*`；group 上有 sockets（`roof_center`、柱頂）。
- `createStaircase({ steps=5, width=1.0, rise=0.16, run=0.28, thickness=0.08, bevel=0.008, bevelSegments=2, material? } = {}) -> Mesh`
  懸浮踏步合併幾何；第 i 階頂面 `y=(i+1)*rise`、前緣 `z=i*run`。
- `createWindowFrame({ width=1.0, height=1.2, frameWidth=0.05, frameDepth=0.08, bevel=0.004, bevelSegments=2, mullions=0, frameMaterial?, glassMaterial?, withGlass=true } = {}) -> Group`
  `window_frame`：`window_frame_bars`（鋁框 + 豎向 mullions）與 `window_frame_glass`（薄玻璃）。
- `createWallPanel({ width=2.0, height=2.4, thickness=0.2, holes=[], bevel=0.006, bevelSegments=2, material? } = {}) -> Mesh`
  包裝 `createHoledWall`；圓孔兩面 sockets `hole_<i>_front` / `hole_<i>_back`。

### hard_surface_builder.js

- `createScrewGeometry({ headRadius=0.012, headHeight=0.006, segments=20, bevel=0.0015 } = {}) -> Geometry`
  Lathe 螺絲頭（倒角圓頂 + 中心凹槽），底面 y=0、朝 +Y。
- `createScrewArray({ rows=4, cols=6, spacing=0.12, headRadius=0.012, headHeight=0.006, segments=20, bevel=0.0015, jitterRotation=0.25, seed=1, material?, baseThickness=0.02, baseBevel=0.004, baseMaterial?, withBase=true } = {}) -> Group`
  `screw_array`：可選底板 `screw_array_base`（頂面 y=0）+ `InstancedMesh('screw_array_screws')`。
- `createMetalPanel({ width=1.0, height=0.7, thickness=0.03, bevel=0.004, bevelSegments=3, rows=3, cols=4, margin=0.06, withScrews=true, material?, screwMaterial? } = {}) -> Group`
  XY 平面金屬板 + `metal_panel_screws`（螺絲軸沿 +Z）。
- `createGlassware({ type='tumbler'|'bottle'|'vase', height=0.16, radius=0.04, wall=0.004, segments=48, material? } = {}) -> Mesh`
  封閉內外壁 Lathe 吸收玻璃器皿（`thickness = wall*2`；tumbler 淡青、bottle 深綠、vase 琥珀）。

### botany_builder.js

- `createLeafGeometry({ length=0.11, width=0.055, fold=0.22, droop=0.18 } = {}) -> Geometry`
  恰好 8 個三角形：主脈沿 +Y、葉基在原點、法線 +Z；V 形折疊 + 縱向垂墜；UV u 沿寬、v 沿長。
- `createTree({ seed=1337, height=2.8, trunkRadius=0.09, levels=4, branchesPerLevel=3, branchLengthDecay=0.72, branchRadiusDecay=0.62, branchAngle=0.55, leafCount=5000, leafLength=0.11, leafWidth=0.055, leafFold=0.22, leafDroop=0.18, petioleLength=0.03, petioleRadius=0.0018, leafMaterial?, barkMaterial?, petioleMaterial?, petioleTaper=0.6, sunDir=[0.35,0.85,0.4], innerLeafRatio=0.45, yellowLeafRatio=0.04, wind=true, radialSegments=8, crownSpread=0.85 } = {}) -> Group`
  遞迴分枝樹：`tree_bark`（合併 sweep 樹幹/枝條）、`tree_leaves`（`InstancedMesh`，預設 5000 葉，`wind` 旗標）、`tree_petioles`（葉柄連桿，錨定枝條與葉基）；`group.userData = { leafCount, leafMesh, barkMesh, petioleMesh }`。逐葉 seed 經 `setSeeds` 指派：向陽外葉亮綠、內層暗橄欖（`innerLeafRatio`）、約 4% 黃色老葉（`yellowLeafRatio`），分類定義見 `procedural.wgsl` 的 `procLeaf`。
- `createLeafCluster({ count=64, radius=0.25, seed=99, leafMaterial?, leafLength=0.11, leafWidth=0.055, wind=true } = {}) -> Group`
  `leaf_cluster`：球狀葉叢（`leaf_cluster_leaves` + `leaf_cluster_petioles`）。

### env_builder.js

- `createGround({ width=16, depth=16, thickness=0.12, bevel=0.01, bevelSegments=2, material?, y=0 } = {}) -> Mesh`
  地面板，頂面在 `y`。
- `createReflectingPool({ width=3.0, depth=2.2, rimWidth=0.14, rimHeight=0.08, basinDepth=0.1, waterDrop=0.025, bevel=0.01, bevelSegments=3, rimMaterial?, basinMaterial?, waterMaterial? } = {}) -> Group`
  `reflecting_pool`：`pool_rim`、`pool_basin`、`pool_water`（`water: true`、`waterSurface` 材質；水面 y = `rimHeight − waterDrop`）。
- `createStonePath({ path=[[-2,0],[0,0.2],[2,0]], slabWidth=0.62, slabLength=0.46, thickness=0.04, gap=0.07, jitter=0.03, rotJitter=0.1, bevel=0.01, bevelSegments=2, seed=7, heightFn?, material? } = {}) -> Group`
  `stone_path`：沿折線的 `InstancedMesh('stone_path_slabs')`，支援 `heightFn` 貼地。
- `createGrassPatch({ bounds={ minX:-3, maxX:3, minZ:-3, maxZ:3 }, count=2000, seed=11, bladeHeight=0.14, bladeWidth=0.012, heightFn?, material?, minSpacing=0.0, wind=true } = {}) -> InstancedMesh`
  `grass_patch`：3 片葉 × 2 三角（6 三角）草叢，`scatterOnHeightField` 散佈，`wind` 旗標。

### east_asian_builder.js（日式建築）

- `createPagoda({ tiers=5, baseWidth=4.2, tierHeight=2.3, baseTierHeight=2.9, taper=0.86, roofOverhang=0.95, roofThickness=0.14, eaveLift=0.34, eaveCurve=0.22, columnRadius=0.11, railing=true, brackets=true, lanterns=true, spireHeight=4.6, core=true, materials? } = {}) -> Group`
  `pagoda`：石基座、逐層朱紅柱＋灰泥壁＋深木格柵窗＋欄杆、曲線起翹屋頂（`roofTile`）、斗拱、懸掛燈籠、相輪；子物件 `pagoda_base / pagoda_tier_<i> / pagoda_roof_<i> / pagoda_lantern_* / pagoda_spire`；`materials` 可覆寫 `{ vermilion, darkWood, plaster, roof, gold, stone, lantern }`（未給用 preset）；`userData = { tiers, tierHeight, topY, spireTop }`。
- `createTempleHall({ width=10, depth=6.5, height=4.2, roofHeight=2.7, roofOverhang=1.1, eaveLift=0.32, eaveCurve=0.25, columns=6, wallPanels=true, steps=4, ridgeOrnaments=true, materials? } = {}) -> Group`
  `temple_hall`：柱列、白壁與格柵門窗、入母屋風曲線大屋頂、正脊與鬼瓦、石階；`userData = { width, depth, height, roofTop }`。
- `createToriiGate({ width=3.4, height=3.4, pillarRadius=0.17, topBeam=0.34, materials? } = {}) -> Group`（`torii`）
- `createRedBridge({ span=6, width=1.7, rise=1.15, segments=28, railHeight=0.85, railPosts=9, deckThickness=0.08, materials? } = {}) -> Group`（`red_bridge`：拱形橋面、扶手 sweep、立柱與寶珠）
- `createStoneLantern({ height=1.5, baseWidth=0.62, lightColor=0xffc880, lightStrength=0, material? } = {}) -> Group`（`stone_lantern`：lathe 基座/竿/中台/火袋/笠/寶珠；`lightStrength > 0` 時火袋內芯發光）
- `createPaperLantern({ radius=0.14, height=0.36, color=0xff5a3c, strength=6, ribs=12 } = {}) -> Mesh`（`paper_lantern`，發光）

### city_builder.js（都市）

- `createLatticeTower({ height=36, baseWidth=7.5, topWidth=1.8, segments=16, legRadius=0.22, braceRadius=0.055, style='tokyo'|'skytree', deckFloors=[0.36,0.62], deckRadius=2.2, antennaHeight=6, materials? } = {}) -> Group`
  `lattice_tower`：四腳漸縮格構塔（主腿、水平環樑、四面 X 斜撐、核心筒、觀景台圓盤、天線）；`tokyo` 紅白分段、`skytree` 淺色格構＋觀景艙；`userData = { height, segments, deckHeights }`。
- `createBuildingBlock({ width=8, depth=8, height=22, floors=8, style='office'|'apartment'|'shop', facadeMaterial?, windowMaterial?, ledge=0.12, parapet=0.5, rooftop=true, windowMargin=0.18, windowHeight=0.55 } = {}) -> Group`
  `building`：主體、層間線腳、四面窗格（合併幾何）、屋頂女兒牆與設備；`userData = { width, depth, height, floors }`。
- `createStreetLamp({ height=6.2, armLength=1.5, doubleArm=true, poleRadius=0.07, headColor=0xfff2dc, headStrength=40, materials? } = {}) -> Group`
  `street_lamp`：燈桿、彎臂、發光燈頭；`userData = { height, arms: [Vec3...] }`。

### landscape_builder.js（自然地形）

- `createMountain({ radius=60, height=26, radialSegments=96, rings=48, craterRadius=0.07, craterDepth=0.05, ridgeNoise=0.06, seed=1, shoulder=0.32 } = {}) -> Geometry`（`mountain`：富士山型成層火山徑向網格，含山頂火山口、低頻山脊、封閉底面、UV 與平滑法線；材質可搭配自訂 `registerProceduralTexture` 做雪線）。

### botany_builder.js（M11 補充）

- `createTree`：主幹改為單一連續漸細 sweep（修正主幹/分枝接縫）、分枝基部內縮嵌入母枝；`leafCount = 0` 為枯枝模式（不建葉與葉柄，`userData.leafMesh = null`、`petioleMesh = null`）。
- `createSakuraTree({ seed=7, height=2.6, trunkRadius=0.11, levels=5, branchesPerLevel=3, branchLengthDecay=0.74, branchRadiusDecay=0.6, blossomCount=7000, blossomLength=0.055, blossomWidth=0.048, blossomFold=0.3, blossomDroop=0.22, petioleLength=0.02, petioleRadius=0.0014, leafMaterial?, barkMaterial?, wind=true, radialSegments=8, crownSpread=1.05 } = {}) -> Group`（`sakura_tree`：`sakura_tree_bark / sakura_tree_blossoms / sakura_tree_petioles`；預設粉紅 `sakura` 材質；`userData = { leafCount: blossomCount, blossomCount, leafMesh, barkMesh, petioleMesh }`）。

---

## 11. Importers / Exporters（`src/importers/*`、`src/exporters/*`）

### obj_loader.js
- `parseMTL(text) -> { materials: Map<string, Material>, warnings: string[], textures: Map<string, { albedo?, emissive?, normal?, roughness? }> }`
- `parseOBJ(text, { mtlText?, flipV = true } = {}) -> { root: Group, materials: Material[], warnings: string[], textureRequests: { material, kind, path }[] }`
- `loadOBJ(url, opts = {}) -> Promise<Group>`：`opts.mtlText` / `opts.mtlUrl` / `opts.flipV` / `opts.decodeImage` / `opts.loadTexture(path, kind) -> Promise<{ width, height, data }>`；`group.userData.warnings`、`group.userData.materials`、`group.userData.prismAtlases = { albedo, normal, orm } | null`。
- 支援 `v / vt / vn / f`（含負索引與多邊形 fan 三角化）、`o / g / usemtl / mtllib`、行接續 `\`；MTL 支援 `Kd / Ks / Ns / d / Pr / Pm / Ke / Ni / illum` 與貼圖 `map_Kd`（albedo）、`map_Ke`（emissive）、`map_Bump`/`bump`（normal）、`map_Ns`/`map_Pr`（roughness，解析 `-s/-o/-bm` 選項）；其餘貼圖與未知指令進 `warnings`。`Ke` 拆分為正規化 `emissive = Ke / max(Ke)` 與 `emissiveStrength = max(Ke)`（`Ke = 0` → 黑色 emissive、strength 1）。作者 `vn` 一律保留，缺 `vn` 的頂點逐頂點以 `computeNormals` 補齊；`s off`／`s 0` 時缺 `vn` 的面使用平面法線。
- `parseOBJ` 同步、不解碼貼圖；`loadOBJ` 以 `opts.loadTexture` 或瀏覽器預設解碼器（`fetch` + `createImageBitmap`/`OffscreenCanvas`，以 `typeof` 防護）取得像素，打包進 `TextureAtlas`（albedo 含 baseColor+emissive、normal、orm = R 255 / G roughness / B 0），設定 `material.maps.albedo / emissive / normal / orm = { rect, tile: true }`（roughness 貼圖寫入 `maps.orm`）。Node 無解碼器時記 warning 並跳過。

### glb_loader.js
- `parseGLB(arrayBuffer, { decodeImage?, decodeKtx2?, atlasMaxSize = 4096 } = {}) -> Promise<{ root, atlases: { albedo, normal, orm } | null, materials, warnings, animations, skins, lights }>`
- `loadGLB(url, opts = {}) -> Promise<Group>`：`root.userData.prismAtlases`、`.warnings`、`.materials`、`.animations`、`.skins`、`.lights`。
- `decodeImage(bytes, mimeType) -> Promise<{ width, height, data: Uint8Array RGBA }>`；預設解碼器只在函式內使用 `createImageBitmap` + `OffscreenCanvas`（皆以 `typeof` 防護）；Node 無解碼器時記 warning 並跳過貼圖。
- 支援 TRIANGLES 靜態網格、TRS/matrix 節點階層、多 primitive、`pbrMetallicRoughness`（baseColor / metallicRoughness / normal / occlusion / emissive）；`alphaMode: BLEND` 對應 `opacity = baseColorFactor[3]`；三張圖集 albedo（baseColor+emissive）、normal、orm（R=AO、G=roughness、B=metallic）；`maps.*.rect` 來自 `atlas.uvRect`，`tile` 依 sampler wrap（REPEAT=10497）。`MASK` 降級、Draco/meshopt/非 TRIANGLES → warning 跳過。
- **KTX2**：內建解析未壓縮 `VK_FORMAT_R8G8B8A8_UNORM (37)` / `_SRGB (43)`（supercompression 0）的 level 0；其他格式或 Basis/UASTC 需 `decodeKtx2(bytes, { width, height, vkFormat }) -> Promise<{ width, height, data }>` hook，否則 warning 跳過。
- **動畫**：`animations[]`（AnimationClip；translation/rotation/scale/weights，LINEAR/STEP/CUBICSPLINE，track.target 為節點物件）。
- **蒙皮**：`skins[]`（Bone joints + `SkinnedMesh`，忽略 skinned mesh 節點自身變換，`bindMatrixInverse = invert(root.matrixWorld)`）；JOINTS_0 支援 ubyte/ushort、WEIGHTS_0 支援 float 與 normalized ubyte/ushort。
- **Morph**：`primitive.targets` → `mesh.morphTargets`、`mesh.morphWeights`（`node.weights ?? mesh.weights ?? 0`）。
- **KHR 擴充**：`KHR_materials_emissive_strength`、`KHR_materials_transmission`、`KHR_materials_volume`（thickness/attenuation）、`KHR_materials_ior`、`KHR_materials_clearcoat`、`KHR_materials_sheen`（非零 sheenColorFactor → `sheen = 1`）、`KHR_materials_unlit`（近似：baseColor → emissive、baseColor 黑、roughness 1）、`KHR_lights_punctual`（directional/point/spot → `Light`，方向取節點世界 −Z）；未知 `extensionsUsed` 記 warning。
- **M13 補充**：`sparse` accessor（先讀 base accessor，再以 `sparse.indices/values` 覆寫；支援 indices/values 各自的 byteOffset 與 componentType）；共享 node（同一 node 被多次引用時以 `Map<nodeIndex, Object3D>` 快取，後續引用遞迴 clone 並保留 cycle 偵測）；`KHR_texture_transform`（解析為 `u' = cos·sx·u − sin·sy·v + ox`、`v' = sin·sx·u + cos·sy·v + oy`，寫入 `material.maps[key].uvMatrix / uvRotation / uvTexCoord / hasTextureTransform` 與 `material.uvMatrix / uvRotation`，scale/offset 另寫入全域 `material.uvScale / uvOffset`）。
  - 限制：renderer/shader 現階段僅消費全域 `uvScale/uvOffset`（scale+offset 生效）；`rotation` 數據已保留於材質但未參與 GPU 取樣。`Material.clone()` 已同步複製上述 transform 欄位。
- 另匯出 `readKtx2(bytes) -> { width, height, vkFormat, supercompression, levelCount, levelByteOffset, levelByteLength, data, error }`（原生支援格式 data 為 RGBA8，其餘 null + error 原因）；`skins` 陣列元素為 `SkinnedMesh`。

### glb_exporter.js（`src/exporters/glb_exporter.js`）
- `exportGLB(root, { animations = [], includeMaterials = true } = {}) -> ArrayBuffer`
- 匯出 GLB 2.0：節點 TRS 階層、`Mesh`（當前 geometry；含 `morphTargets` → `primitive.targets` 與 `mesh.weights`）、`InstancedMesh`（容器 node + 每實例獨立 node + matrix）、`SkinnedMesh`（當前變形後靜態網格）、`Light`（`KHR_lights_punctual`）；材質 `pbrMetallicRoughness`/emissive/alphaMode/doubleSided + `KHR_materials_emissive_strength/transmission/volume/ior/clearcoat/sheen`（非預設值才寫）；`animations` 依 track.target 對應 node 索引匯出。不匯出貼圖與 skin（文件記載限制）。`parseGLB(exportGLB(scene))` 可 round-trip 幾何、材質參數、TRS 階層、morph 與動畫。

---

## 11.5 動畫與蒙皮（`src/core/animation.js`、`src/core/skinning.js`）

### animation.js
- `new AnimationClip({ name = 'clip', duration = 0, tracks = [] })`：`duration ≤ 0` 時自動取最大 key time。tracks：
  - `{ type: 'translation' | 'rotation' | 'scale', target: Object3D | string, times, values, interpolation: 'LINEAR' | 'STEP' | 'CUBICSPLINE' }`；rotation 為 `[x, y, z, w]` 四元數；CUBICSPLINE 每 key 為 `[inTangent, value, outTangent]`。
  - `{ type: 'weights', target: Mesh | string, times, values, interpolation }` → 寫入 `target.morphWeights`。
- `new AnimationMixer(root)`：`clipAction(clip) -> action`（同 clip 快取；字串 target 於此解析，找不到 throw）、`update(dt) -> boolean`、`stopAllAction()`。action：`{ clip, time, timeScale, paused, loop = true, enabled, weight, play(), stop() }`。
- 每幀：`const changed = mixer.update(dt);` →（有蒙皮）`root.updateMatrixWorld(); skinnedMesh.updateSkin();` → `if (changed) renderer.markDirty();`。mixer 不會自動重傳 GPU。

### skinning.js
- `new Bone(name?)`（extends `Object3D`，`isBone = true`）。
- `new SkinnedMesh(geometry, material, { name, bones, inverseBindMatrices, skinIndices, skinWeights, bindMatrixInverse, morphTargets, morphWeights })`：CPU LBS（每頂點 4 關節權重）；`updateSkin()` 依 `bone.matrixWorld` 更新 `geometry.positions/normals` 並重算 bounds（呼叫前先 `root.updateMatrixWorld()`）；可同時套用 morph targets。
- `applyMorphTargets(mesh)`：對一般 `Mesh`（`morphTargets: { positions?, normals? }[]`、`morphWeights`）套用 morph 並寫回 geometry（首次呼叫時保存 `restPositions/restNormals`）。
- 匯出：`AnimationClip, AnimationMixer, Bone, SkinnedMesh, applyMorphTargets, exportGLB`（皆由 `src/index.js` 具名匯出）。

---

## 11.6 射線拾取與視錐體（`src/core/raycaster.js`、`src/core/frustum.js`）

### Frustum
- `new Frustum()`：`planes: Float32Array(24)`（6 個正規化平面 `(a,b,c,d)`）、`setFromProjectionMatrix(viewProj: Mat4) -> this`（Gribb–Hartmann，WebGPU clip z ∈ [0,1]）、`intersectsAABB(aabb: AABB) -> boolean`（保守 p-vertex 測試）、`intersectsSphere(center: Vec3, radius: number) -> boolean`。

### Raycaster
- `new Raycaster()`：`ray: Ray`、`near = 0`、`far = Infinity`。
- `set(origin, direction) -> this`：`Vec3 | [x,y,z]`，方向正規化、零向量 throw。
- `setFromCamera(ndc: { x, y }, camera: Camera) -> this`：NDC `[-1,1]`，以投影×視圖反矩陣 unproject 近/遠平面點求世界射線。
- `intersectObject(object, recursive = true) -> Hit[]`、`intersectObjects(objects, recursive = true) -> Hit[]`：回傳依 `distance` 升冪排序；支援 `Mesh`、`SkinnedMesh`（當前變形幾何）、`InstancedMesh`（逐實例 `instanceId`）、`Group/Scene` 遞迴（跳過 `visible === false`）；BVH 以 `WeakMap<Geometry>` 快取，`geometry.version` 或 positions/indices 改變即重建。
- `Hit = { distance, point: Vec3, normal: Vec3, object, faceIndex, uv: [u, v] | null, instanceId: number | null }`（世界空間；`normal` 面向射線、單位化；`faceIndex` 為 geometry 三角形索引）。
- 範例：
```js
const rc = new Raycaster();
canvas.addEventListener('pointerdown', (e) => {
  const r = canvas.getBoundingClientRect();
  rc.setFromCamera({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1 }, camera);
  const hits = rc.intersectObject(scene, true);
  if (hits.length) console.log(hits[0].object.name, hits[0].distance);
});
```

## 11.7 碰撞系統（`src/core/collision.js`，M13）

形狀輸入接受 `AabbShape { type?:'aabb', min, max }`、`SphereShape { type?:'sphere', center, radius }`、`CapsuleShape { type?:'capsule', a, b, radius }`；省略 `type` 時依欄位推斷。座標接受 `Vec3 | [x,y,z] | {x,y,z}`。

- 重疊測試：`aabbOverlap(a, b)`、`sphereOverlap(a, b)`、`capsuleOverlap(a, b)`、`sphereAabbOverlap(sphere, box)`、`capsuleSphereOverlap(capsule, sphere)`、`capsuleAabbOverlap(capsule, box, samples = 5)` -> boolean。`overlap(a, b, { samples? })` 依形狀自動派遣。
  - 註：膠囊-AABB 與膠囊間解析採沿線段取樣近似（`samples` 越大越精確），非解析解。
- `new CollisionWorld(objects = [], options = {})` / `createCollisionWorld(objects, options)`：由 `Object3D | Object3D[]` 建立 AABB proxy（`InstancedMesh` 逐實例；`Mesh/SkinnedMesh` 取世界 AABB）。`update() -> this`（`geometry.version` 變動自動重算）、`query(box, out = []) -> CollisionProxy[]`、`readonly count`。`CollisionProxy = { object, instanceId: number|null, box: AABB }`。
- `sweepSphere(origin, direction, radius, objects, { maxDistance = Infinity, recursive = true, near = 0 }) -> SweepHit | null`：以 `Raycaster`/BVH 精確求交，接觸距離 = `hit.distance - radius`。`SweepHit = { distance, point, normal, object, faceIndex, instanceId, uv }`。
- `resolveSphere(position, radius, worldOrObjects, { iterations = 4, skin = 0 }) -> { position: Vec3, contacts: number }`：球體推出 AABB。
- `resolveCapsule(capsule, worldOrObjects, { samples = 3, iterations = 4, skin = 0 }) -> { a, b, radius, contacts }`：沿線段取樣推球後平均位移套用至兩端點（近似）。

碰撞系統為純 CPU、不碰渲染器；可與 M10 `Raycaster`/`Frustum` 合用（例如以 `Frustum` 先剔除再由 `CollisionWorld.query` 取候選）。

## 11.8 LOD 系統（`src/core/lod.js`，M14）

依相機距離選級 + M10 視錐剔除；純 CPU、不碰渲染器。

- `new LODLevel({ geometry, distance = 0, name = '' })`：`distance` 為切換至此級的最小相機距離；`readonly version / triangleCount`；`getBounds(): AABB`（随 `geometry.version` 失效重算）。
- `new LODGroup({ name?, position?, object?, levels? })`：`addLevel(level | options)`（依 distance 升序排序）、`clearLevels()`、`setPosition(p)`、`getWorldPosition(target?)`、`distanceTo(cameraPosition)`、`getBounds(target?)`、`getWorldBounds(target?)`。
- `select(cameraPosition) -> LODLevel`：取最後一個 `distance <= d` 的層級；全大於 `d` 時取第一層（最精細）。
- `update(cameraPosition, frustum? = null) -> { level, index, distance, culled, visible }`：傳入 `Frustum` 時以世界 AABB 做視錐剔除。
- `applyTo(mesh, cameraPosition, frustum?)`：duck-typing 便捷入口，設定 `mesh.geometry` 與 `mesh.visible` 後回傳同上結果。
- 登錄表：`registerLOD(name, factory)`、`getLOD(name)`、`createLOD(name, options)`、`listLODs() -> string[]`（factory 須回傳 `LODGroup`）。

> 整合提示：LOD 目前為獨立 CPU 模組，renderer 不會自動消費。每幀對每個 `LODGroup` 呼叫 `update(camera.position, frustum)`，用回傳的 `level.geometry` 渲染、`visible === false` 時跳過；`frustum` 可複用 `new Frustum().setFromProjectionMatrix(viewProjection)`。

---

## 12. Renderer（`src/renderer/*`）

### 建構選項

```js
const renderer = new PrismRT({
  canvas, scene, camera,
  mode: 'pathtrace' | 'hybrid',          // 預設 'pathtrace'
  exposure: 1.0, tonemap: 'agx' | 'neutral',
  maxBounces: 5,                          // 1..16
  clampIndirect: 8.0, clampRadiance: 24.0, rrStartBounce: 3, rrFactor: 0.9,
  denoise: { enabled: true, iterations: 4, sigmaNormal: 96, sigmaDepth: 0.03, sigmaAlbedo: 0.12, blendSamples: 0 } | false,
  sky: { rayleigh: 1.0, mie: 0.05, mieG: 0.8, intensity: 0.6, groundColor: 0x8a877e, horizonBlend: 0.16, sunAngularRadius: 0.53,
         clouds: false | { enabled: true, coverage: 0.45, density: 0.8, scale: 1.6, speed: 0.004 },
         stars: false | { enabled: true, intensity: 0.8, density: 0.6, twinkle: 0.35 } } | false,
  flare: false | { enabled: true, threshold: 1.0, strength: 0.35, arms: 6, length: 0.35, sharpness: 2.5, halo: 0.25, rotation: 0, tint: [1, 1, 1] }, // 螢幕空間星芒眩光（見 §5.9）
  ibl: false | true | { enabled: true, quality: 'low' | 'medium' | 'high', intensity: 1.0 }, // M12 真 IBL（僅 hybrid；預設 false）
  fog: false | { enabled: true, density: 0.02, heightMin: 0, heightMax: 4, anisotropy: 0.4, albedo: [1, 1, 1] }, // PT 介質霧（水平 slab）；hybrid 不套用
  wind: { enabled: false, strength: 0.03, speed: 1.6, turbulence: 2.0 },
  water: { enabled: true, scale: 6.0, strength: 0.35 },
  resolutionScale: 1.0,                   // (0,1] 內部解析度比例（blit 手動雙線性放大）
  maxPixelRatio: 2, autoResize: true,
  shadowMapSize: 2048,                    // 64..8192（方向光）
  spotShadowMapSize: 1024,                // 64..8192（每層 spot 陰影貼圖；最多 4 盞）
  ssao: { enabled: true, radius: 0.5, intensity: 0.85, bias: 0.025, power: 1.5 } | false, // hybrid 螢幕空間 AO
  bloom: { enabled: true, threshold: 1.1, strength: 0.07 } | false, // PT 與 hybrid 共用的 HDR bloom（threshold ≥ 0、strength ≥ 0）
  frustumCulling: true,                   // hybrid 主 pass + SSAO 深度預處理的視錐體剔除（逐 draw 世界 AABB）
  msaa: 4,                                // hybrid：1 | 2 | 4
  emissiveSampling: true,                 // 發光三角形 NEE/MIS 清單
  atlasMaxSize: 4096, onStats?, onLost?,
});
```

- `fog`：`false`（預設）停用；物件（或 `true` 使用預設值）啟用 PT 介質霧。`density` 為 extinction σ_t（≥ 0，1/m）；霧僅存在於世界 y ∈ [heightMin, heightMax]（`heightMin < heightMax`）；`anisotropy` 為 HG g ∈ (−1, 1)；`albedo` 為 3 分量 [0,1] 散射 albedo（`[0,0,0]` = 純吸收）。非法值 throw `PrismRT: fog...`。啟用時 `FrameParams.flags` bit4 與 `misc`/`fogAlbedo` 打包，PT 於自由飛行散射事件做 HG 相位 NEE，`traceShadow` 乘上解析穿透率；太陽盤面／天空逃逸語意見 AGENTS §7、§8.5。
- `bloom`：`false` 或 `{ enabled, threshold, strength }`；`threshold`/`strength` 必須為有限且 ≥ 0 的數，否則 throw。BlitPass 先以 `bloom.wgsl` 擷取亮部並三輪可分離 Gaussian（spread 1/2/3），再於 `blit.wgsl` 以 `src + bloom · strength` 合成後套曝光與色調映射。
- `sky.clouds`：`false` 或 `{ enabled, coverage ∈ [0,1], density ≥ 0, scale > 0, speed }`（`skyRadiance` 內程序化 FBM 雲層；白日白灰、日落暖橙粉、夜間暗藍灰；不投影）；`sky.stars`：`false` 或 `{ enabled, intensity ≥ 0, density ≥ 0, twinkle ≥ 0 }`（僅太陽低於地平線時可見的細胞雜湊星空，隨 `camera.lens.z` 閃爍）。非法值 throw `PrismRT: sky.clouds... / sky.stars...`；打包進 `FrameParams.skyClouds @192`、`skyStars @208`。PT 與 hybrid 共用。
- `flare`：`false` 或 `{ enabled, threshold ≥ 0, strength ≥ 0, arms ∈ 2..12 整數, length ∈ (0, 0.6], sharpness ≥ 0, halo ∈ [0,1], rotation, tint:[r,g,b] }`；BlitPass 於 bloom 後以 `flare.wgsl` 產生半解析度星芒（放射狀光條＋環形光暈），於 blit 以 `+ flare · strength` 合成（`BlitParams.reserved0`）。非法值 throw `PrismRT: flare...`。
- `ibl`（M12）：`false`（預設）停用；`true` 使用預設值（`enabled: true, quality: 'medium', intensity: 1`）；或物件 `{ enabled, quality: 'low'|'medium'|'high', intensity ≥ 0 }`。僅 hybrid 生效（PT 忽略）；以 `ibl_prefilter.wgsl` 從解析天空預濾波 GGX specular（多 mip）與 irradiance，寫入 `FrameParams.envParams @224` 並設 `flags` bit6。天空/燈光未變化時不重算（`camera.time` 刻意排除於簽章外，IBL 保持靜態）。非法值 throw `PrismRT: ibl...`。關閉時 hybrid 走 M11 解析天空取樣舊路徑。
- `Light` 另支援 `castShadow`（預設 `true`）：決定 hybrid 方向光（`sunLight` = 首個 directional 光，排為 `lights[0]`）與 spot 光是否繪製陰影貼圖；spot 最多 4 盞（依順序配發 layer 0..3）。

### 方法與屬性

- `await init()`：取得 adapter/device、設定 canvas、產生噪聲體積、建立預設 1×1 atlas（或以 `setAtlases` 提供）、上傳場景、初始化 PT/Hybrid/Blit 管線。WGSL 編譯錯誤會以 `line:pos` 格式化 throw。
- `start()` / `stop()`：`requestAnimationFrame` 迴圈（`dt` 上限 0.1 s）；每幀依序 `onUpdate(dt, time)`（若設定）→ `renderFrame(dt)`。`animateTime = true` 時 `time` 自動遞增；否則可自行設定 `renderer.time`。
- `renderFrame(dt=1/60)`：上傳待更新場景 → 自動 resize → 偵測燈光/相機變更（相機/曝光/燈光變更自動重置 PT 累積；燈光或場景變更重畫陰影）→ 編碼 pass → submit；非同步檢查 validation error 寫入 `lastValidationError`。
- `setMode(mode)`、`setScene(scene)`、`setCamera(camera)`、`setAtlases({ albedo, normal, orm })`（可為 `TextureAtlas` 或 `null`）、`markDirty()`（重建場景緩衝/BVH/Atlas 綁定）、`resetAccumulation()`、`resize(w, h)`、`dispose()`。
- `addPassHook(stage, fn)` / `removePassHook(stage, fn)`：`stage ∈ beforePathtrace, afterPathtrace, beforeDenoise, afterDenoise, beforeBlit, afterBlit, beforeShadow, beforeHybrid, afterHybrid`；`fn({ device, encoder, renderer, frame })` 可編碼自有 GPU 命令（於每幀建立的 encoder 中）。非法 stage throw。
- 狀態：`initialized`、`lost`、`lastError`、`lastValidationError`、`time`、`animateTime`、`onUpdate`、`onStats`、`autoResize`、`stats`：
  `{ mode, frame, samples, width, height, canvasWidth, canvasHeight, triangles, instances, drawCalls, culled, materials, lights, emissiveTris, blasNodes, tlasNodes, spotShadowCount, frameTimeMs, fps }`（`culled` 僅 hybrid 視錐剔除生效時 > 0；`drawCalls` 為實際繪製的 draw 數）。
- `device.lost`：停止迴圈、`renderer.lost = true`、呼叫 `onLost(info)`（未提供時 `console.error`）；之後 `renderFrame` 直接 throw。
- 燈光數量變更需呼叫 `markDirty()`（直接增刪燈光後未重建會 throw 提示）。
- PT 每幀 `frame.denoiseMix = blendSamples > 0 ? clamp(sampleIdx / blendSamples, 0, 1) : 0`：`blendSamples = 0`（預設）永遠套用降噪；設為正整數時，樣本數達 `blendSamples` 後平滑淡回未降噪的原始累積（供收斂後檢視無偏結果）。
- 自動尺寸：`autoResize` 時依 `canvas.clientWidth/Height` × `min(devicePixelRatio, maxPixelRatio)`；若 `canvas.width/height` 屬性等於 CSS 尺寸（未以 CSS 縮放，屬性驅動），維持 1:1 不放大。若要高解析度請以 CSS 設定顯示尺寸（例如 `canvas { width: 100%; }`）並調高 `maxPixelRatio`。

### 管線摘要
- `PathTracerPass`：`pathtrace` compute（8×8×1）+ ping-pong `accumA/B`（依 `sampleIndex` 奇偶交替讀寫）+ `denoiseA/B` + `gbufNormalDepth/gbufAlbedo`；À-Trous 迭代 `iterations` 次（步長 `1<<k`，含法線／深度／albedo／區塊亮度變異數邊緣停止權重）。支援介質霧（自由飛行散射事件 + HG 相位 NEE，見 AGENTS §7）、功率加權多解析燈 NEE（貢獻乘 `totalPower / p_i`）、`sunDiscRadiance` 太陽盤面。
- `HybridPass`：方向光 + 最多 4 層 spot 透視陰影貼圖（`depth32float`，獨立 shadow bind group 避免同一 pass 讀寫）→ 可選 SSAO（`vsDepth` 深度預處理 → `hybrid_ao.wgsl` compute → 主 pass 後 `hybrid_composite.wgsl`）→ 主 pass（`rgba16float`，可選 MSAA resolve；天空全螢幕背景含太陽盤面 → 不透明 → 透明依距離由遠到近，玻璃／opacity 以預乘 alpha 混合）。
- `BlitPass`：共用 `blit.wgsl`（AgX / Khronos Neutral、曝光、手動 sRGB 編碼、手動雙線性縮放）＋可選 `bloom.wgsl`（extract + 三輪 spread 1/2/3 可分離 9-tap Gaussian，HDR 合成於 blit 前）；PT 來源 `rgba32float`（unfilterable 佈局）、Hybrid 來源 `rgba16float`（float 佈局）。

---

## 13. Shader 組裝與自訂程序化契約

- 拼接順序：`common.wgsl → procedural.wgsl（注入自訂片段）→ bsdf.wgsl →（PT 才加）bvh.wgsl → pathtrace.wgsl / hybrid.wgsl`；`denoise_atrous.wgsl`、`blit.wgsl`、`bloom.wgsl`、`hybrid_ao.wgsl`、`hybrid_composite.wgsl` 僅拼接 `common.wgsl + entry`。
- 自訂程序化片段（`registerProceduralTexture`）可引用：`noiseTex`、`noiseSampler`、`params`、`common.wgsl` 與 `procedural.wgsl` 內既有函式／型別；可定義輔助函式，但必須包含 `fn prismProc_<name>(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample`。
- 座標：`p` 為世界空間位置、`n` 為世界空間著色法線、`curv` 為曲率、`seed` 為實例 seed（`instMeta.w`）。回傳 `ProcSample(albedoMul, height, roughnessAdd, ao)`；`height` 會用於微凹凸法線差分。
- 打包版：`dist/prismrt.js` 以 `JSON.stringify()` 逐項跳脫內聯全部 `.wgsl` 成 `INLINED_SHADERS` 對照表，並注入 `globalThis.__PRISM_INLINE_SHADERS__`；`shader_loader.js` 優先讀取內聯字串，僅在開發模式（未打包、無內聯表；`// <prism-dev-fetch>` 標記區塊）才以 `fetch(new URL('../shaders/<name>', import.meta.url))` 讀取。

---

## 14. 單一 HTML 獨立模式（Standalone）

將 PrismRT 與全部 WGSL、場景程式壓成**零外部請求**的單一 HTML（可雙擊 `file://` 開啟或單檔分享）：

```powershell
# 一次產生 dist/prismrt.js、空白範本與全部 examples 單檔 HTML
node scripts/bundle.mjs

# 僅產生 dist/prismrt.js（單檔 ESM；node scripts/build.mjs 為相容委派入口）
node scripts/bundle.mjs --lib-only

# 將任一引入 src/index.js 或 dist/prismrt.js 的頁面壓成單檔 HTML
node scripts/bundle.mjs --html examples/minimal.html --out dist/minimal.standalone.html
```

- 產物：`dist/prismrt-standalone-template.html`（空白範本，複製後只改 `// === 在這裡撰寫你的 3D 場景 ===` 區塊）、`dist/minimal.standalone.html`、`dist/showcase_macro.standalone.html`、`dist/interior_skylight.standalone.html`。
- 打包器（`scripts/bundle.mjs`，純 Node 內建模組）：自 `src/index.js` 追蹤靜態 `import`／re-export，以拓撲排序（循環匯入 throw）配置模組；factory 註冊表隔離作用域；`INLINED_SHADERS` 以 `JSON.stringify()` 內聯 WGSL（不使用範本字串硬塞）。
- 單檔 HTML 結構：引擎 IIFE 掛 `globalThis.__PrismRT_Bundle`（全部公開匯出）→ classic `<script>` 的 async IIFE 執行場景（`const { ... } = globalThis.__PrismRT_Bundle;`），避開 `import.meta.url`、頂層 `await`、模組 CORS 在 `file://` 的限制。
- 安全與防錯：內聯前把 `</script`（不分大小寫）跳脫為 `<\/script`；生成物不含外部 `<script src>`、`<link href>`、`fetch(`、ES `import`／`export`、`import.meta`、`type="module"`；`loadOBJ`／`loadGLB` 在單檔模式只允許 `data:` URI（外部 URL 大聲拒絕）；WebGPU 不可用或初始化失敗時，外殼以繁體中文提示改用支援 WebGPU 的最新版 Chrome / Edge / Firefox / Safari，或改以 `http://localhost` 開啟（`src/` 本身維持零 UI）。輸出會自我掃描並以 `vm.Script` 檢查每段 `<script>` 語法，違規即 throw。
- 通用打包限制：module script 僅支援從 `src/index.js` 或 `dist/prismrt.js` 具名匯入（含 `as` 別名）；本地 `<link rel="stylesheet">` 自動內聯為 `<style>`；外部 URL 樣式表、外部 `<script src>`、`fetch(`、非 PrismRT 匯入、不存在的匯出、`import.meta` 皆大聲 throw。

---

## 15. 建置與測試

- `node tests/verify_core.mjs`：CPU 契約測試（含 `src/` 零 UI 掃描、單檔 HTML 掃描與 `vm.Script` 語法驗證、`--html` 通用打包與大聲失敗）。
- `node tests/verify_m13.mjs`：M13 glTF/碰撞契約測試；`node tests/verify_m14.mjs`：M14 LOD/工具鏈契約測試。
- `node scripts/benchmark.mjs`（或 `npm run benchmark`）：CPU 側效能基準（BVH 建立、幾何生成、Atlas 打包、匯入解析），Node 可跑、零 npm 依賴。
- `npm run visual:baseline` / `npm run visual:compare`（M14，`scripts/visual_regression.mjs`）：需 Playwright + Chrome；環境未安裝時列印安裝提示而不自動安裝。compare 支援 `--tolerance`、`--update`。
- `.github/workflows/ci.yml`：Node 22 跑 `verify_core` / `verify_m13` / `verify_m14`、打包驗證與 benchmark，不依賴外部服務。
- `node scripts/bundle.mjs`：產出 `dist/prismrt.js`、`dist/prismrt-standalone-template.html` 與 `dist/*.standalone.html`（見 §14）。
- `node scripts/build.mjs`：相容入口（委派 `scripts/bundle.mjs --lib-only`），輸出 `dist/prismrt.js`（單檔 ESM；factory 註冊表隔離模組作用域，入口具名匯出攤平為 `export const`），並自動 `import` 驗證。
- `node tests/verify_gpu.html`（瀏覽器）：GPU 數值回讀測試。
- `scripts/serve.mjs`：127.0.0.1:8765 靜態伺服器（`.js/.mjs/.wgsl/.glb/.obj/.mtl/.html/.css/.json/.png/.jpg/.webp`）。

## 16. TypeScript 型別

- `types/prismrt.d.ts` 宣告 `src/index.js` 全部具名匯出（含 `PrismRT` 靜態註冊函式與 options 介面）。
- `package.json`：`"types": "types/prismrt.d.ts"`、`"exports": { ".": { "types": "./types/prismrt.d.ts", "default": "./src/index.js" } }`。
- 無需編譯：可直接在 TypeScript 專案 `import { PrismRT, Vec3, loadGLB } from 'prismrt'`（或相對路徑至 `src/index.js`）；`verify_core` 會檢查每個匯出名稱均出現於 d.ts。手動維護，新增公開匯出時須同步更新。
---

# English Version (Translation of API.md)

> Full English translation of the Chinese API reference above. The Chinese original remains authoritative; code, identifiers, signatures, defaults and option names are kept unchanged.

The only public entry point is `src/index.js` (bundled as `dist/prismrt.js`); everything is a named export (no default export). Contract details (GPU byte layout, bindings, rules) follow [AGENTS.md](AGENTS.md).

```js
import {
  PrismRT, Scene, Camera, Light, Mesh, InstancedMesh, Group, Object3D, attachToSocket,
  Material, TextureAtlas, Geometry, BVH, TLAS, OrbitControls,
  Vec2, Vec3, Vec4, Quat, Mat4, AABB, Ray, PRNG,
  createBeveledBox, createLathe, createSweep, createTube, createBeveledExtrude, createHoledWall,
  createCylinder, createSphere, createTerrain, createPlane,
  mergeGeometries, transformGeometry, scatterOnHeightField, filterByMinSpacing, snapToHeight, evaluateHeightFieldNormal,
  registerMaterialPreset, registerProceduralTexture, registerGeometryGenerator, createGeometry,
  generateNoiseVolume,
  // builders / importers
  createPavilion, createStaircase, createWindowFrame, createWallPanel,
  createScrewGeometry, createScrewArray, createMetalPanel, createGlassware,
  createLeafGeometry, createTree, createLeafCluster,
  createGround, createReflectingPool, createStonePath, createGrassPatch,
  parseOBJ, loadOBJ, parseMTL, parseGLB, loadGLB,
} from './src/index.js';
```

`PrismRT` static properties: `PrismRT.registerMaterialPreset`, `PrismRT.registerProceduralTexture`, `PrismRT.registerGeometryGenerator`.

Error handling: all parameter errors `throw new Error('PrismRT: ...')`; nothing is silently ignored.

---

## 1. Math (`src/core/math.js`)

Constants: `EPSILON, PI, TWO_PI, DEG2RAD, RAD2DEG`.
Functions: `clamp(x,min,max)`, `lerp(a,b,t)`, `smoothstep(e0,e1,x)`, `degToRad(d)`, `radToDeg(r)`, `srgbToLinear(c)`, `linearToSrgb(c)`, `colorFromHex(hex) -> [r,g,b]` (hex is treated as sRGB and returns linear values).
Geometry utilities: `computeNormals(positions, indices) -> Float32Array(3V)`, `computeTangents(positions, normals, uvs, indices) -> Float32Array(4V)` (xyz tangent + w handedness ±1), `computeCurvature(positions, normals, indices) -> Float32Array(V)` (+convex −concave, [-1,1]).

- `Vec2(x=0,y=0)`: set/copy/clone/add/sub/scale/dot/length/normalize/distanceTo/toArray.
- `Vec3(x=0,y=0,z=0)`: set/copy/clone/add/addVectors/addScaledVector/sub/subVectors/mul/scale/negate/dot/cross/crossVectors/lengthSq/length/normalize/setLength/lerp/distanceTo/distanceToSquared/transformQuat/applyMat4/angleTo/equals/fromArray/toArray.
- `Vec4(x,y,z,w)`: set/copy/clone/dot/toArray.
- `Quat(x,y,z,w=1)`: set/copy/clone/identity/setFromAxisAngle(axis, angleRad)/setFromEuler(x,y,z,order='XYZ')/setFromRotationMatrix(m)/multiply/premultiply/multiplyQuaternions/conjugate/invert/normalize/slerp(qb,t)/rotateVec3(v)/equals/toArray.
- `Mat4`: column-major `elements: Float32Array(16)`. `identity/set(...rowMajor16)/copy/clone/multiply/premultiply/multiplyMatrices/makeTranslation/makeRotationX|Y|Z/makeRotationAxis/makeScale/compose(pos,quat,scale)/decompose(pos,quat,scale)/invert/transpose/determinant/perspective(fovYRad, aspect, near, far)` (WebGPU z∈[0,1]) `/orthographic/lookAt(eye,target,up)` (returns the view matrix) `/transformPoint/transformDirection/getTranslation/equalsApprox`.
- `AABB(min?, max?)`: set/copy/clone/makeEmpty/isEmpty/expandByPoint/expandByAABB/grow(amount)/getCenter/getSize/surfaceArea/containsPoint/intersectsAABB/intersectRay/transform(mat4).
- `Ray(origin?, direction?)`.
- `PRNG(seed)` (mulberry32): `next()` [0,1), `range(a,b)`, `int(n)`, `unitVec3()`.

Coordinate system: right-handed, Y up, the camera looks toward −Z; units are meters; `Camera.fov` and `Light.angle` are in degrees, while trigonometry functions and `anisotropyRotation` use radians.

---

## 2. GPU Constants and Utilities (`src/core/gpu_buffer.js`)

- Stride / size constants: `VERTEX_STRIDE(64)`, `BVH_NODE_STRIDE(32)`, `INSTANCE_STRIDE(128)`, `MATERIAL_STRIDE(320)`, `LIGHT_STRIDE(64)`, `EMISSIVE_TRI_STRIDE(64)`, `CAMERA_UBO_SIZE(128)`, `FRAME_PARAMS_UBO_SIZE(256)`, `SHADOW_UBO_SIZE(64)`, `DENOISE_PARAMS_UBO_SIZE(64)`, `BLIT_PARAMS_UBO_SIZE(64)`, `SPOT_SHADOW_COUNT(4)`, `MAX_SPOT_SHADOWS(4)`, `SPOT_SHADOW_UBO_SIZE(256)`, `SPOT_LAYER_UBO_SIZE(16)`, `SSAO_PARAMS_UBO_SIZE(64)`, `MAX_LIGHTS(64)`, `MAX_EMISSIVE_TRIS(65536)`, `NOISE_VOLUME_SIZE(64)`.
- Offset tables: `VERTEX_OFFSETS, BVH_NODE_OFFSETS, INSTANCE_OFFSETS, MATERIAL_OFFSETS, LIGHT_OFFSETS, EMISSIVE_TRI_OFFSETS, CAMERA_OFFSETS, FRAME_PARAM_OFFSETS` (including misc@160, fogAlbedo@176), `SHADOW_UBO_OFFSETS, DENOISE_PARAM_OFFSETS, BLIT_PARAM_OFFSETS, SSAO_PARAM_OFFSETS`.
- Bit flags: `TEX_FLAG` (ALBEDO/NORMAL/ORM/EMISSIVE and *_TILE), `MATERIAL_FLAG` (DOUBLE_SIDED), `INSTANCE_FLAG` (WIND, WATER, EMISSIVE_LISTED), `FRAME_FLAG` (WIND, SKY, EMISSIVE_NEE, WATER, FOG, SUN_SHADOW).
- `alignTo(n, alignment)`, `assertAlignment(offset, alignment, label)`, `nextPowerOfTwo(n)`.
- `BufferWriter(initialBytes)`: `align(n)`, `f32(...values)`, `u32(...values)`, `vec3(x,y,z)`, `vec4(...)`, `mat4(elements)`, `bytes(uint8)`, `byteLength`, `finish() -> ArrayBuffer`.
- `createGPUBuffer(device, { label, size, usage, data? })`, `writeGPUBuffer(device, buffer, byteOffset, data)` (`byteOffset` is a byte offset; `data` is a TypedArray or ArrayBuffer), `GPUBufferRegistry` (`create/replace/get/has/destroy/destroyAll`).
- Material packing: `packMaterialBuffer(materials) -> ArrayBuffer`, `writeMaterialToViews(material, f32View, u32View, byteOffset, index?)`.

---

## 3. Scene (`src/core/scene.js`)

- `Object3D`: `position: Vec3`, `quaternion: Quat`, `scale: Vec3`, `visible`, `name`, `parent`, `children`, `userData`, `matrix`, `matrixWorld`. `add(...objects)`, `remove(o)`, `clear()`, `getObjectByName(name)`, `traverse(fn)`, `traverseVisible(fn)`, `updateMatrix()`, `updateMatrixWorld(parentWorld?)`, `getWorldPosition(target?)`, `localToWorld(v)`, `worldToLocal(v)`, `lookAt(target, up?)` (+Z faces the target), `addSocket(name, position?, quaternion?) -> Object3D`, `getSocket(name)`. **There is no Euler `.rotation`**; use `quaternion.setFromEuler(x,y,z,'XYZ')`.
- `Group`: an empty container.
- `Mesh(geometry, material, { name, castShadow=true, wind=false, water=false })`.
- `InstancedMesh(geometry, material, count | transforms[], { name, castShadow=true, wind=false, water=false })`: `count`, `instanceMatrix: Float32Array(count*16)`, `instanceSeeds: Uint32Array|null`. `setMatrixAt(i, Mat4 | {position, quaternion, scale})`, `getMatrixAt(i, target?)`, `setTransformAt(i, position, quaternion, scale)`, `setSeeds(seeds)` (per-instance seeds, overriding `(material.seed + i + 1)`), `computeBounds() -> AABB`.
- `Light(type='point', { color=0xffffff, intensity=1, position?, target?, range=0, angle=30, penumbra=0.3, sourceRadius=0, castShadow=true, name? })`: `type` ∈ `'directional' | 'point' | 'spot'` (invalid values throw). `angle` (spot half-angle, degrees), `penumbra` 0..1, `range` ≤ 0 means infinite, `castShadow` controls whether hybrid shadow maps are drawn. `setDirection(dir)`, `lookAt(target)`, `getDirection(target?)` (returns the light's travel direction, −Z). `color` accepts an sRGB hex (converted to linear) or a linear `[r,g,b]`; `intensity` multiplies it.
- `Camera({ fov=45, near=0.05, far=1000, aspect=1, aperture=0, focusDistance=0, autoFocus=true, position?, target?, name? })`: `lookAt(target, up?)` (−Z faces the target), `getWorldDirection(target?)`, `getViewMatrix(out?)`, `getProjectionMatrix(aspectOverride?, out?)`. `aperture > 0` enables thin-lens depth of field (focus distance `focusDistance`; with `autoFocus`, OrbitControls sets it to the orbit radius).
- `Scene extends Object3D`: `computeBounds() -> AABB`.
- `attachToSocket(socketOwner, socketName, child, { preserveWorld=false })`: throws if the socket is not found or the name is duplicated.
- `lerpCameraPose(camera, from, to, t)`: `from`/`to` are `{ position: [x,y,z], target: [x,y,z] }`; interpolates linearly, updates `camera.position` and calls `camera.lookAt(target)`, returns `camera`.
- `LIGHT_TYPES`.

---

## 4. Geometry (`src/core/geometry.js`)

`class Geometry({ positions, normals?, uvs?, tangents?, curvature?, indices, name? })`: `vertexCount`, `triangleCount`, `version` (starts at 0, used by external caches for invalidation; increments automatically on skin/morph updates), `bounds`, `computeBounds()` (cached; set `bounds = null` first after modifying vertices), `computeNormals()` (recomputes and returns normals), `computeTangents()`, `ensureAttributes()` (fills in normals/uvs/tangents/curvature), `clone()`. Geometry returned by generators already contains all attributes.

Generators (all return `Geometry`, units in meters; invalid arguments throw):

| Function | Parameters (defaults) | Description |
|---|---|---|
| `createBeveledBox` | `{ width=1, height=1, depth=1, radius=0.05, bevelSegments=3, segments=1, pivot='center'\|'bottom' }` | Each face is inset + rounded corner projection; `radius` is clamped to half the smallest edge; `radius=0` degenerates to a plain box |
| `createLathe` | `{ profile:[[r,y],...], segments=48, phiStart=0, phiLength=2π }` | Revolve around the Y axis; the profile goes from the bottom center outward then upward (2D normal `(dy,−dr)` points outward) |
| `createSweep` | `{ path:[Vec3\|[x,y,z]...], radius=0.02 \| number[], radialSegments=12, closed=false, capStart=true, capEnd=true }` | Parallel-transport frame; closed paths get uniform torsion compensation between the start and end; radius may be a per-point array |
| `createTube` | `{ path, radius, radialSegments=12, closed=false }` | `createSweep` without end caps |
| `createBeveledExtrude` | `{ shape:[[x,y]...], holes?:[[[x,y]...]], depth=0.02, bevelSize=0.004, bevelSegments=2 }` | Along +Z (z∈[0,depth]); ear clipping + hole bridging; `depth > 2*bevelSize`; self-intersections/overlapping holes/out-of-range throw |
| `createHoledWall` | `{ width, height, thickness, holes:[{x,y,radius}\|{x,y,width,height}\|{x,y,shape}], bevel=0.006, bevelSegments=2 }` | XY plane, centered in z; circular holes approximated with 32-gons |
| `createCylinder` | `{ radiusTop=1, radiusBottom=1, height=2, radialSegments=32, heightSegments=1, capTop=true, capBottom=true }` | Cone/cylinder; a radius of 0 produces a pointed cone |
| `createSphere` | `{ radius=0.5, widthSegments=32, heightSegments=16 }` | Exact poles, no degenerate triangles |
| `createTerrain` | `{ width=10, depth=10, widthSegments=64, depthSegments=64, heightFunction:(x,z)=>y }` | XZ plane; UV (u,v) |
| `createPlane` | `{ width=1, depth=1, widthSegments=1, depthSegments=1 }` | XZ plane, normal +Y |
| `createTerrain` etc. | see above | |

Utilities:
- `mergeGeometries(geometries) -> Geometry` (empty array throws)
- `transformGeometry(geometry, mat4) -> Geometry` (normals use inverse-transpose, tangents orthogonalized with handedness adjusted by det, winding flipped when det<0)
- `evaluateHeightFieldNormal(heightFn, x, z, eps=0.01) -> Vec3`
- `scatterOnHeightField(heightFn, { bounds:{minX,maxX,minZ,maxZ}, count, seed=1, minSpacing=0, minNormalY? }) -> { position:Vec3, normal:Vec3 }[]` (deterministic; throws if it cannot place all points within `count*40` attempts)
- `filterByMinSpacing(points, minSpacing, getXZ?)`
- `snapToHeight(points, heightFn, offset=0)`
- Registry: `registerGeometryGenerator(name, fn)`, `getGeometryGenerator(name)`, `createGeometry(name, params)`, `listGeometryGenerators()`; built-in names: `beveledBox, lathe, sweep, beveledExtrude, holedWall, cylinder, sphere, terrain, plane, tube`.

---

## 5. Material (`src/core/material.js`)

```js
new Material({
  name, color, baseColor,            // color: sRGB hex alias → baseColor (linear)
  emissive, emissiveColor, emissiveStrength,
  attenuationColor, attenuationDistance,   // Beer-Lambert; distance ≤ 0 disables absorption
  sheenColor, sheenRoughness, sheen,
  subsurfaceColor, subsurface, translucencyColor, translucency,
  metallic, roughness, ior, normalScale, opacity,
  clearcoat, clearcoatRoughness, transmission,
  anisotropy, anisotropyRotation, thickness, dispersion,
  microBump, procedural, proceduralScale, proceduralDetail, proceduralStrength,
  cavity, edgeWear, edgeWearWidth, bottomWet, wetHeight, scratches, dirt, roughnessVariation,
  doubleSided, waterSurface, castShadow, seed,
  uvScale: [1,1], uvOffset: [0,0],
  maps: { albedo?: { rect:[u0,v0,u1,v1], tile? }, normal?, orm?, emissive? },
});
```

- Colors: `color`/`emissiveColor` are sRGB hex aliases; `baseColor`/`emissive`/`attenuationColor`/`sheenColor`/`subsurfaceColor`/`translucencyColor` accept a linear `[r,g,b]` or a hex number (treated as sRGB → linear). Unknown parameters throw.
- Field types: `baseColor/emissive/attenuationColor/sheenColor/subsurfaceColor/translucencyColor: Vec3`, `uvScale/uvOffset: Vec2`; the rest are numbers.
- `Material.fromPreset(name, overrides?)`, `Material.fromParams(m)`, `material.clone()`.
- Built-in presets (67): `default, concrete, wood, oak, walnut, teak, pine, birch, bamboo, darkWood, lacqueredWood, vermilion, brushedMetal, steel, aluminum, brass, copper, bronze, gold, silver, chrome, iron, rust, titanium, fabric, linen, velvet, suede, silk, leather, stone, slate, marble, granite, limestone, sandstone, brick, terracotta, roofTile, gravel, sand, stucco, drywall, asphalt, soil, moss, plaster, glass, frostedGlass, acrylic, ice, mirror, water, leaf, sakura, jade, ceramic, rubber, plastic, glossyPlastic, carPaint, paper, cardboard, wax, foam, cork, snow, emissive`.
- Registry API: `registerMaterialPreset(name, paramsOrFactory)` (factory `(overrides) => params`), `getMaterialPreset(name)`, `hasMaterialPreset(name)`, `listMaterialPresets()`.
- Procedural: `PROCEDURAL_IDS` (`none:0, concrete:1, wood:2, brushedMetal:3, fabric:4, stone:5, asphalt:6, soil:7, moss:8, plaster:9, leaf:10, glassMicro:11, ceramic:12, jade:13, brick:14, roofTile:15`); `registerProceduralTexture(name, { wgsl })` (name must be a WGSL identifier; wgsl must define `fn prismProc_<name>(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample`; IDs start at 64; re-registering the same name overwrites and increments `getProceduralVersion()`); `getProceduralId(name)`, `getCustomProceduralEntries()`, `getProceduralVersion()`, `listProceduralTextures()`.
- `ProcSample { albedoMul: vec3f, height: f32, roughnessAdd: f32, ao: f32 }`; `evalProcedural(id, p, n, curv, seed, scale, detail, strength)`.
- `Material.fromPreset('glass')` defaults to `thickness=0.006, transmission=1, doubleSided=true, castShadow=false`; the `water` preset has `waterSurface=true`, `ior=1.333`, `thickness=0`.

---

## 6. TextureAtlas (`src/core/texture_atlas.js`)

```js
const atlas = new TextureAtlas({ maxSize: 4096, padding: 2, name: 'albedo' });
atlas.add('wood', { width, height, data: Uint8Array /* RGBA8, w*h*4 */ }); // returns this; duplicate key / length mismatch throw
atlas.build();                         // Shelf packing (height descending, left to right, new row); overflow throws 'PrismRT: TextureAtlas overflow ...'
atlas.getRect('wood');                 // { x, y, w, h } (pixels; throws before build)
atlas.uvRect('wood');                  // [u0, v0, u1, v1] normalized, v pointing down
atlas.pixels;                          // { width, height, data: Uint8ClampedArray, mipLevels: Uint8ClampedArray[] } (null before build)
atlas.mipLevelCount;                   // number of mip levels after build (at least 1, at most 8)
atlas.has('wood'); atlas.tileCount; atlas.isBuilt;
```

`maxSize` must be a power of two and ≥ 16; each tile has padding ≥ 2 texels on all sides; calling getRect before build throws. **M12**: `build()` generates a full mip chain (2×2 box downsample per level, up to 8 levels); each tile is inset by 1 texel per level within its `uvRect` before downsampling to avoid bleeding across tiles; `mipLevels[i]` holds the level-i RGBA8 pixels (halving dimensions each level, down to 1×1). Shaders sample with `atlasSample(..., lod)` / `atlasSampleAuto` (see `common.wgsl`); PT uses a fixed lod=0, while hybrid selects the level automatically from derivatives.

---

## 7. BVH / TLAS (`src/core/bvh.js`)

- `new BVH({ maxLeafSize=4, bins=12 })`: `build(positions: Float32Array, indices: Uint32Array)` (12-bin SAH; leaves ≤ maxLeafSize; invalid input throws). Properties: `nodes: { u32: Uint32Array, f32: Float32Array, count }` (8 32-bit words per node, same format as AGENTS §4.2), `nodeCount`, `triOrder: Uint32Array` (original triangle indices after reordering), `bounds: AABB`. `intersect(ray, tMin, tMax) -> { t, tri, u, v } | null` (two-sided Möller–Trumbore; `tri` is the original triangle index).
- `new TLAS({ maxLeafSize=1 })`: `build(boxes: { min:[x,y,z], max:[x,y,z] }[])`; `nodes`, `nodeCount`, `bounds`. A leaf's `leftFirst` maps directly to the input instance index (one per leaf when `maxLeafSize=1`).

---

## 8. Procedural Noise (`src/core/procedural_noise.js`)

`generateNoiseVolume(size=64, seed=1337) -> Uint8Array(size³×4)`: index `(z*size + y)*size + x`; R=low-frequency FBM, G=mid-frequency FBM, B=high-frequency detail, A=Worley F1; all channels tile seamlessly. `size` must be a power of two (≥ 4).

---

## 9. OrbitControls (`src/core/controls.js`)

```js
const controls = new OrbitControls(camera, canvas, {
  target: new Vec3(0, 0.5, 0),
  minDistance: 0.01, maxDistance: 500,
  enableDamping: true, dampingFactor: 0.08,
  rotateSpeed: 1, panSpeed: 1, zoomSpeed: 1, keySpeed: 1,
  autoNear: true, keyTarget: window, onMacroChange: ({ radius, near, macro }) => {},
});
renderer.onUpdate = (dt) => controls.update(dt);
```

- Controls: left-drag to rotate, right/middle-drag or Shift+left-drag to pan, wheel to zoom (scroll up to move closer), two-finger pinch zoom and pan; `W/A/S/D` or arrow keys move horizontally, `R` resets the view; `handleKey(code, pressed)` lets you drive input programmatically.
- `update(dt)`: converges damping and returns whether anything changed; `reset(immediate=false)`; `dispose()` fully removes the canvas and keyTarget listeners; `enabled`.
- Adaptive near clip: `camera.near = clamp(radius * 0.05, 0.0005, baseNear)` (`baseNear` is `camera.near` at construction); when `radius < 0.05`, calls `onMacroChange({ radius, near, macro: true })`. Move/zoom/pan speeds scale with radius (1 m radius is the baseline).
- Registers pointer/wheel/contextmenu only on the supplied canvas, and keydown/keyup/blur on `keyTarget` (defaults to `window`; pass `null` to disable).

---

## 10. Builders (`src/builders/*`)

All are pure CPU generators returning `Mesh` / `InstancedMesh` / `Group`; invalid arguments throw.

### arch_builder.js

- `createPavilion({ width=3.2, depth=2.6, height=2.4, slabThickness=0.14, roofThickness=0.16, columnSize=0.18, beamSize=0.14, columnMargin=0.2, overhang=0.4, bevel=0.012, bevelSegments=3, floorMaterial?, columnMaterial?, beamMaterial?, roofMaterial?, floorSegments=1 } = {}) -> Group`
  Timber pavilion: concrete slab (top surface at y=0), 4 columns, timber beams, overhanging roof, wood floor planks; child objects `pavilion_slab / pavilion_column_0..3 / pavilion_beam_* / pavilion_roof / pavilion_floor_*`; the group exposes sockets (`roof_center`, column tops).
- `createStaircase({ steps=5, width=1.0, rise=0.16, run=0.28, thickness=0.08, bevel=0.008, bevelSegments=2, material? } = {}) -> Mesh`
  Merged geometry of floating steps; step i has its top at `y=(i+1)*rise` and front edge at `z=i*run`.
- `createWindowFrame({ width=1.0, height=1.2, frameWidth=0.05, frameDepth=0.08, bevel=0.004, bevelSegments=2, mullions=0, frameMaterial?, glassMaterial?, withGlass=true } = {}) -> Group`
  `window_frame`: `window_frame_bars` (aluminum frame + vertical mullions) and `window_frame_glass` (thin glass).
- `createWallPanel({ width=2.0, height=2.4, thickness=0.2, holes=[], bevel=0.006, bevelSegments=2, material? } = {}) -> Mesh`
  Wraps `createHoledWall`; circular holes expose two-sided sockets `hole_<i>_front` / `hole_<i>_back`.

### hard_surface_builder.js

- `createScrewGeometry({ headRadius=0.012, headHeight=0.006, segments=20, bevel=0.0015 } = {}) -> Geometry`
  Lathe screw head (beveled dome + central recess), base at y=0, facing +Y.
- `createScrewArray({ rows=4, cols=6, spacing=0.12, headRadius=0.012, headHeight=0.006, segments=20, bevel=0.0015, jitterRotation=0.25, seed=1, material?, baseThickness=0.02, baseBevel=0.004, baseMaterial?, withBase=true } = {}) -> Group`
  `screw_array`: optional base plate `screw_array_base` (top at y=0) + `InstancedMesh('screw_array_screws')`.
- `createMetalPanel({ width=1.0, height=0.7, thickness=0.03, bevel=0.004, bevelSegments=3, rows=3, cols=4, margin=0.06, withScrews=true, material?, screwMaterial? } = {}) -> Group`
  Metal panel in the XY plane + `metal_panel_screws` (screw axes along +Z).
- `createGlassware({ type='tumbler'|'bottle'|'vase', height=0.16, radius=0.04, wall=0.004, segments=48, material? } = {}) -> Mesh`
  Lathe glass vessel with closed inner and outer walls for absorbing glass (`thickness = wall*2`; tumbler pale cyan, bottle dark green, vase amber).

### botany_builder.js

- `createLeafGeometry({ length=0.11, width=0.055, fold=0.22, droop=0.18 } = {}) -> Geometry`
  Exactly 8 triangles: main vein along +Y, leaf base at the origin, normal +Z; V-shaped fold + longitudinal droop; UV u across width, v along length.
- `createTree({ seed=1337, height=2.8, trunkRadius=0.09, levels=4, branchesPerLevel=3, branchLengthDecay=0.72, branchRadiusDecay=0.62, branchAngle=0.55, leafCount=5000, leafLength=0.11, leafWidth=0.055, leafFold=0.22, leafDroop=0.18, petioleLength=0.03, petioleRadius=0.0018, leafMaterial?, barkMaterial?, petioleMaterial?, petioleTaper=0.6, sunDir=[0.35,0.85,0.4], innerLeafRatio=0.45, yellowLeafRatio=0.04, wind=true, radialSegments=8, crownSpread=0.85 } = {}) -> Group`
  Recursively branched tree: `tree_bark` (merged sweep trunk/branches), `tree_leaves` (`InstancedMesh`, 5000 leaves by default, `wind` flag), `tree_petioles` (petiole links anchoring branches to leaf bases); `group.userData = { leafCount, leafMesh, barkMesh, petioleMesh }`. Per-leaf seeds are assigned via `setSeeds`: sun-facing outer leaves bright green, inner leaves dark olive (`innerLeafRatio`), about 4% yellow old leaves (`yellowLeafRatio`), classification as defined in `procLeaf` of `procedural.wgsl`.
- `createLeafCluster({ count=64, radius=0.25, seed=99, leafMaterial?, leafLength=0.11, leafWidth=0.055, wind=true } = {}) -> Group`
  `leaf_cluster`: spherical leaf cluster (`leaf_cluster_leaves` + `leaf_cluster_petioles`).

### env_builder.js

- `createGround({ width=16, depth=16, thickness=0.12, bevel=0.01, bevelSegments=2, material?, y=0 } = {}) -> Mesh`
  Ground slab with its top surface at `y`.
- `createReflectingPool({ width=3.0, depth=2.2, rimWidth=0.14, rimHeight=0.08, basinDepth=0.1, waterDrop=0.025, bevel=0.01, bevelSegments=3, rimMaterial?, basinMaterial?, waterMaterial? } = {}) -> Group`
  `reflecting_pool`: `pool_rim`, `pool_basin`, `pool_water` (`water: true`, `waterSurface` material; water surface at y = `rimHeight − waterDrop`).
- `createStonePath({ path=[[-2,0],[0,0.2],[2,0]], slabWidth=0.62, slabLength=0.46, thickness=0.04, gap=0.07, jitter=0.03, rotJitter=0.1, bevel=0.01, bevelSegments=2, seed=7, heightFn?, material? } = {}) -> Group`
  `stone_path`: `InstancedMesh('stone_path_slabs')` along the polyline, supporting `heightFn` to follow ground height.
- `createGrassPatch({ bounds={ minX:-3, maxX:3, minZ:-3, maxZ:3 }, count=2000, seed=11, bladeHeight=0.14, bladeWidth=0.012, heightFn?, material?, minSpacing=0.0, wind=true } = {}) -> InstancedMesh`
  `grass_patch`: 3 blades × 2 triangles (6 triangles) per tuft, scattered with `scatterOnHeightField`, `wind` flag.

### east_asian_builder.js (Japanese architecture)

- `createPagoda({ tiers=5, baseWidth=4.2, tierHeight=2.3, baseTierHeight=2.9, taper=0.86, roofOverhang=0.95, roofThickness=0.14, eaveLift=0.34, eaveCurve=0.22, columnRadius=0.11, railing=true, brackets=true, lanterns=true, spireHeight=4.6, core=true, materials? } = {}) -> Group`
  `pagoda`: stone base, vermilion columns + plaster walls + dark timber lattice windows + railings per tier, curved upturned roofs (`roofTile`), bracket sets, hanging lanterns, sōrin spire; child objects `pagoda_base / pagoda_tier_<i> / pagoda_roof_<i> / pagoda_lantern_* / pagoda_spire`; `materials` may override `{ vermilion, darkWood, plaster, roof, gold, stone, lantern }` (presets are used when omitted); `userData = { tiers, tierHeight, topY, spireTop }`.
- `createTempleHall({ width=10, depth=6.5, height=4.2, roofHeight=2.7, roofOverhang=1.1, eaveLift=0.32, eaveCurve=0.25, columns=6, wallPanels=true, steps=4, ridgeOrnaments=true, materials? } = {}) -> Group`
  `temple_hall`: column rows, white walls and lattice doors/windows, irimoya-style curved grand roof, main ridge and onigawara, stone steps; `userData = { width, depth, height, roofTop }`.
- `createToriiGate({ width=3.4, height=3.4, pillarRadius=0.17, topBeam=0.34, materials? } = {}) -> Group` (`torii`)
- `createRedBridge({ span=6, width=1.7, rise=1.15, segments=28, railHeight=0.85, railPosts=9, deckThickness=0.08, materials? } = {}) -> Group` (`red_bridge`: arched deck, sweep handrails, posts and finials)
- `createStoneLantern({ height=1.5, baseWidth=0.62, lightColor=0xffc880, lightStrength=0, material? } = {}) -> Group` (`stone_lantern`: lathe base/shaft/platform/light box/roof/finial; when `lightStrength > 0` the inner core of the light box glows)
- `createPaperLantern({ radius=0.14, height=0.36, color=0xff5a3c, strength=6, ribs=12 } = {}) -> Mesh` (`paper_lantern`, emissive)

### city_builder.js (Urban)

- `createLatticeTower({ height=36, baseWidth=7.5, topWidth=1.8, segments=16, legRadius=0.22, braceRadius=0.055, style='tokyo'|'skytree', deckFloors=[0.36,0.62], deckRadius=2.2, antennaHeight=6, materials? } = {}) -> Group`
  `lattice_tower`: four-legged tapering lattice tower (main legs, horizontal ring beams, X-bracing on all four sides, core tube, observation deck discs, antenna); `tokyo` red-and-white segments, `skytree` light-colored lattice + observation pods; `userData = { height, segments, deckHeights }`.
- `createBuildingBlock({ width=8, depth=8, height=22, floors=8, style='office'|'apartment'|'shop', facadeMaterial?, windowMaterial?, ledge=0.12, parapet=0.5, rooftop=true, windowMargin=0.18, windowHeight=0.55 } = {}) -> Group`
  `building`: main body, floor ledges, window grids on all four sides (merged geometry), rooftop parapet and equipment; `userData = { width, depth, height, floors }`.
- `createStreetLamp({ height=6.2, armLength=1.5, doubleArm=true, poleRadius=0.07, headColor=0xfff2dc, headStrength=40, materials? } = {}) -> Group`
  `street_lamp`: pole, curved arms, emissive lamp heads; `userData = { height, arms: [Vec3...] }`.

### landscape_builder.js (Natural terrain)

- `createMountain({ radius=60, height=26, radialSegments=96, rings=48, craterRadius=0.07, craterDepth=0.05, ridgeNoise=0.06, seed=1, shoulder=0.32 } = {}) -> Geometry` (`mountain`: radially meshed stratovolcano in the style of Mount Fuji, with summit crater, low-frequency ridges, closed underside, UVs and smooth normals; pair the material with a custom `registerProceduralTexture` for snow lines)

### botany_builder.js (M11 additions)

- `createTree`: the trunk is now a single continuous tapering sweep (fixing trunk/branch seams), and branch bases are inset into the parent branch; `leafCount = 0` enables bare-branch mode (no leaves or petioles are built, `userData.leafMesh = null`, `petioleMesh = null`).
- `createSakuraTree({ seed=7, height=2.6, trunkRadius=0.11, levels=5, branchesPerLevel=3, branchLengthDecay=0.74, branchRadiusDecay=0.6, blossomCount=7000, blossomLength=0.055, blossomWidth=0.048, blossomFold=0.3, blossomDroop=0.22, petioleLength=0.02, petioleRadius=0.0014, leafMaterial?, barkMaterial?, wind=true, radialSegments=8, crownSpread=1.05 } = {}) -> Group` (`sakura_tree`: `sakura_tree_bark / sakura_tree_blossoms / sakura_tree_petioles`; uses the pink `sakura` material by default; `userData = { leafCount: blossomCount, blossomCount, leafMesh, barkMesh, petioleMesh }`).

---

## 11. Importers / Exporters (`src/importers/*`, `src/exporters/*`)

### obj_loader.js
- `parseMTL(text) -> { materials: Map<string, Material>, warnings: string[], textures: Map<string, { albedo?, emissive?, normal?, roughness? }> }`
- `parseOBJ(text, { mtlText?, flipV = true } = {}) -> { root: Group, materials: Material[], warnings: string[], textureRequests: { material, kind, path }[] }`
- `loadOBJ(url, opts = {}) -> Promise<Group>`: `opts.mtlText` / `opts.mtlUrl` / `opts.flipV` / `opts.decodeImage` / `opts.loadTexture(path, kind) -> Promise<{ width, height, data }>`; `group.userData.warnings`, `group.userData.materials`, `group.userData.prismAtlases = { albedo, normal, orm } | null`.
- Supports `v / vt / vn / f` (including negative indices and polygon fan triangulation), `o / g / usemtl / mtllib`, line continuation `\`; MTL supports `Kd / Ks / Ns / d / Pr / Pm / Ke / Ni / illum` and texture maps `map_Kd` (albedo), `map_Ke` (emissive), `map_Bump`/`bump` (normal), `map_Ns`/`map_Pr` (roughness, parsing `-s/-o/-bm` options); other maps and unknown directives go to `warnings`. `Ke` is split into normalized `emissive = Ke / max(Ke)` and `emissiveStrength = max(Ke)` (`Ke = 0` → black emissive, strength 1). Author-provided `vn` is always preserved; vertices missing `vn` are filled per-vertex via `computeNormals`; with `s off` / `s 0`, faces missing `vn` use flat normals.
- `parseOBJ` is synchronous and does not decode textures; `loadOBJ` obtains pixels via `opts.loadTexture` or the browser default decoder (`fetch` + `createImageBitmap`/`OffscreenCanvas`, guarded with `typeof`), packs them into `TextureAtlas` (albedo holds baseColor+emissive, normal, orm = R 255 / G roughness / B 0), and sets `material.maps.albedo / emissive / normal / orm = { rect, tile: true }` (roughness maps write into `maps.orm`). In Node without a decoder, records a warning and skips.

### glb_loader.js
- `parseGLB(arrayBuffer, { decodeImage?, decodeKtx2?, atlasMaxSize = 4096 } = {}) -> Promise<{ root, atlases: { albedo, normal, orm } | null, materials, warnings, animations, skins, lights }>`
- `loadGLB(url, opts = {}) -> Promise<Group>`: `root.userData.prismAtlases`, `.warnings`, `.materials`, `.animations`, `.skins`, `.lights`.
- `decodeImage(bytes, mimeType) -> Promise<{ width, height, data: Uint8Array RGBA }>`; the default decoder only uses `createImageBitmap` + `OffscreenCanvas` inside the function (both guarded with `typeof`); in Node without a decoder it records a warning and skips textures.
- Supports TRIANGLES static meshes, TRS/matrix node hierarchies, multiple primitives, `pbrMetallicRoughness` (baseColor / metallicRoughness / normal / occlusion / emissive); `alphaMode: BLEND` maps to `opacity = baseColorFactor[3]`; three atlases albedo (baseColor+emissive), normal, orm (R=AO, G=roughness, B=metallic); `maps.*.rect` comes from `atlas.uvRect`, `tile` follows the sampler wrap (REPEAT=10497). `MASK` is downgraded, Draco/meshopt/non-TRIANGLES → warning and skipped.
- **KTX2**: built-in parsing of uncompressed `VK_FORMAT_R8G8B8A8_UNORM (37)` / `_SRGB (43)` (supercompression 0) level 0; other formats or Basis/UASTC require a `decodeKtx2(bytes, { width, height, vkFormat }) -> Promise<{ width, height, data }>` hook, otherwise a warning is recorded and the texture is skipped.
- **Animation**: `animations[]` (AnimationClip; translation/rotation/scale/weights, LINEAR/STEP/CUBICSPLINE, track.target is the node object).
- **Skinning**: `skins[]` (Bone joints + `SkinnedMesh`; ignores the skinned mesh node's own transform, `bindMatrixInverse = invert(root.matrixWorld)`); JOINTS_0 supports ubyte/ushort, WEIGHTS_0 supports float and normalized ubyte/ushort.
- **Morph**: `primitive.targets` → `mesh.morphTargets`, `mesh.morphWeights` (`node.weights ?? mesh.weights ?? 0`).
- **KHR extensions**: `KHR_materials_emissive_strength`, `KHR_materials_transmission`, `KHR_materials_volume` (thickness/attenuation), `KHR_materials_ior`, `KHR_materials_clearcoat`, `KHR_materials_sheen` (non-zero sheenColorFactor → `sheen = 1`), `KHR_materials_unlit` (approximated: baseColor → emissive, baseColor black, roughness 1), `KHR_lights_punctual` (directional/point/spot → `Light`, direction taken from the node's world −Z); unknown `extensionsUsed` record a warning.
- **M13 additions**: `sparse` accessors (read the base accessor first, then overwrite via `sparse.indices/values`; supports the individual byteOffset and componentType of indices/values); shared nodes (when the same node is referenced multiple times it is cached in a `Map<nodeIndex, Object3D>`, and subsequent references recursively clone it, with cycle detection); `KHR_texture_transform` (parsed as `u' = cos·sx·u − sin·sy·v + ox`, `v' = sin·sx·u + cos·sy·v + oy`, written to `material.maps[key].uvMatrix / uvRotation / uvTexCoord / hasTextureTransform` and `material.uvMatrix / uvRotation`; scale/offset are additionally written to the global `material.uvScale / uvOffset`).
  - Limitation: the renderer/shader currently only consume the global `uvScale/uvOffset` (scale+offset take effect); `rotation` data is preserved on the material but does not participate in GPU sampling. `Material.clone()` already copies the transform fields above.
- Also exports `readKtx2(bytes) -> { width, height, vkFormat, supercompression, levelCount, levelByteOffset, levelByteLength, data, error }` (natively supported formats return RGBA8 data, others return null + error reason); elements of the `skins` array are `SkinnedMesh`.

### glb_exporter.js (`src/exporters/glb_exporter.js`)
- `exportGLB(root, { animations = [], includeMaterials = true } = {}) -> ArrayBuffer`
- Exports GLB 2.0: node TRS hierarchies, `Mesh` (current geometry; `morphTargets` → `primitive.targets` plus `mesh.weights`), `InstancedMesh` (container node + one independent node with matrix per instance), `SkinnedMesh` (current deformed static mesh), `Light` (`KHR_lights_punctual`); materials `pbrMetallicRoughness`/emissive/alphaMode/doubleSided + `KHR_materials_emissive_strength/transmission/volume/ior/clearcoat/sheen` (written only when non-default); `animations` are exported mapping track.target to node indices. Does not export textures or skins (documented limitation). `parseGLB(exportGLB(scene))` round-trips geometry, material parameters, TRS hierarchies, morphs and animations.

---

## 11.5 Animation and Skinning (`src/core/animation.js`, `src/core/skinning.js`)

### animation.js
- `new AnimationClip({ name = 'clip', duration = 0, tracks = [] })`: when `duration ≤ 0` the maximum key time is derived automatically. Tracks:
  - `{ type: 'translation' | 'rotation' | 'scale', target: Object3D | string, times, values, interpolation: 'LINEAR' | 'STEP' | 'CUBICSPLINE' }`; rotation is an `[x, y, z, w]` quaternion; for CUBICSPLINE each key is `[inTangent, value, outTangent]`.
  - `{ type: 'weights', target: Mesh | string, times, values, interpolation }` → writes to `target.morphWeights`.
- `new AnimationMixer(root)`: `clipAction(clip) -> action` (cached per clip; string targets are resolved here, throwing if not found), `update(dt) -> boolean`, `stopAllAction()`. action: `{ clip, time, timeScale, paused, loop = true, enabled, weight, play(), stop() }`.
- Per frame: `const changed = mixer.update(dt);` → (if skinned) `root.updateMatrixWorld(); skinnedMesh.updateSkin();` → `if (changed) renderer.markDirty();`. The mixer does not automatically re-upload to the GPU.

### skinning.js
- `new Bone(name?)` (extends `Object3D`, `isBone = true`).
- `new SkinnedMesh(geometry, material, { name, bones, inverseBindMatrices, skinIndices, skinWeights, bindMatrixInverse, morphTargets, morphWeights })`: CPU LBS (4 joint weights per vertex); `updateSkin()` updates `geometry.positions/normals` from `bone.matrixWorld` and recomputes bounds (call `root.updateMatrixWorld()` first); morph targets can be applied at the same time.
- `applyMorphTargets(mesh)`: applies morphs to a regular `Mesh` (`morphTargets: { positions?, normals? }[]`, `morphWeights`) and writes back to geometry (saves `restPositions/restNormals` on first call).
- Exports: `AnimationClip, AnimationMixer, Bone, SkinnedMesh, applyMorphTargets, exportGLB` (all named exports from `src/index.js`).

---

## 11.6 Raycasting and Frustum (`src/core/raycaster.js`, `src/core/frustum.js`)

### Frustum
- `new Frustum()`: `planes: Float32Array(24)` (6 normalized planes `(a,b,c,d)`), `setFromProjectionMatrix(viewProj: Mat4) -> this` (Gribb–Hartmann, WebGPU clip z ∈ [0,1]), `intersectsAABB(aabb: AABB) -> boolean` (conservative p-vertex test), `intersectsSphere(center: Vec3, radius: number) -> boolean`.

### Raycaster
- `new Raycaster()`: `ray: Ray`, `near = 0`, `far = Infinity`.
- `set(origin, direction) -> this`: `Vec3 | [x,y,z]`, direction is normalized, zero vector throws.
- `setFromCamera(ndc: { x, y }, camera: Camera) -> this`: NDC `[-1,1]`; unprojects near/far plane points with the inverse of projection×view to obtain the world ray.
- `intersectObject(object, recursive = true) -> Hit[]`, `intersectObjects(objects, recursive = true) -> Hit[]`: returns hits sorted ascending by `distance`; supports `Mesh`, `SkinnedMesh` (current deformed geometry), `InstancedMesh` (per-instance `instanceId`), `Group/Scene` recursion (skips `visible === false`); BVHs are cached in a `WeakMap<Geometry>` and rebuilt when `geometry.version` or positions/indices change.
- `Hit = { distance, point: Vec3, normal: Vec3, object, faceIndex, uv: [u, v] | null, instanceId: number | null }` (world space; `normal` faces the ray and is unit length; `faceIndex` is the geometry triangle index).
- Example:
```js
const rc = new Raycaster();
canvas.addEventListener('pointerdown', (e) => {
  const r = canvas.getBoundingClientRect();
  rc.setFromCamera({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1 }, camera);
  const hits = rc.intersectObject(scene, true);
  if (hits.length) console.log(hits[0].object.name, hits[0].distance);
});
```

## 11.7 Collision System (`src/core/collision.js`, M13)

Shape inputs accept `AabbShape { type?:'aabb', min, max }`, `SphereShape { type?:'sphere', center, radius }`, `CapsuleShape { type?:'capsule', a, b, radius }`; when `type` is omitted it is inferred from the fields. Coordinates accept `Vec3 | [x,y,z] | {x,y,z}`.

- Overlap tests: `aabbOverlap(a, b)`, `sphereOverlap(a, b)`, `capsuleOverlap(a, b)`, `sphereAabbOverlap(sphere, box)`, `capsuleSphereOverlap(capsule, sphere)`, `capsuleAabbOverlap(capsule, box, samples = 5)` -> boolean. `overlap(a, b, { samples? })` dispatches automatically based on shape.
  - Note: capsule-AABB and capsule-capsule overlap use sampling along the segment as an approximation (larger `samples` is more accurate); these are not analytic solutions.
- `new CollisionWorld(objects = [], options = {})` / `createCollisionWorld(objects, options)`: builds AABB proxies from `Object3D | Object3D[]` (per-instance for `InstancedMesh`; world AABB for `Mesh/SkinnedMesh`). `update() -> this` (recomputes automatically when `geometry.version` changes), `query(box, out = []) -> CollisionProxy[]`, `readonly count`. `CollisionProxy = { object, instanceId: number|null, box: AABB }`.
- `sweepSphere(origin, direction, radius, objects, { maxDistance = Infinity, recursive = true, near = 0 }) -> SweepHit | null`: exact intersection via `Raycaster`/BVH; contact distance = `hit.distance - radius`. `SweepHit = { distance, point, normal, object, faceIndex, instanceId, uv }`.
- `resolveSphere(position, radius, worldOrObjects, { iterations = 4, skin = 0 }) -> { position: Vec3, contacts: number }`: pushes the sphere out of AABBs.
- `resolveCapsule(capsule, worldOrObjects, { samples = 3, iterations = 4, skin = 0 }) -> { a, b, radius, contacts }`: samples spheres along the segment, resolves them, then applies the average displacement to both endpoints (approximate).

The collision system is pure CPU and does not touch the renderer; it can be combined with the M10 `Raycaster`/`Frustum` (e.g. cull with `Frustum` first, then get candidates via `CollisionWorld.query`).

## 11.8 LOD System (`src/core/lod.js`, M14)

Selects the level by camera distance + M10 frustum culling; pure CPU, does not touch the renderer.

- `new LODLevel({ geometry, distance = 0, name = '' })`: `distance` is the minimum camera distance at which this level switches in; `readonly version / triangleCount`; `getBounds(): AABB` (invalidated and recomputed when `geometry.version` changes).
- `new LODGroup({ name?, position?, object?, levels? })`: `addLevel(level | options)` (sorted ascending by distance), `clearLevels()`, `setPosition(p)`, `getWorldPosition(target?)`, `distanceTo(cameraPosition)`, `getBounds(target?)`, `getWorldBounds(target?)`.
- `select(cameraPosition) -> LODLevel`: picks the last level with `distance <= d`; if all levels have distance greater than `d`, returns the first level (finest).
- `update(cameraPosition, frustum? = null) -> { level, index, distance, culled, visible }`: when a `Frustum` is supplied, performs frustum culling against the world AABB.
- `applyTo(mesh, cameraPosition, frustum?)`: duck-typed convenience entry point; sets `mesh.geometry` and `mesh.visible` and returns the same result as above.
- Registry: `registerLOD(name, factory)`, `getLOD(name)`, `createLOD(name, options)`, `listLODs() -> string[]` (factory must return an `LODGroup`).

> Integration note: LOD is currently a standalone CPU module and is not consumed automatically by the renderer. Each frame, call `update(camera.position, frustum)` for every `LODGroup`, render with the returned `level.geometry`, and skip when `visible === false`; `frustum` can be reused via `new Frustum().setFromProjectionMatrix(viewProjection)`.

---

## 12. Renderer (`src/renderer/*`)

### Constructor Options

```js
const renderer = new PrismRT({
  canvas, scene, camera,
  mode: 'pathtrace' | 'hybrid',          // 預設 'pathtrace'
  exposure: 1.0, tonemap: 'agx' | 'neutral',
  maxBounces: 5,                          // 1..16
  clampIndirect: 8.0, clampRadiance: 24.0, rrStartBounce: 3, rrFactor: 0.9,
  denoise: { enabled: true, iterations: 4, sigmaNormal: 96, sigmaDepth: 0.03, sigmaAlbedo: 0.12, blendSamples: 0 } | false,
  sky: { rayleigh: 1.0, mie: 0.05, mieG: 0.8, intensity: 0.6, groundColor: 0x8a877e, horizonBlend: 0.16, sunAngularRadius: 0.53,
         clouds: false | { enabled: true, coverage: 0.45, density: 0.8, scale: 1.6, speed: 0.004 },
         stars: false | { enabled: true, intensity: 0.8, density: 0.6, twinkle: 0.35 } } | false,
  flare: false | { enabled: true, threshold: 1.0, strength: 0.35, arms: 6, length: 0.35, sharpness: 2.5, halo: 0.25, rotation: 0, tint: [1, 1, 1] }, // 螢幕空間星芒眩光（見 §5.9）
  ibl: false | true | { enabled: true, quality: 'low' | 'medium' | 'high', intensity: 1.0 }, // M12 真 IBL（僅 hybrid；預設 false）
  fog: false | { enabled: true, density: 0.02, heightMin: 0, heightMax: 4, anisotropy: 0.4, albedo: [1, 1, 1] }, // PT 介質霧（水平 slab）；hybrid 不套用
  wind: { enabled: false, strength: 0.03, speed: 1.6, turbulence: 2.0 },
  water: { enabled: true, scale: 6.0, strength: 0.35 },
  resolutionScale: 1.0,                   // (0,1] 內部解析度比例（blit 手動雙線性放大）
  maxPixelRatio: 2, autoResize: true,
  shadowMapSize: 2048,                    // 64..8192（方向光）
  spotShadowMapSize: 1024,                // 64..8192（每層 spot 陰影貼圖；最多 4 盞）
  ssao: { enabled: true, radius: 0.5, intensity: 0.85, bias: 0.025, power: 1.5 } | false, // hybrid 螢幕空間 AO
  bloom: { enabled: true, threshold: 1.1, strength: 0.07 } | false, // PT 與 hybrid 共用的 HDR bloom（threshold ≥ 0、strength ≥ 0）
  frustumCulling: true,                   // hybrid 主 pass + SSAO 深度預處理的視錐體剔除（逐 draw 世界 AABB）
  msaa: 4,                                // hybrid：1 | 2 | 4
  emissiveSampling: true,                 // 發光三角形 NEE/MIS 清單
  atlasMaxSize: 4096, onStats?, onLost?,
});
```

- `fog`: `false` (default) disables it; an object (or `true` to use defaults) enables PT participating medium fog. `density` is the extinction σ_t (≥ 0, 1/m); fog only exists in world y ∈ [heightMin, heightMax] (`heightMin < heightMax`); `anisotropy` is the HG g ∈ (−1, 1); `albedo` is the 3-component [0,1] scattering albedo (`[0,0,0]` = pure absorption). Invalid values throw `PrismRT: fog...`. When enabled, `FrameParams.flags` bit4 and `misc`/`fogAlbedo` are packed; PT performs HG-phase NEE at free-flight scattering events, and `traceShadow` multiplies by the analytic transmittance; for sun disc / sky-escape semantics see AGENTS §7, §8.5.
- `bloom`: `false` or `{ enabled, threshold, strength }`; `threshold`/`strength` must be finite numbers ≥ 0, otherwise throw. BlitPass first extracts bright regions with `bloom.wgsl` and runs three separable Gaussian passes (spread 1/2/3), then composites as `src + bloom · strength` in `blit.wgsl` before applying exposure and tone mapping.
- `sky.clouds`: `false` or `{ enabled, coverage ∈ [0,1], density ≥ 0, scale > 0, speed }` (procedural FBM clouds inside `skyRadiance`; white-gray by day, warm orange-pink at sunset, dark blue-gray at night; casts no shadows); `sky.stars`: `false` or `{ enabled, intensity ≥ 0, density ≥ 0, twinkle ≥ 0 }` (a cellular-hash starfield visible only when the sun is below the horizon, twinkling with `camera.lens.z`). Invalid values throw `PrismRT: sky.clouds... / sky.stars...`; packed into `FrameParams.skyClouds @192`, `skyStars @208`. Shared by PT and hybrid.
- `flare`: `false` or `{ enabled, threshold ≥ 0, strength ≥ 0, arms ∈ 2..12 integer, length ∈ (0, 0.6], sharpness ≥ 0, halo ∈ [0,1], rotation, tint:[r,g,b] }`; BlitPass generates a half-resolution starburst flare after bloom via `flare.wgsl` (radial streaks + ring halo), composited in blit as `+ flare · strength` (`BlitParams.reserved0`). Invalid values throw `PrismRT: flare...`.
- `ibl` (M12): `false` (default) disables it; `true` uses defaults (`enabled: true, quality: 'medium', intensity: 1`); or an object `{ enabled, quality: 'low'|'medium'|'high', intensity ≥ 0 }`. Only effective in hybrid (ignored by PT); pre-filters GGX specular (multi-mip) and irradiance from the analytic sky with `ibl_prefilter.wgsl`, writes into `FrameParams.envParams @224` and sets `flags` bit6. Not recomputed when sky/lights are unchanged (`camera.time` is deliberately excluded from the signature, so IBL stays static). Invalid values throw `PrismRT: ibl...`. When disabled, hybrid uses the M11 analytic sky sampling legacy path.
- `Light` additionally supports `castShadow` (default `true`): decides whether the hybrid directional light (`sunLight` = first directional light, ordered as `lights[0]`) and spot lights draw shadow maps; up to 4 spot lights (assigned layers 0..3 in order).

### Methods and Properties

- `await init()`: acquires adapter/device, configures the canvas, generates the noise volume, creates the default 1×1 atlas (or uses one supplied via `setAtlases`), uploads the scene, and initializes the PT/Hybrid/Blit pipelines. WGSL compile errors are thrown formatted as `line:pos`.
- `start()` / `stop()`: `requestAnimationFrame` loop (`dt` capped at 0.1 s); each frame runs `onUpdate(dt, time)` (if set) → `renderFrame(dt)` in order. When `animateTime = true`, `time` increments automatically; otherwise you can set `renderer.time` yourself.
- `renderFrame(dt=1/60)`: uploads pending scene updates → auto-resize → detects light/camera changes (camera/exposure/light changes automatically reset PT accumulation; light or scene changes redraw shadows) → encodes passes → submits; asynchronously checks validation errors and stores them in `lastValidationError`.
- `setMode(mode)`, `setScene(scene)`, `setCamera(camera)`, `setAtlases({ albedo, normal, orm })` (may be a `TextureAtlas` or `null`), `markDirty()` (rebuilds scene buffers/BVH/atlas bindings), `resetAccumulation()`, `resize(w, h)`, `dispose()`.
- `addPassHook(stage, fn)` / `removePassHook(stage, fn)`: `stage ∈ beforePathtrace, afterPathtrace, beforeDenoise, afterDenoise, beforeBlit, afterBlit, beforeShadow, beforeHybrid, afterHybrid`; `fn({ device, encoder, renderer, frame })` may encode its own GPU commands (in the encoder created for the frame). Invalid stage throws.
- State: `initialized`, `lost`, `lastError`, `lastValidationError`, `time`, `animateTime`, `onUpdate`, `onStats`, `autoResize`, `stats`:
  `{ mode, frame, samples, width, height, canvasWidth, canvasHeight, triangles, instances, drawCalls, culled, materials, lights, emissiveTris, blasNodes, tlasNodes, spotShadowCount, frameTimeMs, fps }` (`culled` is > 0 only when hybrid frustum culling is active; `drawCalls` is the actual number of draws executed).
- `device.lost`: stops the loop, sets `renderer.lost = true`, calls `onLost(info)` (falls back to `console.error` when not provided); subsequent `renderFrame` calls throw directly.
- Changing the number of lights requires calling `markDirty()` (adding/removing lights directly without rebuilding throws a diagnostic message).
- Per-frame PT `frame.denoiseMix = blendSamples > 0 ? clamp(sampleIdx / blendSamples, 0, 1) : 0`: `blendSamples = 0` (default) always applies denoising; when set to a positive integer, after the sample count reaches `blendSamples` it smoothly fades back to the raw undenoised accumulation (for inspecting unbiased results after convergence).
- Auto sizing: with `autoResize`, dimensions are `canvas.clientWidth/Height` × `min(devicePixelRatio, maxPixelRatio)`; if the `canvas.width/height` attributes equal the CSS size (not scaled via CSS, attribute-driven), it stays 1:1 without upscaling. For high resolution, set the display size via CSS (e.g. `canvas { width: 100%; }`) and raise `maxPixelRatio`.

### Pipeline Summary
- `PathTracerPass`: `pathtrace` compute (8×8×1) + ping-pong `accumA/B` (reads/writes alternate by `sampleIndex` parity) + `denoiseA/B` + `gbufNormalDepth/gbufAlbedo`; À-Trous runs `iterations` times (step `1<<k`, with edge-stopping weights for normal/depth/albedo/block luminance variance). Supports medium fog (free-flight scattering events + HG-phase NEE, see AGENTS §7), power-weighted multi-light NEE (contribution multiplied by `totalPower / p_i`), `sunDiscRadiance` sun disc.
- `HybridPass`: directional light + up to 4 layers of spot perspective shadow maps (`depth32float`, separate shadow bind group to avoid read/write in the same pass) → optional SSAO (`vsDepth` depth preprocess → `hybrid_ao.wgsl` compute → `hybrid_composite.wgsl` after the main pass) → main pass (`rgba16float`, optional MSAA resolve; full-screen sky background with sun disc → opaque → transparent far-to-near by distance, glass/opacity blended with premultiplied alpha).
- `BlitPass`: shared `blit.wgsl` (AgX / Khronos Neutral, exposure, manual sRGB encoding, manual bilinear scaling) + optional `bloom.wgsl` (extract + three separable 9-tap Gaussian passes with spread 1/2/3, HDR composited before blit); PT source `rgba32float` (unfilterable layout), Hybrid source `rgba16float` (float layout).

---

## 13. Shader Assembly and Custom Procedural Contract

- Concatenation order: `common.wgsl → procedural.wgsl (custom snippets injected) → bsdf.wgsl → (PT only) bvh.wgsl → pathtrace.wgsl / hybrid.wgsl`; `denoise_atrous.wgsl`, `blit.wgsl`, `bloom.wgsl`, `hybrid_ao.wgsl`, `hybrid_composite.wgsl` only concatenate `common.wgsl + entry`.
- Custom procedural snippets (`registerProceduralTexture`) may reference: `noiseTex`, `noiseSampler`, `params`, and existing functions/types in `common.wgsl` and `procedural.wgsl`; helper functions are allowed, but the snippet must contain `fn prismProc_<name>(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample`.
- Coordinates: `p` is the world-space position, `n` is the world-space shading normal, `curv` is curvature, `seed` is the instance seed (`instMeta.w`). Returns `ProcSample(albedoMul, height, roughnessAdd, ao)`; `height` is used for micro-bump normal differencing.
- Bundled build: `dist/prismrt.js` escapes every `.wgsl` file item-by-item with `JSON.stringify()` into an `INLINED_SHADERS` lookup table and injects it into `globalThis.__PRISM_INLINE_SHADERS__`; `shader_loader.js` prefers the inlined strings and only in development mode (unbundled, no inline table; `// <prism-dev-fetch>` marker block) reads with `fetch(new URL('../shaders/<name>', import.meta.url))`.

---

## 14. Single-File HTML Standalone Mode

Packs PrismRT, all WGSL, and the scene code into a single HTML file with **zero external requests** (can be opened via `file://` by double-clicking or shared as one file):

```powershell
# 一次產生 dist/prismrt.js、空白範本與全部 examples 單檔 HTML
node scripts/bundle.mjs

# 僅產生 dist/prismrt.js（單檔 ESM；node scripts/build.mjs 為相容委派入口）
node scripts/bundle.mjs --lib-only

# 將任一引入 src/index.js 或 dist/prismrt.js 的頁面壓成單檔 HTML
node scripts/bundle.mjs --html examples/minimal.html --out dist/minimal.standalone.html
```

- Artifacts: `dist/prismrt-standalone-template.html` (blank template; copy it and only edit the `// === 在這裡撰寫你的 3D 場景 ===` block), `dist/minimal.standalone.html`, `dist/showcase_macro.standalone.html`, `dist/interior_skylight.standalone.html`.
- Bundler (`scripts/bundle.mjs`, pure Node built-in modules): traces static `import`/re-export from `src/index.js`, allocates modules in topological order (cyclic imports throw); the factory registry isolates scopes; `INLINED_SHADERS` inlines WGSL via `JSON.stringify()` (never by stuffing template strings).
- Single-file HTML structure: the engine IIFE attaches `globalThis.__PrismRT_Bundle` (all public exports) → the async IIFE in a classic `<script>` runs the scene (`const { ... } = globalThis.__PrismRT_Bundle;`), avoiding the `file://` restrictions on `import.meta.url`, top-level `await`, and module CORS.
- Safety and error prevention: before inlining, `</script` (case-insensitive) is escaped to `<\/script`; the output contains no external `<script src>`, `<link href>`, `fetch(`, ES `import`/`export`, `import.meta`, or `type="module"`; in single-file mode `loadOBJ`/`loadGLB` only allow `data:` URIs (external URLs are loudly rejected); if WebGPU is unavailable or initialization fails, the shell shows a Traditional Chinese message suggesting the latest Chrome / Edge / Firefox / Safari with WebGPU support, or opening via `http://localhost` (`src/` itself remains UI-free). The output self-scans and validates the syntax of every `<script>` block with `vm.Script`, throwing on any violation.
- General bundling restrictions: module scripts only support named imports from `src/index.js` or `dist/prismrt.js` (including `as` aliases); local `<link rel="stylesheet">` is inlined as `<style>`; external URL stylesheets, external `<script src>`, `fetch(`, non-PrismRT imports, non-existent exports, and `import.meta` all throw loudly.

---

## 15. Build and Tests

- `node tests/verify_core.mjs`: CPU contract tests (including the `src/` zero-UI scan, single-file HTML scan and `vm.Script` syntax validation, generic `--html` bundling and loud failures).
- `node tests/verify_m13.mjs`: M13 glTF/collision contract tests; `node tests/verify_m14.mjs`: M14 LOD/toolchain contract tests.
- `node scripts/benchmark.mjs` (or `npm run benchmark`): CPU-side performance benchmarks (BVH build, geometry generation, atlas packing, import parsing), runnable on Node with zero npm dependencies.
- `npm run visual:baseline` / `npm run visual:compare` (M14, `scripts/visual_regression.mjs`): requires Playwright + Chrome; when not installed in the environment, prints installation hints without auto-installing. compare supports `--tolerance` and `--update`.
- `.github/workflows/ci.yml`: Node 22 runs `verify_core` / `verify_m13` / `verify_m14`, bundle verification, and benchmarks, with no external service dependencies.
- `node scripts/bundle.mjs`: produces `dist/prismrt.js`, `dist/prismrt-standalone-template.html`, and `dist/*.standalone.html` (see §14).
- `node scripts/build.mjs`: compatibility entry point (delegates to `scripts/bundle.mjs --lib-only`), outputs `dist/prismrt.js` (single-file ESM; the factory registry isolates module scopes, entry named exports are flattened into `export const`), and verifies automatically via `import`.
- `node tests/verify_gpu.html` (browser): GPU numerical readback tests.
- `scripts/serve.mjs`: 127.0.0.1:8765 static server (`.js/.mjs/.wgsl/.glb/.obj/.mtl/.html/.css/.json/.png/.jpg/.webp`).

## 16. TypeScript Types

- `types/prismrt.d.ts` declares all named exports of `src/index.js` (including `PrismRT` static registration functions and the options interfaces).
- `package.json`: `"types": "types/prismrt.d.ts"`, `"exports": { ".": { "types": "./types/prismrt.d.ts", "default": "./src/index.js" } }`.
- No compilation needed: you can directly `import { PrismRT, Vec3, loadGLB } from 'prismrt'` (or a relative path to `src/index.js`) in a TypeScript project; `verify_core` checks that every exported name appears in the d.ts. Maintained manually; update it in sync whenever a public export is added.


---

## M15–M20 增補 / Addendum (M15–M20)

### 中文摘要
- **M15 發光體（`InstancedMesh`）**：`_uploadScene` 以每實例世界矩陣展開 InstancedMesh 的發光三角形入 `emissiveTris`（CDF + MIS），受 `MAX_EMISSIVE_TRIS = 65536` 限制；`emissiveSampling:false` 停用。
- **M16 HDRI**：`parseHDR(input) -> { width, height, data: Float32Array, exposure }`（Radiance `.hdr` RGBE；新式 RLE / 舊式 1,1,1,E / 平坦 / ±Y±X 翻轉）；`loadHDR(source)`（URL/data URI/位元組/已解析）；`floatToHalf(v)`；`hdrToRGBA16F(hdr) -> Uint16Array`。選項 `sky.hdri = url | { url } | parsedHDR`（未指定 `sky.intensity` 時預設 1.0）；設後 `skyRadiance` 改取 HDRI（PT 天空／hybrid 天空／IBL 預濾波），不再加解析太陽盤面。
- **M17 異質霧**：`fog.noise = false | true | { amount ∈ [0,1] (預設 0.6), scale > 0 (預設 0.15) }`（僅 PT）。
- **M18 Temporal reprojection**：選項 `temporalReprojection: true`（布林，預設 true）；`resetAccumulation()` 觸發 history 失效。
- **M19 TextureAtlas 自動降採樣**：`new TextureAtlas({ maxSize, padding, name, autoDownsample = true })`；超限單張貼圖逐級 2×2 box 降採樣；`autoDownsample:false` 恢復舊 throw；tile 另有 `sourceWidth/sourceHeight`。
- **M20 貼圖雙模式**：`resolveAssetURL(src)`、`loadImagePixels(source, { mimeType }) -> Promise<{ width, height, data: Uint8Array }>`、`loadTextureInto(atlas, key, source, options)`；`bundle.mjs --html` 會把本地圖片字串字面量內聯為 `globalThis.__PRISM_INLINE_ASSETS__` 並注入頁面。

### English Summary
- **M15 emissive instancing**: `_uploadScene` expands emissive triangles of `InstancedMesh` per instance world matrix into `emissiveTris` (NEE CDF + MIS); `MAX_EMISSIVE_TRIS = 65536` cap; `emissiveSampling:false` disables.
- **M16 HDRI**: `parseHDR(input) -> { width, height, data: Float32Array, exposure }` (Radiance `.hdr` RGBE; new RLE / old 1,1,1,E / flat / ±Y±X orientation); `loadHDR(source)` (URL/data URI/bytes/parsed); `floatToHalf(v)`; `hdrToRGBA16F(hdr) -> Uint16Array`. Option `sky.hdri = url | { url } | parsedHDR` (`sky.intensity` defaults to 1.0 when unspecified); when set, `skyRadiance` samples the HDRI instead (PT sky, hybrid sky, IBL prefilter) and the analytic sun disc is skipped.
- **M17 heterogeneous fog**: `fog.noise = false | true | { amount in [0,1] (default 0.6), scale > 0 (default 0.15) }` (PT only).
- **M18 temporal reprojection**: option `temporalReprojection: true` (boolean, default true); `resetAccumulation()` invalidates history.
- **M19 TextureAtlas auto-downsampling**: `new TextureAtlas({ maxSize, padding, name, autoDownsample = true })`; oversized tiles are repeatedly box-downsampled 2×2; `autoDownsample:false` restores the old throw; tiles also expose `sourceWidth/sourceHeight`.
- **M20 dual-mode textures**: `resolveAssetURL(src)`, `loadImagePixels(source, { mimeType }) -> Promise<{ width, height, data: Uint8Array }>`, `loadTextureInto(atlas, key, source, options)`; `bundle.mjs --html` inlines local image string literals into `globalThis.__PRISM_INLINE_ASSETS__` injected into the page.

---

## M21–M24 增補 / Addendum (M21–M24)

### M21 大規模光源 / Large Light System
- 中文：`MAX_LIGHTS` 提升至 256。CPU `_packLightData` 計算按功率歸一化之前綴和 CDF 並寫入每盞燈 `params.z`（取代原未使用的 sourceRadius）；`pathtrace.wgsl` 新增 `LightPick` + `pickAnalyticLight(u)` 二分選燈（≤10 次迭代），選中權重 = `1 / (cdf 差)`；`sampleAnalyticLights` 與 `neeFogLights` 均由 O(n) 掃描改 O(log n)；hybrid 光源迴圈移除 64 上限。
- English: `MAX_LIGHTS` raised to 256. CPU `_packLightData` builds a power-normalized prefix-sum CDF stored in each light's `params.z` (replaces unused sourceRadius); `pathtrace.wgsl` adds `LightPick` + `pickAnalyticLight(u)` binary search (≤10 iterations), weight = `1 / cdfDiff`; `sampleAnalyticLights` and `neeFogLights` switch from O(n) scan to O(log n); hybrid light loop drops the 64 cap.

### M22 平滑幾何 / Catmull-Clark Subdivision
- 中文：`subdivideCatmullClark(geometry, { level ∈ [0,4] })`（`geometry.js`、index 匯出）；三角網格每面 → 3 個四邊形（6 三角）；內點公式 `(F + 2R + (n−3)P)/n`、邊界頂點 `0.75P + 0.125(n1+n2)`、邊界邊中點；UV 線性插值；回傳新 Geometry 並 `ensureAttributes()` 補 normals/tangents/curvature。
- English: `subdivideCatmullClark(geometry, { level in [0,4] })` (`geometry.js`, exported from index); each triangle → 3 quads (6 triangles); interior `(F + 2R + (n−3)P)/n`, boundary vertex `0.75P + 0.125(n1+n2)`, boundary edge midpoint; linear UV interpolation; returns a new Geometry with `ensureAttributes()` filling normals/tangents/curvature.

### M23 高品質採樣 / Blue Noise Dither Tile
- 中文：`generateBlueNoiseTile(size=32, seed)`（Ulichney void-and-cluster：relax → 移除排名 → 加入排名；可平鋪高斯核；8-bit）；`generateBlueNoiseRGBA(size, seed)` 4 通道；`blue_noise.js` 匯出；`size` 需為 [4,128] 之 2 的次方。
- English: `generateBlueNoiseTile(size=32, seed)` (Ulichney void-and-cluster: relax → removal ranks → insertion ranks; toroidal Gaussian kernel; 8-bit); `generateBlueNoiseRGBA(size, seed)` 4 channels; exported from `blue_noise.js`; `size` must be a power of two in [4,128].

### M24 真水體 / FFT Ocean Wave Field
- 中文：`createOceanWaveField({ resolution=64, worldSize=20, windSpeed=8, windDirection=0, time=0, gravity=9.81, seed=1337 })`（`water.js` 匯出）：Phillips 波譜 + Box–Muller 高斯振幅 + 色散 ω=√(g|k|) 時間演化 + 2D 逆 FFT（radix-2）；回傳 `{ resolution, height: Float32Array, min, max }`，零均值可平鋪。**限制**：未包含 choppiness 水平位移、未接入 GPU 水材質取樣、未實作焦散（caustics）；現有 GPU 水面仍用 `waterRippleNormal`。
- English: `createOceanWaveField({ resolution=64, worldSize=20, windSpeed=8, windDirection=0, time=0, gravity=9.81, seed=1337 })` (exported from `water.js`): Phillips spectrum + Box–Muller Gaussian amplitudes + dispersion ω=√(g|k|) time evolution + 2D inverse FFT (radix-2); returns `{ resolution, height: Float32Array, min, max }`, zero-mean and tileable. **Limitations**: no choppiness displacement, not yet bound to the GPU water shading, no caustics; the existing GPU water still uses `waterRippleNormal`.

> 尚未完成 / Not yet implemented: GPU 體積雲 ray marching（目前仍是 `skyCloudsLayer` 解析疊加）/ GPU volumetric cloud ray marching (current clouds are still the analytic `skyCloudsLayer`).
