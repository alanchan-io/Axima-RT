# AGENTS.md — PrismRT 引擎契約（所有修改必須同步更新本文件）

> 本文件是 PrismRT 的唯一事實來源（contract）。任何 struct byte layout、binding 編號、材質語意、Atlas 規則、API 命名變更，必須**先改本文件再改程式**，並讓 `tests/verify_core.mjs` 通過。

## 1. 專案定位與邊界

PrismRT 是零依賴、零 UI 的純 ES Modules WebGPU 3D 渲染函式庫，提供兩種模式：

- `pathtrace`（預設）：Compute Shader 漸進累積路徑追蹤（Uber BSDF、NEE + MIS、G-Buffer、À-Trous 降噪、物理天空、薄透鏡景深）+ `blit` 色調映射。
- `hybrid`：GPU Instancing 光柵模式（PCF 陰影貼圖、共用同一份材質/程序化/BxDF 著色函式）+ 同一 `blit` 色調映射。

### 零 UI 邊界（嚴格）
- `src/` 內**禁止**建立任何 DOM 元素、控制面板、按鈕、CSS、`document.body`／`document.createElement`／`innerHTML`／`alert`。
- `src/renderer/renderer.js` 只可操作「傳入的 canvas」與 `navigator.gpu`、`requestAnimationFrame`。
- `src/core/controls.js` 只可在傳入的 canvas 上註冊 pointer/wheel 事件，以及 `window` 的 keydown/keyup 事件；必須提供 `dispose()` 完整移除。
- 其餘 `src/**` 檔案禁止觸碰 `window`／`document`／`navigator`（`glb_loader.js` 的預設影像解碼器只能在函式內、且以 `typeof createImageBitmap !== 'undefined'` 防護）。
- 範例（`examples/`）負責任何鍵盤快捷鍵與文字提示，不屬於函式庫。

### 外部依賴
- 不使用 Three.js、Babylon.js、gl-matrix、CDN、任何 runtime npm 套件；`package.json` 的 dependencies 必須為空。
- Node 只用於開發伺服器、打包腳本（純 Node 內建模組）與 CPU 契約測試。

## 2. 目錄與檔案職責

```
AGENTS.md / API.md / README.md / package.json
scripts/serve.mjs        零依賴靜態伺服器（127.0.0.1:8765）
scripts/bundle.mjs       零依賴打包工具：dist/prismrt.js（單檔 ESM）、dist/prismrt-standalone-template.html（空白單檔模板）、dist/*.standalone.html（examples 單檔 HTML）、--html <in> --out <out> 通用單檔 HTML
scripts/build.mjs        相容入口（委派 scripts/bundle.mjs --lib-only）
src/index.js             唯一公開入口，具名匯出所有公開 API
src/core/math.js         Vec2/Vec3/Vec4/Quat/Mat4/AABB/Ray/PRNG/computeTangents/computeNormals/computeCurvature
src/core/scene.js        Object3D/Group/Mesh/InstancedMesh/Light/Camera/Scene/attachToSocket
src/core/geometry.js     Geometry 類別、全部程序化幾何生成器、幾何登錄表、散佈/間距/貼地工具
src/core/material.js     Material 類別、Preset 登錄、ProceduralTexture 登錄、材質 GPU 打包
src/core/texture_atlas.js TextureAtlas（RGBA8 Shelf-Packed）
src/core/bvh.js          CPU BVH（SAH）與 TLAS，節點格式與 GPU 相同
src/core/gpu_buffer.js   所有 GPU stride/offset 常數、BufferWriter、GPU buffer 生命週期工具
src/core/procedural_noise.js  可平鋪 3D 噪聲體積（RGBA8）生成
src/core/controls.js     OrbitControls
src/core/animation.js    AnimationClip / AnimationMixer（keyframe 動畫：translation/rotation/scale/weights，LINEAR/STEP/CUBICSPLINE）
src/core/skinning.js     Bone / SkinnedMesh（CPU LBS）/ applyMorphTargets（morph target）
src/core/raycaster.js    Raycaster（CPU 射線拾取，BVH 快取，支援 Mesh/InstancedMesh/SkinnedMesh/Group 遞迴）
src/core/frustum.js      Frustum（6 平面視錐體剔除測試）
types/prismrt.d.ts       TypeScript 型別宣告（涵蓋 src/index.js 全部具名匯出）
src/builders/arch_builder.js / hard_surface_builder.js / botany_builder.js / env_builder.js
src/builders/east_asian_builder.js / city_builder.js / landscape_builder.js  （M11：五重塔/寺廟/鳥居/拱橋/石燈籠；格構塔/樓宇/路燈；山體）
src/importers/obj_loader.js / glb_loader.js
src/exporters/glb_exporter.js  exportGLB（場景 → GLB 2.0）
src/shaders/common.wgsl / procedural.wgsl / bsdf.wgsl / bvh.wgsl / pathtrace.wgsl / denoise_atrous.wgsl / blit.wgsl / bloom.wgsl / flare.wgsl / ibl_prefilter.wgsl / hybrid.wgsl / hybrid_ao.wgsl / hybrid_composite.wgsl
src/renderer/renderer.js       PrismRT 主類別（device、swapchain、場景上傳、雙模式切換、hooks、dispose）
src/renderer/shader_loader.js  WGSL 匯入解析、拼接、自訂程序化片段注入
src/renderer/path_tracer.js    PT compute、累積 ping-pong、降噪鏈、BlitPass
src/renderer/realtime_hybrid.js 陰影貼圖、HDR 前向光柵管線、透明混合
src/shaders/common.wgsl / procedural.wgsl / bsdf.wgsl / bvh.wgsl / pathtrace.wgsl / denoise_atrous.wgsl / blit.wgsl / bloom.wgsl / hybrid.wgsl / hybrid_ao.wgsl / hybrid_composite.wgsl
examples/minimal.html / showcase_macro.html / interior_skylight.html
tests/verify_core.mjs     Node CPU 契約測試
tests/verify_gpu.html     瀏覽器 GPU 契約測試（編譯全部 WGSL、小圖回讀、數值斷言）
tests/webgpu_probe.html   WebGPU 能力探測（診斷用）
```

## 3. 全域慣例

- 座標系：右手系、Y 軸向上、+X 向右、相機看向 -Z（與 glTF / three.js 相同）。
- 單位：公尺。角度：`Camera.fov`、`Light.angle` 為**度（degrees）**；`math.js` 三角函式與 `anisotropyRotation` 為**弧度**。`Mat4.perspective` 內部用弧度。
- 矩陣：`Mat4.elements` 為 column-major `Float32Array(16)`，與 WGSL `mat4x4f` 記憶體排列一致。
- 顏色：Material 的 `color` 參數接受 sRGB hex（`0xRRGGBB`）；內部 `baseColor` 等欄位一律為 **linear RGB**。
- 所有 CPU TypedArray 幾何資料以小端序（Windows/WebGPU 標準）打包。
- 匯入風格（打包器限制）：只用單行具名匯入 `import { a, b as c } from './rel.js';`；只用 `export function/class/const/let` 或單行 `export { a, b as c };`、`export { a } from './x.js';`、`export * from './x.js';`；**禁止 default export、禁止 `import * as`**。相對路徑以 `.js` 結尾。
- 匯出符號不得在模組頂層執行任何 DOM/GPU 存取（Node 必須能安全 `import`）。
- 錯誤要大聲：不允許空 `catch {}`、靜默跳過、佔位 stub。參數非法要 `throw new Error('PrismRT: ...')`。
- 註解精簡，必要時使用繁體中文；識別碼與技術名詞用英文。

## 4. GPU Struct Byte Layout（與 `gpu_buffer.js` 常數逐一對應，測試會斷言）

WGSL 儲存緩衝區元素對齊皆為 16 bytes。以下 offset 單位為 byte。

### 4.1 Vertex（stride 64）
| offset | 欄位 | 型別 | 說明 |
|---|---|---|---|
| 0 | pos | vec4f | xyz 位置，w = 1 |
| 16 | normal | vec4f | xyz 平滑法線，w = curvature（+凸 −凹，[-1,1]） |
| 32 | tangent | vec4f | xyz 切線，w = handedness（±1） |
| 48 | uv | vec4f | u, v, 0, 0 |

### 4.2 BVHNode（size 32；u32 與 f32 共用記憶體）
| offset | 欄位 | 說明 |
|---|---|---|
| 0 | bmin.xyz (f32×3) | AABB 最小點 |
| 12 | leftFirst (u32) | 內部節點：左子索引（右子 = 左+1）；葉節點：BLAS → 全域三角形索引起始；TLAS → 全域 instance 索引起始 |
| 16 | bmax.xyz (f32×3) | AABB 最大點 |
| 28 | count (u32) | 內部節點 = 0；葉節點 = 圖元數（>0） |

### 4.3 Instance（stride 128，8×vec4）
| offset | 欄位 | 說明 |
|---|---|---|
| 0 | l2w0 | local→world 第 0 列：m00 m01 m02 tx |
| 16 | l2w1 | 第 1 列：m10 m11 m12 ty |
| 32 | l2w2 | 第 2 列：m20 m21 m22 tz |
| 48 | w2l0 | world→local 反矩陣第 0 列 |
| 64 | w2l1 | 第 1 列 |
| 80 | w2l2 | 第 2 列 |
| 96 | instMeta (vec4u)（WGSL 保留字 `meta` 禁用） | x = materialId；y = blasRootNode（全域節點索引）；z = flags（bit0 windAffected、bit1 waterSurface、bit2 emissiveListed（`INSTANCE_FLAG.EMISSIVE_LISTED`，發光網格列入 EmissiveTri 清單，供非相機射線 MIS 權重））；w = seed |
| 112 | spare (vec4f) | 保留為 0 |

法線轉換契約：`worldNormal = normalize( n.x·w2l0.xyz + n.y·w2l1.xyz + n.z·w2l2.xyz )`（= (M⁻¹)ᵀ n；因 `w2l0..2` 存的是反矩陣的「列」，故以 n 的分量對三列做線性組合，等價於 Wᵀ·n；不可寫成 `dot(w2l0.xyz, n)`，那會得到 W·n 而把旋轉實例的法線反向）；`worldTangent = normalize(L³ˣ³ · t_local)`（取 l2w 列的線性組合），手性乘 `sign(det(L³ˣ³))`。

### 4.4 Material（stride 320，20×vec4；最後兩個 vec4 為混合 u32/f32）
| offset | 欄位 | 說明 |
|---|---|---|
| 0 | baseColor.rgb, opacity | linear rgb；opacity 保留（目前一律 1） |
| 16 | emissive.rgb, emissiveStrength | linear 發光色 × 倍率 |
| 32 | attenuationColor.rgb, attenuationDistance | Beer-Lambert 吸收；distance ≤ 0 → 無吸收 |
| 48 | sheenColor.rgb, sheenRoughness | 絲絨層 |
| 64 | subsurfaceColor.rgb, subsurface | 0..1 SSS 近似權重 |
| 80 | metallic, roughness, ior, normalScale | roughness 為 perceptual [0,1]，α = roughness² |
| 96 | clearcoat, clearcoatRoughness, sheen, transmission | 各 0..1 |
| 112 | anisotropy, anisotropyRotation(rad), thickness(m), dispersion | thickness>0 → 薄片玻璃（單面）；=0 → 實體介面追蹤 |
| 128 | microBump, proceduralScale, proceduralDetail, proceduralStrength | 微凹凸高度倍率、3D 紋理尺度（1/m）、細節倍率、強度 |
| 144 | cavity, edgeWear, edgeWearWidth(m), bottomWet | 舊化：縫隙髒污、稜角磨損、磨損寬度、底部潮濕 |
| 160 | wetHeight(m, world Y), scratches, dirt, translucency | 濕潤高度、刮痕、髒污、薄片透射權重 |
| 176 | albedoRect (u0,v0,u1,v1) | Atlas 正規化 UV（v 向下，與 textureLoad 座標一致） |
| 192 | normalRect | 同上 |
| 208 | ormRect | R=AO、G=roughness、B=metallic |
| 224 | emissiveRect | 同上 |
| 240 | uvScale.x, uvScale.y, uvOffset.x, uvOffset.y | 貼圖座標變換 |
| 256 | translucencyColor.rgb, roughnessVariation | 透射色、粗糙度擾動 |
| 272 | proceduralId(u32), texFlags(u32), flags(u32), seed(u32) | texFlags：bit0 albedo、bit1 normal、bit2 orm、bit3 emissive；bit4..7 為各自 tile（repeat）旗標。flags：bit0 doubleSided。 |
| 288 | reserved0 (vec4f) | 0 |
| 304 | reserved1 (vec4f) | 0 |

### 4.5 Light（stride 64）
| offset | 欄位 | 說明 |
|---|---|---|
| 0 | position.xyz, type | type：0=directional、1=point、2=spot |
| 16 | direction.xyz, range | direction 為**光行進方向**（單位向量）；range ≤ 0 表示無限 |
| 32 | color.rgb（已乘 intensity）, shadowLayer | directional：地表入射輻照度權重；point/spot：強度。`shadowLayer`（float）：hybrid spot 陰影貼圖層索引（0..3；-1 = 無陰影）；point/directional 為 -1，PT 忽略此欄。 |
| 48 | cosOuter, cosInner, sourceRadius, enabled | spot：cosOuter=cos(angle)、cosInner=cos(angle·(1−penumbra))；sourceRadius 保留給柔化（0=硬） |

衰減契約：directional 無衰減；point `E = color / max(d², 1e-4)`；spot 再乘 `smoothstep(cosOuter, cosInner, cosθ)`（cosOuter < cosInner）。

### 4.6 EmissiveTri（stride 64，4×vec4；世界空間，供 NEE）
| offset | 欄位 |
|---|---|
| 0 | p0.xyz, area |
| 16 | p1.xyz, cdf（累積選取機率，最後一個 = 1） |
| 32 | p2.xyz, pad |
| 48 | emission.rgb（linear × strength）, pad |

### 4.7 CameraUBO（uniform，128 bytes）
| offset | 欄位 | 說明 |
|---|---|---|
| 0 | camPos.xyz, tanHalfFovY | fovY 為垂直視角 |
| 16 | camRight.xyz, aspect | |
| 32 | camUp.xyz, near | |
| 48 | camForward.xyz, far | 單位向量，視線方向 |
| 64 | apertureRadius, focusDistance, time, pad | 孔徑半徑(m)、對焦距離(m)、動畫時間(s) |
| 80 | internalWidth, internalHeight, 1/internalWidth, 1/internalHeight | 內部渲染解析度（可 < canvas） |
| 96 | reserved (0,0,0,0) | |
| 112 | reserved (0,0,0,0) | |

### 4.8 FrameParams（uniform，256 bytes，16×vec4）
| offset | 欄位 | 說明 |
|---|---|---|
| 0 | info (vec4u)：sampleIndex, maxBounces, lightCount, emissiveCount | sampleIndex 從 0 起算 |
| 16 | flags (vec4u)：flags, seed, rrStartBounce, pad | flags：bit0 windEnabled、bit1 skyEnabled、bit2 emissiveNEE、bit3 waterEnabled、bit4 fogEnabled（§7 介質霧）、bit5 sunShadowEnabled（hybrid 方向光陰影貼圖有效；關閉時 `sampleSunShadow` 回傳 1）、bit6 iblEnabled（M12 hybrid 真 IBL；PT 不套用） |
| 32 | clamp (vec4f)：clampIndirect, clampRadiance, rrFactor, pad | ≤0 表示停用 |
| 48 | skySun (vec4f)：sunDirToSun.xyz, sunAngularRadiusDeg | 指向太陽的單位向量 |
| 64 | skyParams (vec4f)：rayleigh, mie, mieG, intensity | |
| 80 | skyGround (vec4f)：groundColor.rgb, horizonBlend | 地平線以下近似地面反照色 |
| 96 | wind (vec4f)：strength(m), speed, turbulence, pad | |
| 112 | water (vec4f)：rippleScale, rippleStrength, time, pad | |
| 128 | viewport (vec4f)：internalW, internalH, canvasW, canvasH | |
| 144 | emissive (vec4f)：totalArea, selectionProb, pad, pad | selectionProb = 每條路徑選擇發光體 NEE 的機率 |
| 160 | misc (vec4f)：fogDensity, fogHeightMin, fogHeightMax, fogAnisotropy | 均勻介質霧（水平 slab y∈[heightMin, heightMax]，σ_t = fogDensity；anisotropy = HG g）；未啟用時為 0 |
| 176 | fogAlbedo (vec4f)：fogAlbedoColor.rgb, pad | 介質散射 albedo（ω ∈ [0,1]³；0 = 純吸收） |
| 192 | skyClouds (vec4f)：coverage, density, scale, speed | 程序化雲層（`skyRadiance`；coverage ≤ 0 停用；speed 與 `camera.lens.z` 相乘） |
| 208 | skyStars (vec4f)：intensity, density, twinkle, pad | 星空（intensity ≤ 0 停用；僅太陽低於地平線時可見） |
| 224 | envParams (vec4f)：faceSize, mipCount, intensity, pad | M12 IBL：預濾波 cubemap 單面尺寸、mip 數、強度（hybrid 用） |
| 240 | reserved3 (vec4f) | 0 |

### 4.9 ShadowUBO（uniform，64 bytes）
| offset | 欄位 |
|---|---|
| 0 | right.xyz, halfExtent（正交投影半寬） |
| 16 | up.xyz, pad |
| 32 | lightDir.xyz（行進方向）, near |
| 48 | origin.xyz（場景中心）, far |

正交投影：`cx = dot(p−origin, right)/halfExtent`；`cy = dot(p−origin, up)/halfExtent`；`depth = (dot(p−origin, lightDir) − near)/(far − near)`；WebGPU clip：`(cx, cy, depth, 1)`，depth ∈ [0,1]（越小越近）。

### 4.10 DenoiseParams（uniform，64 bytes）
| offset | 欄位 |
|---|---|
| 0 | info (vec4u)：iteration(0 起), iterationCount, stepSize, pad |
| 16 | res (vec4f)：width, height, 1/width, 1/height |
| 32 | sigmas (vec4f)：sigmaNormal(指數), sigmaDepth(相對), sigmaAlbedo(亮度差), pad |
| 48 | mix (vec4f)：finalMix(0=全濾波, 1=全原始), pad×3 |

### 4.11 BlitParams（uniform，64 bytes）
| offset | 欄位 |
|---|---|
| 0 | resolution (vec4f)：srcW, srcH, dstW, dstH |
| 16 | output (vec4f)：exposure(線性倍率，已含 EV), tonemapMode(0=AgX, 1=Khronos Neutral), bloomStrength(0=停用), pad |
| 32 | reserved0 (vec4f)：flareStrength(0=停用), flareW, flareH, pad | flare 合成（見 §5.9）；未啟用時全 0 |
| 48 | reserved1 (0,0,0,0) | |

### 4.12 SSAOParams（uniform，64 bytes）
| offset | 欄位 |
|---|---|
| 0 | res (vec4f)：width, height, 1/width, 1/height |
| 16 | params (vec4f)：radius(m), bias(相對深度), power(衰減指數), intensity(合成強度 0..1) |
| 32 | reserved (0,0,0,0) |
| 48 | reserved (0,0,0,0) |

### 4.13 SpotShadowUBO（uniform，256 bytes，4×mat4x4f）與 SpotLayerUBO（uniform，16 bytes）
`SpotShadowUBO { m0, m1, m2, m3: mat4x4f }`（256 bytes，矩陣依 `Light.color.w` = shadowLayer 0..3 索引；每矩陣為 spot 光源的 `projection(2·angle, aspect=1, near, far) × lookAt(lightPos, lightPos + dir)`，WebGPU clip z ∈ [0,1]；shader 以 helper `select` 依層索引取用）。
`SpotLayerUBO { layer: vec4u }`（16 bytes，x = 當前陰影 pass 層索引；每個 spot 陰影 pass 綁定對應的 16-byte uniform 緩衝，`vsSpotShadow` 以 `spotLayer.layer.x` 選矩陣）。

### 4.14 BloomParams（uniform，64 bytes）
| offset | 欄位 | 說明 |
|---|---|---|
| 0 | res (vec4f)：srcW, srcH, dstW, dstH | 來源與目標解析度 |
| 16 | params (vec4f)：mode, threshold, spread, pad | mode：0=extract+下採樣（亮部擷取）、1=水平 blur、2=垂直 blur；threshold 為 HDR 亮度門檻；spread 為 blur 取樣步距倍率 |
| 32 | reserved (0,0,0,0) | |
| 48 | reserved (0,0,0,0) | |

### 4.15 BloomParams 結構（`common.wgsl`）
`struct BloomParams { res: vec4f, params: vec4f, reserved0: vec4f, reserved1: vec4f };`（64 bytes）。

### 4.16 FlareParams（uniform，64 bytes）
| offset | 欄位 | 說明 |
|---|---|---|
| 0 | res (vec4f)：srcW, srcH, dstW, dstH | 來源（HDR，可 rgba32float/rgba16float）與目標（半解析度 `max(1, floor(src/2))`）解析度 |
| 16 | params (vec4f)：threshold, length, sharpness, halo | 亮度門檻；星芒長度（相對於 max(dstW,dstH) 的比例 0..0.6）；衰減銳度（越大越短越快衰減）；環形光暈強度 0..1 |
| 32 | dir (vec4f)：rotation(rad), arms, pad, pad | 星芒旋轉角；星芒臂數（2..12 偶數，預設 6） |
| 48 | color (vec4f)：tint.rgb, pad | 星芒染色（線性 rgb） |

### 4.15b FlareParams 結構（`common.wgsl`）
`struct FlareParams { res: vec4f, params: vec4f, dir: vec4f, color: vec4f };`（64 bytes）。

## 5. WGSL 組裝、Binding 與全域符號契約

- WGSL 無 include：`shader_loader.js` 以固定順序**拼接**：`common.wgsl` →（自訂程序化片段注入處）→ `procedural.wgsl` → `bsdf.wgsl` →（PT 才加）`bvh.wgsl` → entry 檔（`pathtrace.wgsl` / `hybrid.wgsl`）；IBL entry 為 `common.wgsl` + `procedural.wgsl` + `bsdf.wgsl` + `ibl_prefilter.wgsl`（bsdf 提供 `skyRadiance`）。`denoise_atrous.wgsl`、`blit.wgsl`、`bloom.wgsl`、`flare.wgsl`、`hybrid_ao.wgsl`、`hybrid_composite.wgsl` 只拼接 `common.wgsl` + entry。`common.wgsl` 內不得引用 `camera`／`params` 等 entry 全域（`skyRadiance` 位於 `bsdf.wgsl`、`cameraRay` 位於 `pathtrace.wgsl`）。
- WGSL 模組層級宣告順序無關；共用函式（`common/procedural/bsdf.wgsl`）只能引用下列**同名全域**（由各 entry 檔以各自的 binding 編號宣告）：
  `camera: CameraUBO`、`params: FrameParams`、`materials: array<Material>`、`lights: array<Light>`、`atlasAlbedo/atlasNormal/atlasOrm: texture_2d<f32>`、`noiseTex: texture_3d<f32>`、`noiseSampler: sampler`。
- 僅 `bvh.wgsl` 可引用：`vertices: array<Vertex>`、`triIndices: array<u32>`、`blasNodes: array<BVHNode>`、`tlasNodes: array<BVHNode>`、`instances: array<Instance>`、`emissiveTris: array<EmissiveTri>`。
- 全部結構定義（Vertex、BVHNode、Instance、Material、Light、EmissiveTri、CameraUBO、FrameParams、ShadowUBO、DenoiseParams、BlitParams、SpotShadowUBO、SpotLayerUBO、SSAOParams、BloomParams、FlareParams、Surface、ProcSample、HitInfo、Rng）集中在 `common.wgsl`。

### 5.1 pathtrace.wgsl（compute，workgroup 8×8×1，entry `main`）
| binding | 宣告 |
|---|---|
| 0 | `var<uniform> camera: CameraUBO` |
| 1 | `var<uniform> params: FrameParams` |
| 2 | `var<storage, read> vertices: array<Vertex>` |
| 3 | `var<storage, read> triIndices: array<u32>` |
| 4 | `var<storage, read> blasNodes: array<BVHNode>` |
| 5 | `var<storage, read> tlasNodes: array<BVHNode>` |
| 6 | `var<storage, read> instances: array<Instance>` |
| 7 | `var<storage, read> materials: array<Material>` |
| 8 | `var<storage, read> lights: array<Light>` |
| 9 | `var<storage, read> emissiveTris: array<EmissiveTri>` |
| 10 | `var accumPrev: texture_2d<f32>`（上一幀累積，textureLoad 讀取） |
| 11 | `var atlasAlbedo: texture_2d<f32>` |
| 12 | `var atlasNormal: texture_2d<f32>` |
| 13 | `var atlasOrm: texture_2d<f32>` |
| 14 | `var noiseTex: texture_3d<f32>` |
| 15 | `var noiseSampler: sampler` |
| 16 | `var accumOut: texture_storage_2d<rgba32float, write>` |
| 17 | `var gbufNormalDepth: texture_storage_2d<rgba32float, write>` |
| 18 | `var gbufAlbedo: texture_storage_2d<rgba32float, write>` |

G-Buffer 輸出：`gbufNormalDepth = (N世界.x, N世界.y, N世界.z, 線性深度)`（線性深度 = 命中距離 × dot(rayDir, camForward)，天空 = 1e6；N 為降噪導引法線 `Surface.guideN`：geomN 經 normal map 後、未套 microBump／水面波紋，且面向相機側，避免高頻微凹凸阻斷 À-Trous 邊緣停止權重）；`gbufAlbedo = (最終 albedo.rgb, roughness)`（天空時 albedo = 天空輻射色、roughness = 1）。G-Buffer 為唯寫 storage texture，每個樣本直接覆寫（最新樣本值）；天空/未命中像素深度為 1e6、albedo 為天空色、roughness 為 1。

### 5.2 hybrid.wgsl（entry：`vsShadow`、`vsSpotShadow`、`vsDepth`、`vsMain`、`fsMain`、`vsSky`、`fsSky`；`vsSky/fsSky` 為不寫深度的全螢幕天空背景，於主 pass 最先繪製）
| binding | 宣告 |
|---|---|
| 0 | `var<uniform> camera: CameraUBO` |
| 1 | `var<uniform> params: FrameParams` |
| 2 | `var<storage, read> materials: array<Material>` |
| 3 | `var<storage, read> lights: array<Light>` |
| 4 | `var atlasAlbedo: texture_2d<f32>` |
| 5 | `var atlasNormal: texture_2d<f32>` |
| 6 | `var atlasOrm: texture_2d<f32>` |
| 7 | `var noiseTex: texture_3d<f32>` |
| 8 | `var noiseSampler: sampler` |
| 9 | `var shadowMap: texture_depth_2d`（只能於主 pass；陰影 pass 排除此 binding） |
| 10 | `var shadowSampler: sampler_comparison`（只能於主 pass） |
| 11 | `var<uniform> shadow: ShadowUBO` |
| 12 | `var<uniform> spotShadow: SpotShadowUBO`（主 pass 與 spot 陰影 pass 共用；`vsSpotShadow` 以 `spotLayer.layer.x` 經 helper 選矩陣；主 pass 以 `lights[i].color.w` 選矩陣） |
| 13 | `var spotShadowMap: texture_depth_2d_array`（僅主 pass；`shadowSampler` 比較取樣，最多 4 層，由 option `spotShadowMapSize` 決定每層尺寸） |
| 14 | `var<uniform> spotLayer: SpotLayerUBO`（僅 spot 陰影 pass；主 pass layout 不包含） |
| 15 | `var envSpec: texture_2d<f32>`（M12 IBL GGX 預濾波 cubemap atlas；未啟用時綁定 1×1 dummy，flag bit6=0） |
| 16 | `var envIrr: texture_2d<f32>`（M12 IBL 餘弦半球 irradiance；未啟用時綁定 1×1 dummy） |
| 17 | `var envSampler: sampler`（取樣 envSpec/envIrr，linear-clamp） |

> M12：bindings 15/16/17 僅主 pass 使用（陰影/spot/SSAO/composite layout 不含）。`IBL` 關閉時三者綁定 1×1 dummy、`params.flags` bit6=0，`hybrid.wgsl` 走 `skyPrefilterFallback` / `skyDiffuseFallback` 舊路徑。
- 陰影 pass 專用 layout（`shadowLayout`）：bindings 0、1、11、12、14（vertex 可見）。`vsShadow` 為方向光正交陰影（讀 ShadowUBO）；`vsSpotShadow` 為 spot 透視陰影（以 `spotLayer.layer.x` 取 `SpotShadowUBO.m0..m3` 中對應矩陣，clip = matrix·worldPos）。
- `vsDepth`：與 `vsMain` 相同的頂點位移（含 windSway）與 CameraUBO 投影，輸出僅 `@builtin(position)`，供 SSAO 深度預處理（1× depth32float）。
- 方向光陰影貼圖僅對應 `lights[0]`（renderer 保證 `sunLight` 排在最前），且僅當 `params.flags` bit5 有效時使用；其餘 directional 光無陰影。spot 光當 `color.w >= 0` 時以對應層 PCF 取樣。

頂點屬性（所有管線共用同一 vertex/index/instance 緩衝）：
- Vertex buffer（stride 64）：loc0 `pos: vec3f`(off 0)、loc1 `nrmCurv: vec4f`(off 16)、loc2 `tan: vec4f`(off 32)、loc3 `uv: vec2f`(off 48)。
- Instance buffer（stride 128，stepMode instance）：loc4 `l2w0: vec4f`(off 0)、loc5 `l2w1`(16)、loc6 `l2w2`(32)、loc7 `w2l0: vec4f`(48)、loc8 `w2l1`(64)、loc9 `w2l2`(80)、loc10 `instMeta: vec4u`(96)。
- 輸出 HDR 目標格式 `rgba16float`（可 4x MSAA resolve）；`blit.wgsl` 共用色調映射。

### 5.3 denoise_atrous.wgsl（compute 8×8×1，entry `main`）
| binding | 宣告 |
|---|---|
| 0 | `var<uniform> dp: DenoiseParams` |
| 1 | `var colorIn: texture_2d<f32>` |
| 2 | `var gbufNormalDepth: texture_2d<f32>` |
| 3 | `var gbufAlbedo: texture_2d<f32>` |
| 4 | `var colorOut: texture_storage_2d<rgba32float, write>` |
| 5 | `var rawAccum: texture_2d<f32>` |

### 5.4 blit.wgsl（`vsMain` 全螢幕三角形、`fsMain`）
| binding | 宣告 |
|---|---|
| 0 | `var<uniform> bp: BlitParams` |
| 1 | `var srcTex: texture_2d<f32>` |
| 2 | `var bloomTex: texture_2d<f32>`（bloom 結果；未啟用時綁定 src 本身且 `bp.output.z = 0`） |
| 3 | `var flareTex: texture_2d<f32>`（flare 結果；未啟用時綁定 src 本身且 `bp.reserved0.x = 0`、`bp.reserved0.yz = 0`） |

手動雙線性 `textureLoad` 縮放（支援 resolutionScale），AgX / Khronos Neutral 色調映射後手動 sRGB 編碼（canvas 格式通常為非 sRGB 的 bgra8unorm）。合成：`color = (bilinear(src) + bilinear(bloomTex, bp.resolution.xy) · max(bp.output.z, 0) + bilinear(flareTex, bp.reserved0.yz) · max(bp.reserved0.x, 0)) · exposure`（bloom / flare 取樣同樣以各自解析度 texel 為單位手動雙線性，可小於 src；flare 取樣解析度由 `bp.reserved0.yz = (flareW, flareH)` 傳入）。

### 5.5 WGSL 技術規則
- 有界迴圈（FBM octave ≤ 8、BVH stack `array<u32, 64>`、lights ≤ 64、自訂程序化固定運算量）；禁止遞迴（WGSL 也不支援）。
- 所有除法、`normalize`、`sqrt` 需防呆（`max(x, 1e-8)`、`safeNormalize`）；最終顏色必須以 `sanitizeColor`（或 `select`/`isNan`/`isInf` 等價方式）清洗，嚴禁 NaN 污染累積。
- `textureSampleLevel` 僅用於 `noiseTex`（含 sampler）；Atlas 一律 `textureLoad` + 手動 wrap/clamp（見 §6）。
- M12：`common.wgsl` 的 `atlasSample(tex, rect, uv, tile, lod: i32)` 第五參數為 mip 層；compute / ibl entry 補 `lod = 0`，hybrid fragment 改呼叫 `atlasSampleAuto`（以 `dpdx`/`dpdy` 計演 LOD 並轉整數 clamp 至 `[0, mipLevelCount-1]`）。
- M12 WGSL entry `ibl`：`common.wgsl + procedural.wgsl + bsdf.wgsl + ibl_prefilter.wgsl`（需 `skyRadiance` 與 `buildSurface`），compute 8×8×1；specular 為 equirectangular 環境圖 GGX Hammersley 64 樣本多 mip，irradiance 為 32×16、9 樣本餘弦半球積分；輸出 `clamp(sanitizeColor(...), 0, 60000)`。
- 不依賴任何 optional feature（float32-filterable、subgroups、f16 等）。

### 5.6 hybrid_ao.wgsl（compute 8×8×1，entry `main`；與 `common.wgsl` 拼接）
| binding | 宣告 |
|---|---|
| 0 | `var<uniform> camera: CameraUBO` |
| 1 | `var depthTex: texture_depth_2d`（SSAO 深度預處理，1× depth32float，textureLoad 讀取） |
| 2 | `var aoOut: texture_storage_2d<rgba16float, write>`（輸出 `(visibility,0,0,1)` 或單通道 AO 因子） |
| 3 | `var<uniform> aoParams: SSAOParams` |

演算法：由深度重建世界座標與法線（螢幕空間鄰居差分，面向相機），以固定 12 樣本半球核（交錯梯度噪聲旋轉）投影回螢幕比較深度，回傳 `clamp(pow(1 - occlusion, aoParams.params.z), 0, 1)`；天空像素（深度 ≥ 1）輸出 1；半徑 = `params.x`、深度偏移 = `params.y`。

### 5.7 hybrid_composite.wgsl（`vsComposite` 全螢幕三角形、`fsComposite`；與 `common.wgsl` 拼接）
| binding | 宣告 |
|---|---|
| 0 | `var colorIn: texture_2d<f32>`（hybrid HDR 目標） |
| 1 | `var aoTex: texture_2d<f32>`（§5.6 輸出） |
| 2 | `var<uniform> compParams: SSAOParams`（使用 `res` 與 `params.w` = intensity） |

`fsComposite = vec4(rgb(colorIn) · mix(1.0, ao, intensity), alpha(colorIn))`，輸出至第二張 HDR 紋理後交由 `blit.wgsl`。

### 5.8 bloom.wgsl（compute 8×8×1，entry `main`；與 `common.wgsl` 拼接；BlitPass 於每次最終 blit 前編碼，PT 與 hybrid 共用）
| binding | 宣告 |
|---|---|
| 0 | `var<uniform> bp: BloomParams` |
| 1 | `var srcTex: texture_2d<f32>`（layout `unfilterable-float`，一律 `textureLoad`） |
| 2 | `var dstOut: texture_storage_2d<rgba16float, write>` |

- mode 0（extract+下採樣）：每個 dst texel 對應 src 的 2×2 區塊取 4 點平均；亮度 `b = max(r,g,b)`；soft-knee 門檻（knee = 0.5）：`soft = clamp(b - threshold + knee, 0, 2·knee)`、`contrib = max(soft²/(4·knee), b - threshold) / max(b, 1e-4)`（>0 時乘以原色），輸出至半解析度 bloom 紋理（`max(1, floor(src/2))`）。
- mode 1/2：可分離 9-tap Gaussian（Pascal 權重 `[1,8,28,56,70,56,28,8,1]/256`、步距 = `spread` texel，邊界 clamp），水平／垂直各一次；BlitPass 以 spread = 1, 2, 3 執行三輪（ping-pong A/B），最終結果寫入 A。
- BlitPass 將最終 bloom 紋理（binding 2）與 `bp.output.z = strength` 交給 `blit.wgsl` 合成；`bloom` 關閉時不編碼 bloom pass，binding 2 綁定 src 本身且 strength = 0。

### 5.9 flare.wgsl（compute 8×8×1，entry `main`；與 `common.wgsl` 拼接；BlitPass 於每次最終 blit 前編碼，PT 與 hybrid 共用）
| binding | 宣告 |
|---|---|
| 0 | `var<uniform> fp: FlareParams` |
| 1 | `var srcTex: texture_2d<f32>`（layout `unfilterable-float`，一律 `textureLoad`） |
| 2 | `var dstOut: texture_storage_2d<rgba16float, write>` |

- 螢幕空間鏡頭星芒（starburst）近似：目標紋理為半解析度 `max(1, floor(src/2))`；每個 dst texel 對應來源中心 `c = (dst.xy + 0.5) * (srcW/dstW, srcH/dstH)`。
- 亮源門檻：`lum(c) - threshold`（`lum = max(r,g,b)`）；臂方向 `θ_k = rotation + k·π/arms`，`k = 0..arms-1`（`arms` clamp 2..12 取偶數整數）。
- 星芒：對每條臂沿 ±方向以 `steps = 24` 取樣（距中心 `r ∈ [1, lengthPx]`，`lengthPx = length · max(dstW, dstH)`；來源以 `src` 解析度 texel 對應取樣，步距指數或線性均可），累積 `excess = max(lum(sample) - threshold, 0)` 乘衰減 `w = (1 - r/lengthPx)^2 / (1 + sharpness · r / max(lengthPx, 1) · 8)`（或等效平滑遞減），亮部顏色取樣本 RGB 正規化方向並乘 `tint.rgb`；繞中心兩側各半。
- 環形光暈（halo）：在中心周圍 8 個方向取樣半徑 `r = 0.02..0.06 · max(dstW,dstH)` 的亮部，乘 `halo` 加到結果。
- 輸出 `vec4f(sanitizeColor(result), 1.0)`（clamp 0..60000）；無亮源時為 0。BlitPass 以 `bp.reserved0 = (strength, dstW, dstH, 0)` 交給 blit 合成（`flare` 關閉時不編碼 flare pass，binding 3 綁定 src 本身且 strength = 0）。

## 6. TextureAtlas 規則

- Shelf packing（依高度降序、左到右、換列），像素格式 RGBA8。預設 `maxSize = 4096`（可由 renderer option 調低）。單張圖或總高度超過 `maxSize` → `throw Error('PrismRT: TextureAtlas overflow ...')`（防呆，不小聲截斷）。
- 每張 tile 四周 padding ≥ 2 texel；`uvRect = {u0,v0,u1,v1}` 正規化座標（v 向下，row 0 為 v=0，不做 flip）。
- 三張圖集：`albedo`（Albedo + Emissive，sRGB bytes，shader 內手動解碼）、`normal`（切線空間）、`orm`（R=AO, G=roughness, B=metallic）。
- Shader 採樣契約（`common.wgsl` 的 `atlasSample`）：tile 座標 `uv = uv * uvScale + uvOffset`；tile=true 時 `t = fract(uv)`、否則 `clamp(uv, 0, 1)`；以 texel 中心內縮做手動雙線性（4 次 `textureLoad`，座標 clamp 在 `[rect.x+0.5, rect.x+w-0.5]` 內），永不跨 tile 滲色。
- M12 mip 鏈：`build()` 後產生完整 mip chain（每級 2×2 box downsample，級數 `mipLevelCount = floor(log2(max(w,h)))+1`，上限 `ATLAS_MAX_MIP_LEVELS`）；每張 tile 在各級依 `uvRect` 內縮 1 texel 再 downsample，避免跨 tile 滲色。`pixels` 攜帶 `mipLevels[]`（每級 `{ data, width, height }`），renderer 逐級以 `writeTexture` 上傳。Shader 端以 `atlasSample(..., lod)` / `atlasSampleAuto` 取樣（見 §5.5）；PT 固定 lod=0（亞像素抖動累積抗鋸齒），hybrid 以導數自動選級並輔以 4x MSAA。

## 7. BVH / 射線規則

- CPU `BVH`：`build(positions, indices)`，SAH（12 bins）葉節點 ≤ 4 三角形；節點輸出格式與 §4.2 相同；`triOrder` 為重排後三角形索引（renderer 上傳 `triIndices` 時依 `triOrder` 排列，使 leaf 的 `leftFirst..+count` 連續）。
- `TLAS`：對 Instance 世界 AABB 建樹，葉節點 `leftFirst` = instance 起始索引。
- `traceClosest`：先巡 TLAS（AABB 測試）；遇葉節點逐一巡其 BLAS（射線以 `w2l` 轉入 local 空間，**方向不重新正規化**，使 t 與世界空間一致）；命中用 Möller–Trumbore（`tMin` 自適應 epsilon）。取最近命中。
- 距離自適應 epsilon：`eps(p, t) = max(1e-5, (|p.x|+|p.y|+|p.z| + t) * 2e-6)`；散射新射線原點沿幾何法線外移 `eps`。
- **Wind（flag bit0）**：世界空間位移 `dW = windOffset(seed, time)`，公式不變（見下）。hybrid 頂點階段 `wp += dW`；PT 將世界位移換回 local 空間：`roL = roL − (dot(w2l0.xyz, dW), dot(w2l1.xyz, dW), dot(w2l2.xyz, dW))`（兩模式葉片位移方向與幅度一致）。`windOffset = vec3(sin(time*speed + φ)·s1, 0.35·sin(time*speed·1.7 + φ·1.3)·s1, cos(time*speed*0.8 + φ·0.7)·s1)`，`φ = hash(seed)`，`s1 = wind.strength·(0.6 + 0.4·sin(φ·5.1 + time·turbulence))`。CPU 建 TLAS 時對 wind instance 的 AABB 外擴 `wind.strength * 1.3`。
- **薄片玻璃（`thickness>0`）**：視為單一介面——穿透時只套用一次 Fresnel 與 Beer-Lambert 吸收（`exp(−σ·thickness/|cosθt|)`），並以 `traceClosest(..., skipInstance)` 跳過同一實例的背面（`traceShadow` 同樣跳過），避免封閉薄殼重複吸收。`traceClosest(origin, dir, tMin, tMax, skipInstance)` 的 `skipInstance` 為 `0xFFFFFFFFu` 表示不跳過。
- **Water（flag bit1）**：不移動射線；命中後以 `procedural.wgsl` 的 `waterRippleNormal(worldXZ, time, scale, strength)` 擾動著色法線（世界空間），並用於反射/折射。
- `traceShadow(origin, dir, maxDist) -> vec3f` 回傳穿透率：命中不透明（`opacity ≥ 0.999`）→ 0；命中 `opacity < 0.999` 的不透明材質 → 乘上 `(1 − opacity)` 繼續走；命中 `transmission>0` 或 `translucency>0` 的薄材質 → 乘上近似穿透色（玻璃：`attenuationColor`/`transmission`；薄片：`mix(vec3(1), translucencyColor, translucency)`），繼續走；超過 maxDist 或命中天空 → 回傳目前值。深度上限 16 次穿透。實作為 `traceShadowCore`（表面/薄材質穿透）再乘上介質霧解析穿透率 `mediumTransmittance(origin, dir, maxDist)`（見下）。`mediumSlabSpan(o, d, tMax) -> vec2f` 回傳射線段與 slab 的進出 t（無交集時 `y < x`，長度取 `max(y−x, 0)`）。
- **介質霧（Fog，`params.flags` bit4）**：均勻水平 slab `y ∈ [fogHeightMin, fogHeightMax]`，extinction `σ_t = fogDensity`（純量）、散射 albedo `ω = fogAlbedo.rgb`、HG 非對稱 `g = fogAnisotropy`。
  - 解析穿透率：`mediumTransmittance(o, d, tMax) = exp(−σ_t · L)`，`L` 為射線段 `[0, tMax]` 落在 slab 內的長度（由 y 進出點交集求得）；`traceShadow` 的回傳穿透率乘上此值。
  - PT 路徑：對每段射線（`tMin..tHit`；未命中時天空 `tMax = 1e5`）取 slab 內區間 `[t0, t1]`，以 `s = −ln(1−u)/σ_t` 取自由飛行；若 `s < t1 − t0` 則於 `t0 + s` 發生介質散射事件：`throughput ×= ω`（`maxComponent3(throughput) < 1e-5` 時中止）、以 `buildONB(rd)` + `sampleHG(g, u1, u2)` 取樣 HG 相位方向 `newDir`（散射方向取樣 pdf = `phaseHG(dot(rd, newDir), g)`），對解析燈光以 HG 相位 `phaseHG(dot(rd, wi_light), g)` × 燈光輻照 × `traceShadow` 做 NEE（功率加權多燈、乘 `1/P(i)`；介質散射不做發光體 NEE，發光體貢獻由後續路徑命中取得），設定 `prevPdf = phaseHG(dot(rd, newDir), g)`、`lastSpecular = false`，新射線原點 `p + newDir · max(1e-4, t·1e-4)`、方向 `newDir`、`skipInstance = 0xFFFFFFFFu`，消耗一次 bounce 後繼續；否則（未散射，事件機率 `exp(−σ_t·segLen)`）**維持 throughput 不變**——analog 自由飛行已隱含穿透率，不得再乘一次 `exp(−σ_t·segLen)`（否則直接光變 `exp(−2σL)`，T12a 會失敗）。最後一次 bounce（`bounce + 1 ≥ maxBounces`）不再取散射事件，改為確定性套用 `exp(−σ_t·segLen)`。`ω = 0`（`maxComponent3(fogAlbedo) ≤ 0`）時亦改為確定性套用 `exp(−σ_t·segLen)`（純吸收，同期望值、零變異數）。
  - 天空逃逸：介質霧存在時天空不另加霧散射（僅由散射事件 NEE 與多次散射路徑貢獻）。hybrid 不套用介質霧。

## 8. 著色與材質語意

- Material 另有 JS 端旗標（不進 GPU struct）：`waterSurface`（true → renderer 於對應 instance 設 WATER flag 並在 `params.flags` 啟用 bit3）、`castShadow`（hybrid 陰影貼圖是否繪製）、`doubleSided`（寫入 flags bit0；hybrid 據此選 cullMode，PT 一律雙面著色）。
- `opacity`（`baseColor.w`，[0,1]）：hybrid 將 `transmission ≥ 0.5` 或 `opacity < 0.999` 的材質列入透明 draw list，透明管線以預乘 alpha 混合輸出 `(rgb·op, op)`（玻璃維持既有近似）；PT 對 `opacity < 0.999` 採隨機覆蓋（coverage）：以機率 `opacity` 著色、否則射線直穿（不計 NEE／發光，維持 primary 狀態直到首個真正著色表面，權重不變），無偏收斂至透明疊加。glTF `alphaMode: BLEND` 對應 `opacity = baseColorFactor[3]`（不再降級）。
- `Light.castShadow`（JS 端，預設 true）：hybrid 方向光（`sunLight` 為首個 directional）與 spot 光依此決定是否繪製陰影貼圖；spot 陰影最多 4 盞（`MAX_SPOT_SHADOWS = 4`，依燈光順序配發 layer 0..3，其餘 `shadowLayer = -1`）；point 光仍無陰影。
- 顏色參數：`color`／`emissiveColor` 等 hex 別名為 sRGB → 線性；`baseColor`、`emissive`、`attenuationColor`、`sheenColor`、`subsurfaceColor`、`translucencyColor` 接受線性 `[r,g,b]` 或 hex 數值。未知參數一律 throw。

### 8.1 Procedural IDs（`material.js` 與 `procedural.wgsl` 必須一致）
`0 none、1 concrete（清水模：板縫/對拉孔/細砂孔）、2 wood（年輪/纖維/導管）、3 brushedMetal（方向性髮絲）、4 fabric（經緯織紋）、5 stone、6 asphalt、7 soil、8 moss、9 plaster、10 leaf（葉脈/色偏）、11 glassMicro（微塵/水漬）、12 ceramic（釉面波紋）、13 jade（絮狀紋理）、14 brick（錯縫磚牆+砂漿縫）、15 roofTile（和瓦疊瓦波紋/瓦溝；日本瓦片）。`
自訂註冊（`registerProceduralTexture`）ID 從 64 起，於 shader 編譯時注入 case。

`ProcSample { albedoMul: vec3f, height: f32, roughnessAdd: f32, ao: f32 }`；`evalProcedural(id, p, n, curv, seed, scale, detail, strength)` 以 triplanar（`micro.proceduralScale`）與 3D 噪聲體積評估，座標為**世界空間**（PT 與 hybrid 使用世界空間位置，實例以世界座標評估以保持連續；`seed` 為 instance instMeta.w 或 material.seed，用於葉片色偏等逐實例變化）。自訂程序化片段簽章固定為 `fn prismProc_<name>(p, n, curv, seed)`。

### 8.2 Weathering（`procedural.wgsl`）
- cavity：負 curvature + 低頻 noise 孔隙 → 變暗（albedoMul × `1 − cavity·k`）。
- edgeWear：正 curvature 自 `edgeWearWidth` 過渡 + noise → 提亮/降粗糙/金屬提亮。
- bottomWet：`worldPos.y < wetHeight` → 粗糙度下降、albedo 加深（潮濕）。
- scratches：高頻各向異性條紋 → 粗糙度與 albedo 微擾。
全部作用於 `Surface` 建立階段；`gbufAlbedo` 記錄套用後的最終 albedo。

### 8.3 Uber BSDF（`bsdf.wgsl`）
- Base：Disney/GGX（anisotropic αt/αb；Smith height-correlated G；Schlick Fresnel；多散射能量補償近似）+ Lambert 漫反射；金屬無漫反射。
- Clearcoat：獨立 GGX 層（F0=0.04），衰減 base 反射。
- Sheen：Charlie 分布（Estevez–Kulla）絨毛層。
- Transmission：`transmission>0` 時以機率 `transmission` 走介電介面（exact Fresnel；roughness 以 GGX micro-normal 擾動；`thickness>0` 薄片立即套用 `exp(−σ·thickness/|cosθt|)`；`thickness=0` 實體介面追蹤：路徑狀態追蹤 `inside` 與該材質 σ，每段介質內距離套用 Beer-Lambert；TIR 正確處理）；其餘機率走 opaque BSDF。
- Dispersion：`dispersion>0` 時折射隨機挑 R/G/B 通道（ior 偏移 `dispersion*(−0.02, 0, +0.02)`），權重 ×3，靠累積收斂出色散。
- Thin translucency：`translucency>0` 在 opaque BSDF 加入背面 Lambert 透射（`albedo·translucencyColor·translucency/π`），NEE 與 sampling 都要一致。
- SSS 近似：`subsurface>0` 以漫反射混合 `subsurfaceColor` + 加入正向透射瓣（權重 subsurface，色彩 subsurfaceColor）；文件標註為近似。
- Emission：命中即加 `emissive·emissiveStrength`；相機射線全額，非相機射線對發光三角形依 MIS 權重。
- NEE：解析燈光（Light buffer）以功率 `p_i = luminance(light.color.rgb)（含 intensity）` 加權選取單一燈（`totalPower > 0` 時 `P(i) = p_i / totalPower`，否則均勻 `1/nL`），貢獻乘 `1 / P(i)`（即 `totalPower / p_i`；單燈時為 1）；發光三角形以 CDF 取樣 + power heuristic MIS（`emissiveNEE` 開啟且數量>0，與解析燈光二選一以 `selectionProb` 加權）；天空對「非太陽」方向於 BSDF 逃逸時加 `skyRadiance`（太陽由 directional light NEE 負責，避免重複）。
- 取樣：BSDF 多瓣以權重比例選取；Russian roulette 自 `rrStartBounce` 起；firefly clamp（clampIndirect、clampRadiance）。

### 8.4 色調映射
- `agx`：AgX 近似（inset matrix → log2 encode → 6 次多項式 sigmoid → outset → EOTF）。
- `neutral`：Khronos PBR Neutral（startCompression 0.8、desaturation 0.15 標準實作）。
- `blit.wgsl` 手動 sRGB 編碼輸出。

### 8.5 物理天空（`bsdf.wgsl` 的 `skyRadiance`；因依賴 `params`，與 `cameraRay` 一併移出 `common.wgsl` 以保持 denoise/blit 僅拼 common 即可編譯）
Rayleigh + Mie 單散射解析近似（Zenith 角、HG Mie 相位、地平線霧化至 `skyGround` 色）；`|dir − sunDir| < sunAngularRadius` 的太陽盤面在 `skyRadiance` 回傳 0（粗糙/漫反射 NEE 由解析燈處理避免重複）；`params.flags bit1` 關閉時不貢獻。另提供 `sunDiscRadiance(dir) -> vec3f`（同檔）：當 `skyEnabled()`（`params.flags bit1`）且 `skySun.w > 0`、`lights[0].lightType == 0u`，`c = dot(safeNormalize(dir), safeNormalize(skySun.xyz))` 落在盤面半角 `halfAngle = radians(skySun.w)` 時回傳 `lights[0].color.rgb / (π · max(sin²(halfAngle), 1e-8)) · smoothstep(cosA − 0.0015, cosA + 0.0005, c)`（`cosA = cos(halfAngle)`；徑向邊緣抗鋸齒，盤外 0），與解析方向光 NEE 能量一致。
**程序化雲層與星空（M11，同檔 `skyRadiance` 內、受 `params.flags bit1` 控制）：**
- 雲層（`params.skyClouds = (coverage, density, scale, speed)`，`coverage > 0` 啟用）：將視線方向投影至雲平面 `uv = dir.xz / max(dir.y + 0.12, 0.06) · scale + vec2(camera.lens.z · speed, 0)`（或等效天穹投影），以 `noiseTex` 取 2–3 層 FBM（octave ≤ 5，time 漂移）得密度 `d`；`cover = smoothstep(1 - coverage - 0.15, 1 - coverage + 0.25, d) · smoothstep(0.02, 0.18, dir.y) · clamp(density, 0, 2)`；著色：`ambient` 取天空基部色（地平附近 `skyGround`/天頂平均），朝太陽方向取樣密度梯度或 `pow(max(dot(dir, sunDir), 0), 4)` 作前向散射亮邊；`lit = ambient + lights[0].color.rgb · 0.06 · sunTint`（`sunTint` 隨 `sunDir.y` 由暖橙轉白，太陽低於地平線時轉為暗藍灰）；`col = mix(col, cloudColor, clamp(cover, 0, 1))`。夜間（`sunDir.y < -0.05`）雲呈暗冷灰藍，不發光。
- 星空（`params.skyStars = (intensity, density, twinkle, pad)`，`intensity > 0` 啟用）：以方向向量量化至 3D 細胞格（尺度 ~ density·160），每格以 hash 決定是否存在星點與亮度（`pow(hash, 6..10)`），距格中心角度小者形成星點（`smoothstep` 半徑 ~0.03 格），亮度 × `intensity` × `twinkle` 隨 `camera.lens.z` 閃爍；再乘 `nightFactor = smoothstep(0.05, -0.15, sunDir.y)`（太陽低於地平線才出現）與 `smoothstep(0.0, 0.12, dir.y)`（地平線以下淡出）；星色偏冷白/淡藍黃隨 hash 微調。
- 使用處不變：PT 天空逃逸 `skyRadiance(rd)`（含雲/星）依 `lastSpecular` 加 `sunDiscRadiance`；hybrid `fsSky` = `skyRadiance(dir) + sunDiscRadiance(dir)`；`sky` 選項關閉（flags bit1 = 0）時雲與星皆不貢獻。renderer `sky.clouds = false | { enabled: true, coverage: 0.45, density: 0.8, scale: 1.6, speed: 0.004 }`（驗證：coverage ∈ [0,1]、density/speed finite ≥ 0、scale 為有限數且 > 0）、`sky.stars = false | { enabled: true, intensity: 0.8, density: 0.6, twinkle: 0.35 }`（intensity/density/twinkle finite ≥ 0）；未啟用時天空槽寫 0。使用處：PT 天空逃逸當 `lastSpecular`（primary 射線初始為 true＝相機直視；鏡面反射後仍為 true；漫反射彈跳或介質霧散射後為 false）時加上 `skyRadiance(rd) + sunDiscRadiance(rd)`，非鏡面逃逸只加 `skyRadiance`（G-Buffer 天空 albedo 仍只存 `skyRadiance`）；hybrid `fsSky` 加上 `sunDiscRadiance(dir)`。renderer 僅在存在有效方向光（`sunLight` 且 intensity > 0）時傳入 `sky.sunAngularRadius`，否則傳 0（天空以 `skyRadiance` 自身太陽輝光顯示，不挖黑盤）。同檔另提供介質霧相位函式：`phaseHG(cosTheta, g) -> f32 = (1−g²)/(4π·(1+g²−2g·cosθ)^1.5)`（`g` clamp 至 ±0.95）與 `sampleHG(g, u1, u2) -> vec3f`（回傳區域座標 +Z 為主軸的取樣方向，呼叫端以 `buildONB(rd)` 轉世界座標）。

### 8.6 Hybrid 環境光、陰影與 SSAO（`hybrid.wgsl` + `hybrid_ao.wgsl` + `hybrid_composite.wgsl`）
- 環境光（M12 真 IBL，僅 hybrid，`params.flags` bit6=1）：renderer 以 `ibl_prefilter.wgsl` 從 `skyRadiance`（解析天空，靜態、時間排除於簽章外）預濾波出 equirectangular GGX 光譜（Hammersley 64 樣本、多 mip）與 32×16 irradiance（9 樣本餘弦半球），寫入 bindings 15/16；着色時 `sampleEnv(R, roughness)` 取 specular、`sampleIrradiance(N)` 取 diffuse，鏡面用 `fresnelSchlickRoughness` + Karis `envBRDFApprox` split-sum；整體乘 `ao · skyVis`。
- 向後相容：`ibl` 關閉（flag bit6=0）時，`skyPrefilterFallback(R,N,roughness)` / `skyDiffuseFallback(N)` 走 M11 解析天空多點取樣舊路徑，bindings 15/16/17 綁定 1×1 dummy。
- 陰影：方向光正交 PCF（3×3）僅作用於 `lights[0]` 且需 flags bit5；spot 光以透視 shadow map（每盞一層，3×3 PCF + 法線偏移）作用於 `shadowLayer ≥ 0` 的燈；point 光無陰影。
- SSAO（renderer option `ssao: { enabled: true, radius: 0.5, intensity: 0.85, bias: 0.025, power: 1.5 }`，可設 `false` 停用）：順序為 深度預處理（opaque，1× depth32float）→ AO compute（12 樣本半球核，深度重建法線）→ 主 HDR pass → composite（`rgb · mix(1, ao, intensity)`）→ blit。SSAO 為螢幕空間近似，乘於最終 HDR 顏色（含直接光與透明像素後方）；天空像素 AO = 1。

## 9. 擴充登錄 API（皆由 `src/index.js` 匯出，並掛在 `PrismRT` 靜態屬性上）

- `registerMaterialPreset(name, paramsOrFactory)`：factory 可為物件或 `(overrides) => params`。`Material.fromPreset(name, overrides)`。
- `registerProceduralTexture(name, { wgsl })`：`name` 必須是 WGSL 合法識別碼；`wgsl` 必須定義
  `fn prismProc_<name>(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample`（可引用 `noiseTex/noiseSampler`、`params`、`noiseTex` 與 `common/procedural` 內既有函式）。ID 自動配發 ≥ 64；`Material({ procedural: name })` 對應；同名重複註冊 → 覆寫 wgsl 並遞增 `getProceduralVersion()` 使 shader 快取失效。`shader_loader.js` 會把全部自訂片段注入 `procedural.wgsl` 的標記處，並產生 `prismProceduralCustom(id, p, n, curv, seed)` 的 `switch` 派發。
- `registerGeometryGenerator(name, fn)`：`fn(params) -> Geometry`；`createGeometry(name, params)`；內建名稱：`beveledBox, lathe, sweep, beveledExtrude, holedWall, cylinder, sphere, terrain, plane, tube`。
- `renderer.addPassHook(stage, fn)`／`removePassHook(stage, fn)`：stage ∈ `beforePathtrace, afterPathtrace, beforeDenoise, afterDenoise, beforeBlit, afterBlit, beforeShadow, beforeHybrid, afterHybrid`；`fn({ device, encoder, renderer, frame })` 可編碼自有 GPU 命令。

## 10. 關鍵程式模組 API 契約（節錄；完整見 API.md）

### math.js
`Vec2, Vec3, Vec4, Quat, Mat4, AABB, Ray, PRNG`；助手 `clamp, lerp, degToRad, radToDeg, smoothstep, colorFromHex(hex) -> [r,g,b] linear, srgbToLinear(c), linearToSrgb(c)`；`computeNormals(positions, indices) -> Float32Array(3V)`、`computeTangents(positions, normals, uvs, indices) -> Float32Array(4V)`、`computeCurvature(positions, normals, indices) -> Float32Array(V)`。
常用方法：`Vec3.add/sub/scale/mul/dot/cross/length/normalize/lerp/applyMat4/transformQuat/clone/copy/set/toArray`；`Mat4.identity/set/copy/clone/multiply/premultiply/makeTranslation/makeRotationX|Y|Z/makeRotationAxis/makeScale/compose/invert/transpose/determinant/perspective/orthographic/lookAt/transformPoint/transformDirection/equalsApprox`；`Quat.setFromAxisAngle/setFromEuler(x,y,z,'YXZ')/setFromRotationMatrix/multiply/invert/normalize/slerp/rotateVec3`；`AABB.set/copy/clone/expandByPoint/expandByAABB/transform/getCenter/getSize/surfaceArea/intersectsAABB/intersectRay/grow`；`PRNG(seed)`：`next()/range(a,b)/int(n)/unitVec3()`。

### geometry.js
`class Geometry { positions, normals, uvs, tangents, curvature, indices, name; version; computeBounds(); computeNormals(); computeTangents(); ensureAttributes(); }`
- `version`（number，初始 0）供外部快取失效（Raycaster BVH 快取鍵含 version；`SkinnedMesh.updateSkin()`／`applyMorphTargets()` 修改 positions 後遞增；手動改寫 geometry 頂點時應 `geometry.version++` 並 `geometry.bounds = null`）。
- `computeNormals()`：以 `computeNormals(positions, indices)` 重算 `geometry.normals` 並回傳。
生成器簽章（皆回傳 `Geometry`，單位公尺）：
`createBeveledBox({width=1,height=1,depth=1,radius=0.05,bevelSegments=3,segments=1,pivot='center'|'bottom'})`、
`createLathe({profile:[[r,y],...], segments=48, phiStart=0, phiLength=2π})`、
`createSweep({path:[Vec3|number[]...], radius=0.02|number[], radialSegments=12, closed=false, capStart=true, capEnd=true})`、
`createBeveledExtrude({shape:[[x,y]...], holes?:[[[x,y]...]], depth=0.02, bevelSize=0.004, bevelSegments=2})`（沿 +Z，z∈[0,depth]，形狀 CCW 或自動修正）、
`createHoledWall({width,height,thickness,holes:[{x,y,radius}|{x,y,width,height,shape?}], bevel=0.006, bevelSegments=2})`（XY 平面、厚度置中）、
`createCylinder({radiusTop=radiusBottom=1,radiusBottom,height=2,radialSegments=32,heightSegments=1,capTop=true,capBottom=true})`、
`createSphere({radius=0.5,widthSegments=32,heightSegments=16})`、
`createTerrain({width=10,depth=10,widthSegments=64,depthSegments=64,heightFunction:(x,z)=>y})`（XZ 平面、Y 向上）、
`createPlane({width=1,depth=1,widthSegments=1,depthSegments=1})`、
`createTube({path, radius, radialSegments, closed})`（= sweep 無端蓋）。
工具：`mergeGeometries(geometries)`、`transformGeometry(geometry, mat4)`、`scatterOnHeightField(heightFn, {bounds:{minX,maxX,minZ,maxZ}, count, seed, minSpacing, minNormalY?})`（回傳 `{position:Vec3, normal:Vec3}[]`）、`filterByMinSpacing(points, minSpacing, getXZ?)`、`snapToHeight(points, heightFn, offset=0)`、`evaluateHeightFieldNormal(heightFn, x, z, eps=0.01)`。
登錄表：`registerGeometryGenerator / getGeometryGenerator / createGeometry / listGeometryGenerators`。

### texture_atlas.js
`class TextureAtlas { constructor({maxSize=4096, padding=2, name='atlas'}); add(key, {width,height,data}) -> this（可鏈式，會使既有佈局失效）; build(); getRect(key) -> {x,y,w,h}; uvRect(key) -> [u0,v0,u1,v1]; pixels {width,height,data:Uint8ClampedArray}|null; }` 未 `build()` 前取 rect 要 throw。

### bvh.js
`class BVH { constructor({maxLeafSize=4, bins=12}); build(positions: Float32Array, indices: Uint32Array); nodes: {u32: Uint32Array, f32: Float32Array} 檢視; nodeCount; triOrder: Uint32Array; bounds: AABB; intersect(ray, tMin, tMax) -> {t, tri, u, v}|null; }`
`class TLAS { constructor({maxLeafSize=1}); build(boxes: {min:[x,y,z],max:[x,y,z]}[]); nodes; nodeCount; bounds; }`

### material.js
`class Material { constructor(params) }`；欄位同 §4.4 語意（camelCase）；`maps: {albedo?: {rect:[u0,v0,u1,v1], tile?}, normal?, orm?, emissive?}`；`Material.fromPreset(name, overrides)`；`packMaterialBuffer(materials) -> ArrayBuffer` / `writeMaterialToViews(material, f32View, u32View, byteOffset, index?)`；`registerMaterialPreset/getMaterialPreset/listMaterialPresets`；`registerProceduralTexture/getProceduralId/listProceduralTextures`；常數 `PROCEDURAL_IDS`。內建 presets：`default, concrete, wood, oak, walnut, teak, pine, birch, bamboo, darkWood, lacqueredWood, vermilion, brushedMetal, steel, aluminum, brass, copper, bronze, gold, silver, chrome, iron, rust, titanium, fabric, linen, velvet, suede, silk, leather, stone, slate, marble, granite, limestone, sandstone, brick, terracotta, roofTile, gravel, sand, stucco, drywall, asphalt, soil, moss, plaster, glass, frostedGlass, acrylic, ice, mirror, water, leaf, sakura, jade, ceramic, rubber, plastic, glossyPlastic, carPaint, paper, cardboard, wax, foam, cork, snow, emissive`（全部以既有或新增程序化紋理 + PBR 欄位組合；sakura 為淡粉花瓣：translucency/sheen/subsurface 偏高、doubleSided、castShadow false；vermilion 為朱漆木、roofTile 為和瓦、frostedGlass/acrylic/ice 為透射材質）。

### scene.js
`Object3D、Group、Mesh(geometry, material)、InstancedMesh(geometry, material, count | transforms[])（setMatrixAt/getMatrixAt/setTransformAt/setSeeds？/computeBounds，wind 旗標；`instanceSeeds: Uint32Array|null` 逐實例 seed 覆寫，未設時 renderer 使用 `(material.seed + i + 1)`）、Light(type, params)（setDirection/lookAt）、Camera({fov,near,far,aspect,aperture,focusDistance})（lookAt/getViewMatrix/getProjectionMatrix）、Scene、attachToSocket(socketOwner, socketName, child, {preserveWorld=false})`。
- `Object3D` 方法：`add/remove/clear/traverse/traverseVisible/getObjectByName(name)/updateMatrix/updateMatrixWorld/getWorldPosition/localToWorld/worldToLocal/lookAt(+Z)/addSocket(name, position?, quaternion?)/getSocket(name)`；**無 Euler `.rotation`**（使用 `quaternion.setFromEuler(x,y,z,'XYZ')`）。

### controls.js
`OrbitControls(camera, canvas, {target, minDistance=0.01, maxDistance=500, enableDamping=true, dampingFactor=0.08, rotateSpeed=1, panSpeed=1, zoomSpeed=1, keySpeed=1, onMacroChange?})`：`update(dt)`、`reset()`、`dispose()`、`enabled`。近裁剪自適應：`camera.near = clamp(radius*0.05, 0.0005, baseNear)`；移動/縮放/平移速度隨 `radius` 縮放（半徑 1m 為基準）。

### procedural_noise.js
`generateNoiseVolume(size=64, seed=1337) -> Uint8Array(size³×4)`：R=低頻 FBM（週期平鋪）、G=中頻 FBM、B=高頻擅動、A=Worley F1（平鋪）。

### builders（`src/builders/*.js`，皆純 CPU、可在 Node 匯入；只依賴 `core/*`）
全部生成器參數非法時 `throw new Error('PrismRT: ...')`；回傳的 `Group`/`Mesh` 設定 `name` 方便除錯。材質參數若為 `null`/未給則用對應 preset（`Material.fromPreset(...)`）。

- **arch_builder.js**
  - `createPavilion({ width=3.2, depth=2.6, height=2.4, slabThickness=0.14, roofThickness=0.16, columnSize=0.18, beamSize=0.14, columnMargin=0.2, overhang=0.4, bevel=0.012, bevelSegments=3, floorMaterial?, columnMaterial?, beamMaterial?, roofMaterial?, floorSegments=1 } = {}) -> Group`：木構亭——混凝土基座板（`beveledBox`，pivot bottom，頂面 y=0 附近）、4 根柱、屋頂板（overhang 外伸）、木樑（前後左右）、木地板條（可選 floorSegments 格柵）；回傳 `Group('pavilion')`，子物件命名 `pavilion_slab / pavilion_column_0..3 / pavilion_beam_* / pavilion_roof / pavilion_floor_*`；柱頂/屋簷可掛 socket（`addSocket('roof_center', ...)` 等）。預設材質：基座/柱 `concrete`，樑/屋頂/地板 `wood`（或 `oak`）。
  - `createStaircase({ steps=5, width=1.0, rise=0.16, run=0.28, thickness=0.08, bevel=0.008, bevelSegments=2, material? } = {}) -> Mesh`：合併的懸浮踏步（每階 `beveledBox` + `transformGeometry` + `mergeGeometries`），第一階前緣在 z=0 向 +Z 延伸，y 由 0 上升。
  - `createWindowFrame({ width=1.0, height=1.2, frameWidth=0.05, frameDepth=0.08, bevel=0.004, bevelSegments=2, mullions=0, frameMaterial?, glassMaterial?, withGlass=true } = {}) -> Group`：鋁框（合併 beveledBox 外框 + 可選豎向 mullions）+ 玻璃薄片（預設 `glass` 材質，`thickness>0`）；`Group('window_frame')`。
  - `createWallPanel({ width=2.0, height=2.4, thickness=0.2, holes=[], bevel=0.006, bevelSegments=2, material? } = {}) -> Mesh`：包裝 `createHoledWall`；每個圓孔在兩面各建立 socket `hole_<i>_front` / `hole_<i>_back`。

- **hard_surface_builder.js**
  - `createScrewGeometry({ headRadius=0.012, headHeight=0.006, segments=20, bevel=0.0015 } = {}) -> Geometry`：Lathe 帶倒角/微凹的螺絲頭（底部圓盤 + 圓頂/沉頭），底面 y=0、朝 +Y，半徑/高度精確符合參數，三角數適中（≤ segments*8）。
  - `createScrewArray({ rows=4, cols=6, spacing=0.12, headRadius=0.012, headHeight=0.006, segments=20, bevel=0.0015, jitterRotation=0.25, seed=1（必須為整數）, scaleJitter=0, margin=null（預設 max(headRadius*2.5, spacing*0.5)）, material?, baseThickness=0.02, baseBevel=0.004, baseMaterial?, withBase=true } = {}) -> Group`：`Group('screw_array')` 含底板 `Mesh('screw_array_base')`（`beveledBox` 寬 `(cols-1)*spacing+2*margin`、深 `(rows-1)*spacing+2*margin`，頂面 y=0）與 `InstancedMesh('screw_array_screws')`（每顆螺絲以 `headRadius` 平移 + 繞 Y 隨機旋轉，`seed` 決定）；螺絲材質預設 `brushedMetal`/`steel`，底板 `aluminum`。
  - `createMetalPanel({ width=1.0, height=0.7, thickness=0.03, bevel=0.004, bevelSegments=3, rows=3, cols=4, margin=0.06, withScrews=true, material?, screwMaterial? } = {}) -> Group`：直立拉絲金屬板（XY 平面、厚度沿 Z 置中）+ 四角/格點螺絲；`Group('metal_panel')`。
  - `createGlassware({ type='tumbler'|'bottle'|'vase', height=0.16, radius=0.04, wall=0.004, segments=48, material? } = {}) -> Mesh`：吸收玻璃器皿（Lathe 內外壁剖面，封底、開口），預設材質基於 `glass` preset 並設 `thickness=wall*2`、`attenuationColor`（tumbler 淡青、bottle 深綠、vase 琥珀）與 `attenuationDistance`；需通過 `checkGeometry`（封閉、法線向外一致）。

- **botany_builder.js**
  - `createLeafGeometry({ length=0.11, width=0.055, fold=0.22, droop=0.18 } = {}) -> Geometry`：**恰好 8 個三角形**的 3D 葉片：主脈沿 +Y（葉柄基部在原點、葉尖在 +Y*length），葉面法線大致 +Z；中段左右各 2 段形成 V 形折疊（`fold` 為兩側葉片相對主脈的下折斜率）與縱向垂墜（`droop` 使葉尖向 −Z 彎曲）；雙面不需 duplicate（PT 雙面著色；hybrid 以 cullMode none）；UV：u 沿寬度 0..1、v 沿長度 0..1；法線平滑、切線 +X。
  - `createTree({ seed=1337, height=2.8, trunkRadius=0.09, levels=4, branchesPerLevel=3, branchLengthDecay=0.72, branchRadiusDecay=0.62, branchAngle=0.55, leafCount=5000, leafLength=0.11, leafWidth=0.055, leafFold=0.22, leafDroop=0.18, petioleLength=0.03, petioleRadius=0.0018, leafMaterial?, barkMaterial?, petioleMaterial?, petioleTaper=0.6, sunDir=[0.35,0.85,0.4], innerLeafRatio=0.45, yellowLeafRatio=0.04, wind=true, radialSegments=8, crownSpread=0.85 } = {}) -> Group`：
    - 遞迴分枝（`levels` 層；主幹 + 各級枝），每段枝以漸細 `createSweep`（或等效）生成，全部合併為單一 `Mesh('tree_bark')`（預設 `wood`/自訂 `barkMaterial`；樹皮不需 UV 特化但需有效切線）。
    - 葉片以 `InstancedMesh('tree_leaves', createLeafGeometry({length:leafLength,width:leafWidth,fold:leafFold,droop:leafDroop}), leafMaterial ?? Material.fromPreset('leaf', ...), leafCount)` 生成，**預設 `leafCount=5000`（允許 0–20000）**；葉柄：每片葉一個細小連桿（InstancedMesh `'tree_petioles'` 或合併入樹皮幾何），由枝條末端 socket 連到葉基，確保葉片不懸空。
    - 葉片朝向：葉面法線朝外/朝上（依枝條方向與太陽方向 `sunDir` 偏置，帶隨機擾動），每片葉有隨機旋轉與尺寸縮放（0.75–1.25）。
    - 顏色分類靠 `seed` 欄位（見 `procedural.wgsl` 的 `procLeaf`：`h1=fract(f32(seed)*0.6180339887)`，`h1<0.45` 暗橄欖內葉、`h3=fract(f32(seed)*0.5698402910)<0.045` 黃色老葉、其餘為亮綠外葉）：樹冠內部（距樹冠中心/主軸近、或朝內）的葉片分配暗橄欖 seed；外層受光葉分配亮綠 seed；再以 `yellowLeafRatio`（預設 0.04）挑選老葉分配黃色 seed。每個實例 seed 必須唯一（≥1）、以 f32 精度計算 hash 且落在相應分類的區間（門檻留安全邊際，如 `<0.035`、`<0.42`、`>0.50`），並透過 `leaves.setSeeds(seeds)` 設定（renderer 寫入 `instMeta.w`）。
    - `wind=true` 時 `leaves.wind = true`（renderer 會設 WIND flag 與外擴 AABB）。
    - 回傳 `Group('tree')`；`group.userData` 記錄 `{ leafCount, leafMesh, barkMesh, petioleMesh }`。
  - `createLeafCluster({ count=64, radius=0.25, seed=99, leafMaterial?, leafLength=0.11, leafWidth=0.055, wind=true } = {}) -> Group`：小灌木/葉叢（測試與展示用），葉片繞中心球狀分佈、葉柄朝內；`Group('leaf_cluster')`。

- **env_builder.js**
  - `createGround({ width=16, depth=16, thickness=0.12, bevel=0.01, bevelSegments=2, material?, y=0 } = {}) -> Mesh`：地面板（`beveledBox` pivot bottom 後平移使頂面在 `y`）；預設 `concrete`。
  - `createReflectingPool({ width=3.0, depth=2.2, rimWidth=0.14, rimHeight=0.08, basinDepth=0.1, waterDrop=0.025, bevel=0.01, bevelSegments=3, rimMaterial?, basinMaterial?, waterMaterial? } = {}) -> Group`：需 `rimHeight > waterDrop` 且 `basinDepth > waterDrop`（否則 throw，水面須高於池底）；`Group('reflecting_pool')` 含四個混凝土池沿（或單一帶孔 `beveledExtrude`）+ 池底 `Mesh('pool_basin')` + 水面 `Mesh('pool_water')`（`water: true`、材質預設 `Material.fromPreset('water', ...)`、`waterSurface=true`）；水面 y = rimHeight − waterDrop；水面尺寸 = 內緣尺寸。
  - `createStonePath({ path=[[-2,0],[0,0.2],[2,0]], slabWidth=0.62, slabLength=0.46, thickness=0.04, gap=0.07, jitter=0.03, rotJitter=0.1, bevel=0.01, bevelSegments=2, seed=7, heightFn?, material? } = {}) -> Group`：`Group('stone_path')` 內含單一 `InstancedMesh('stone_path_slabs')`，沿折線路徑等距放置踩石（每塊 `beveledBox` 石板、略有高低錯落/旋轉抖動；`heightFn` 存在時貼合高度場）；預設 `slate` 或 `stone` 材質。
  - `createGrassPatch({ bounds={ minX:-3, maxX:3, minZ:-3, maxZ:3 }, count=2000, seed=11, bladeHeight=0.14, bladeWidth=0.012, heightFn?, material?, minSpacing=0.0, wind=true } = {}) -> InstancedMesh`：葉叢（每叢為 3 片交叉/彎折三角葉片合併的 `Geometry`，約 3–6 三角形；`scatterOnHeightField` 散佈，`wind` 旗標）；預設材質基於 `leaf` preset 的草綠色（`color` 調亮）。
- **botany_builder.js（M11 修正與新增）**：
  - `createTree` 修正：主幹改為**單一連續漸細 sweep**（由根部單段路徑依 `trunkRadius` 連續錐度至第一分叉，不再以多段獨立 sweep 疊接），所有分枝基部起點內縮嵌入母枝半徑內（避免端蓋外露/接縫階差）；`leafCount = 0` 時不建立葉片與葉柄（枯枝模式，僅 `tree_bark`）。其餘參數/seed 色彩分類/回傳結構不變（既有測試須維持通過）。
  - `createSakuraTree({ seed = 7, height = 2.6, trunkRadius = 0.11, levels = 5, branchesPerLevel = 3, branchLengthDecay = 0.74, branchRadiusDecay = 0.6, blossomCount = 7000, blossomLength = 0.055, blossomWidth = 0.048, blossomFold = 0.3, blossomDroop = 0.22, petioleLength = 0.02, petioleRadius = 0.0014, leafMaterial?, barkMaterial?, wind = true, radialSegments = 8, crownSpread = 1.05 } = {}) -> Group`：以 `createSakuraTree` 專用稠密枝條＋粉紅花瓣（預設 `Material.fromPreset('sakura')`，沿用 8 三角葉片幾何縮小比例；`Group('sakura_tree')`，`userData` 同 `createTree`：`leafCount/blossomCount/leafMesh/barkMesh/petioleMesh`），花瓣分佈於整棵樹冠、帶白色/淡粉/深粉色偏（靠 `Material.color` 以實例 seed 在 `procedural.wgsl` 或 `leaf` 程序化可調；至少 80% 以上 `blossomCount` 有效實例）。
- **east_asian_builder.js（新檔；日式建築，純 CPU，非法參數 throw）**：
  - `createPagoda({ tiers = 5, baseWidth = 4.2, tierHeight = 2.3, baseTierHeight = 2.9, taper = 0.86, roofOverhang = 0.95, roofThickness = 0.14, eaveLift = 0.34, eaveCurve = 0.22, columnRadius = 0.11, railing = true, brackets = true, lanterns = true, spireHeight = 4.6, core = true, materials? } = {}) -> Group('pagoda')`：五重塔——每層：朱紅柱（`vermilion`）＋白灰泥牆（`plaster`）＋深木格柵窗（`darkWood`）＋陽台欄杆（`vermilion`）；歇山/攢尖式曲線屋頂（自訂網格：四坡/攢尖凹曲屋面 `eaveCurve` + 四角起翹 `eaveLift` + 屋脊/瓦壟細節，使用 `roofTile` 材質、厚 `roofThickness`，底面檐椽/斗拱以合併 beveledBox 排列）；每層角懸掛發光燈籠（小 lathe/球 + `emissive` 暖色材質，`lanterns`）；頂部相輪（`spire`：lathe 九輪 + 寶珠，金/銅材質）；底層石基座（`stone`/`granite`）。子物件命名：`pagoda_base`、`pagoda_tier_<i>`、`roof_<i>`、`spire` 等；`group.userData = { tiers, tierHeight, topY, spireTop }`；`materials` 可覆寫 `{ vermilion, darkWood, plaster, roof, gold, stone, lantern }`（未給用 preset）。三角面數建議 20k–120k（精細；`brackets`/`railing`/`lanterns` 可關）。
  - `createTempleHall({ width = 10, depth = 6.5, height = 4.2, roofHeight = 2.7, roofOverhang = 1.1, eaveLift = 0.32, eaveCurve = 0.25, columns = 6, wallPanels = true, steps = 4, ridgeOrnaments = true, materials? } = {}) -> Group('temple_hall')`：本堂/大殿——朱紅柱列、白壁、格柵門窗、入母屋風曲線大屋頂（`roofTile`）、正脊與鬼瓦端飾、石階、檐下斗拱；子物件 `temple_base/hall_body/roof/ridge_*/steps` 等；`userData = { width, depth, height, roofTop }`。
  - `createToriiGate({ width = 3.4, height = 3.4, pillarRadius = 0.17, topBeam = 0.34, materials? } = {}) -> Group('torii')`：朱紅鳥居——兩柱（微微內傾可選）、貫（nuki）、笠木/島木（上緣微翹曲線）、額束；`vermilion`/`darkWood`。
  - `createRedBridge({ span = 6, width = 1.7, rise = 1.15, segments = 28, railHeight = 0.85, railPosts = 9, deckThickness = 0.08, materials? } = {}) -> Group('red_bridge')`：朱紅拱橋——拱形橋面（分段 beveledBox 或 sweep 幾何）、欄杆（扶手曲線 sweep + 立柱 + 頂端寶珠）、橋墩；`vermilion` 主體、`darkWood` 橋面。
  - `createStoneLantern({ height = 1.5, baseWidth = 0.62, lightColor = 0xffc880, lightStrength = 0, material? } = {}) -> Group('stone_lantern')`：石燈籠（`lathe` 基座/竿/中台/火袋/笠/寶珠）；火袋四面開窗（發光內芯材質 `lightStrength > 0` 時 `emissiveStrength = lightStrength`，否則 0）；預設 `granite`/`stone`。
  - `createPaperLantern({ radius = 0.14, height = 0.36, color = 0xff5a3c, strength = 6, ribs = 12 } = {}) -> Mesh`：紙燈籠（lathe 略鼓筒形 + 竹骨環；發光色 × `strength`，`emissive` 材質）。
- **city_builder.js（新檔；都市，純 CPU，非法參數 throw）**：
  - `createLatticeTower({ height = 36, baseWidth = 7.5, topWidth = 1.8, segments = 16, legRadius = 0.22, braceRadius = 0.055, style = 'tokyo' | 'skytree', deckFloors = [0.36, 0.62], deckRadius = 2.2, antennaHeight = 6, materials? } = {}) -> Group('lattice_tower')`：格構塔——四腳（或三腳圓形格構）漸縮主腿 sweep、每節段水平環樑與 X 斜撐（合併或 InstancedMesh）、觀景台圓盤（多層）+ 塔身核心筒、天線桅杆；`style = 'tokyo'` 紅白分段塗裝（沿高度交替 `vermilion`/白色材質，以不同高度區段 mesh 或 material）、`'skytree'` 淺色格構 + 兩個觀景艙。細節：每段 4 面都有斜撐；`userData = { height, segments, deckHeights }`；三角面數 > 8k。
  - `createBuildingBlock({ width = 8, depth = 8, height = 22, floors = 8, floorHeight = 2.9?, style = 'office' | 'apartment' | 'shop', facadeMaterial?, windowMaterial?, ledge = 0.12, parapet = 0.5, rooftop = true } = {}) -> Group('building')`：樓宇——主體盒（混凝土/灰泥等）、每層窗帶/窗格（合併或 InstancedMesh 窗框 + 玻璃/暗窗，`windowMaterial` 可為發光窗 preset 供夜景）、層間線腳、屋頂女兒牆與設備箱；子物件 `building_body/windows/roof_details`；`userData = { width, depth, height, floors }`。
  - `createStreetLamp({ height = 6.2, armLength = 1.5, doubleArm = true, poleRadius = 0.07, headColor = 0xfff2dc, headStrength = 40, materials? } = {}) -> Group('street_lamp')`：路燈——漸細燈桿、彎曲雙臂（sweep）、燈頭（外殼 + 發光面 `emissive`）；`userData = { height, arms: [Vector3 燈頭位置...] }`（供場景放置燈源）。
  - `createTrafficLight`（可選）略。
- **landscape_builder.js（新檔；自然地形，純 CPU）**：
  - `createMountain({ radius = 60, height = 26, radialSegments = 96, rings = 48, craterRadius = 0.07, craterDepth = 0.05, ridgeNoise = 0.06, seed = 1, shoulder = 0.32 } = {}) -> Geometry`：富士山型成層火山——半徑比例 r∈[0,1] 的徑向網格；高度輪廓 `h(r) = height · (1 - r)^1.7`（凹曲錐形；`shoulder` 控制肩部弧度）＋山頂火山口微凹（`craterRadius`/`craterDepth`）＋低頻徑向山脊起伏（`ridgeNoise`，PRNG(seed) 決定性）；UV：u = 角度/2π、v = r；法線平滑 `computeNormals`、bounds 計算；底部封閉至 y=0。`userData`? 回傳 `Geometry`，`name = 'mountain'`。
  - `createPineTree` 等可選略。

### importers
- `parseOBJ(text, {mtlText?, flipV=true}) -> { root: Group, materials: Material[], warnings: string[], textureRequests: { material: Material, kind: 'albedo'|'emissive'|'normal'|'roughness', path: string }[] }`、`loadOBJ(url, opts?) -> Promise<Group>`（`opts.mtlUrl?`、`opts.flipV?`、`opts.decodeImage?`、`opts.loadTexture?`：`loadTexture(path) -> Promise<{width,height,data:Uint8Array RGBA}>` 覆寫預設載入器；`root.userData.warnings`、`root.userData.materials`、`root.userData.prismAtlases = { albedo, normal, orm } | null`）。支援 `v/vt/vn/f`（含負索引、任意多邊形三角化）、`o/g` 分組、`usemtl/mtllib`；MTL 支援 `Kd/Ks/Ns/d/Pr/Pm/Ke/Ni/illum` 與貼圖指令 `map_Kd`（albedo）、`map_Ke`（emissive）、`map_Bump`/`bump`（normal）、`map_Ns`/`map_Pr`（roughness；解析 `-s/-o/-bm` 等選項後取最後路徑 token），其餘 `map_*` 與未知指令記入 `warnings`（不靜默丟棄）。`parseOBJ` 同步、不解碼貼圖，只回傳 `textureRequests`；`loadOBJ` 非同步取得貼圖：`opts.loadTexture` 優先，否則瀏覽器端以 `fetch` + `decodeImage`（預設 `createImageBitmap` + `OffscreenCanvas`，於函式內以 `typeof createImageBitmap !== 'undefined'` 防護）解碼；Node 無解碼器時記 warning 並跳過該貼圖。貼圖以 `TextureAtlas` 打包（albedo 含 baseColor+emissive、normal、orm＝R AO 255 / G roughness / B metallic 0；無任何貼圖時 `prismAtlases = null`），`material.maps.<kind> = { rect: atlas.uvRect(key), tile: true }`（`kind` 為 `albedo`/`emissive`/`normal`；roughness 貼圖寫入 `material.maps.orm`，`textureRequests[].kind` 為 `'roughness'`）。法線：作者 `vn` 一律保留，缺 `vn` 的頂點逐頂點以 `computeNormals` 補齊；`s off`／`s 0` 時缺 vn 的面以平面法線（面內去重）；其餘 `s` 群組視為平滑。`Ke` 拆分為正規化 `emissive = Ke / max(Ke)` 與 `emissiveStrength = max(Ke)`（最終發光 `emissive × emissiveStrength = Ke`；`Ke = 0` → `emissive [0,0,0]`、strength 1）。
- `parseGLB(arrayBuffer, {decodeImage?, decodeKtx2?, atlasMaxSize=4096} = {}) -> Promise<{root, atlases:{albedo, normal, orm}|null, materials, warnings, animations, skins, lights}>`、`loadGLB(url, opts?) -> Promise<Group>`（回傳 root；`root.userData.prismAtlases = atlases`、`.warnings`、`.materials`、`.animations`、`.skins`、`.lights`）。`skins` 元素為 `SkinnedMesh` 實例；另匯出輔助函式 `readKtx2(bytes) -> { width, height, vkFormat, supercompression, levelCount, levelByteOffset, levelByteLength, data, error }`（`data` 僅在原生支援格式時為 RGBA8，其餘為 null 並以 `error` 說明）。
  - 基礎：glTF 2.0 二進位（JSON + BIN chunk）、bufferView 內嵌影像（PNG/JPEG/WebP）與 `data:` URI；`decodeImage(bytes, mimeType) -> Promise<{width,height,data:Uint8Array RGBA}>` 預設用 `createImageBitmap` + `OffscreenCanvas` 2D（必須以 `typeof createImageBitmap !== 'undefined'` 防護，Node 呼叫時若無 decoder 且含影像 → 記 warning 並跳過貼圖）；pbrMetallicRoughness（baseColor/metallic/roughness/emissive/normal/occlusion、`alphaMode`：`OPAQUE`、`BLEND` → `opacity = baseColorFactor[3]`、`MASK` → warning 降級、`doubleSided`）；節點 TRS/matrix 階層；TRIANGLES primitives 合併成每 primitive 一個 `Mesh`（同材質共用 `Material`）；法線/切線缺失時自動補齊；非 TRIANGLES、Draco、meshopt → 記入 `warnings` 並跳過該 primitive（不崩潰）。Atlas 以 `TextureAtlas`（albedo 含 baseColor+emissive、normal、orm=R AO/G rough/B metal）打包，UV 以 pixel rect 轉正規化 `[u0,v0,u1,v1]`（v 向下）。
  - KTX2：image `mimeType === 'image/ktx2'` 或 `KHR_texture_basisu`；內建解析 KTX2 容器（12-byte identifier、header、level index level 0）支援未壓縮 `VK_FORMAT_R8G8B8A8_UNORM (37)` 與 `VK_FORMAT_R8G8B8A8_SRGB (43)`（supercompressionScheme 0）直讀為 RGBA8；其餘 VK 格式（BC/ASTC/ETC）或 supercompression（BasisLZ/Zstd/UASTC）時，若提供 `decodeKtx2(bytes, { width, height, vkFormat }) -> Promise<{width,height,data:Uint8Array RGBA}>` 則委派，否則記 warning 並跳過該貼圖（不崩潰）。
  - 動畫：`json.animations[]` → `AnimationClip`（見 animation.js）；channels（translation/rotation/scale/weights，interpolation LINEAR/STEP/CUBICSPLINE）之 `track.target` 為對應節點物件；clip name = `animation.name || 'animation_<i>'`；duration = 所有 sampler input 最大時間；`root.userData.animations`。
  - 蒙皮：`json.skins[]`（joints、inverseBindMatrices）：joints 節點建立為 `Bone` 並保留於節點階層；帶 `skin` 的 mesh node → 建立 `SkinnedMesh`（讀 JOINTS_0 / WEIGHTS_0：JOINTS 支援 ubyte/ushort，WEIGHTS 支援 float 與 normalized ubyte/ushort 並正規化；缺屬性 → warning 退回一般 Mesh）；依 glTF 規範忽略 skinned mesh 節點自身變換：SkinnedMesh 掛在 root 下、local transform 為 identity、`bindMatrixInverse = invert(root.matrixWorld)`（root 建構後先 `updateMatrixWorld()`）。`root.userData.skins`。
  - Morph：primitive.targets（POSITION/NORMAL delta）→ `mesh.morphTargets`、`mesh.morphWeights`（初始值 node.weights ?? mesh.weights ?? 0）；`SkinnedMesh` 亦支援 morph + skin。
  - KHR 擴充：`KHR_materials_emissive_strength`（emissiveStrength）、`KHR_materials_transmission`（transmission）、`KHR_materials_volume`（thickness ← thicknessFactor、attenuationColor、attenuationDistance）、`KHR_materials_ior`（ior）、`KHR_materials_clearcoat`（clearcoat + clearcoatRoughness）、`KHR_materials_sheen`（sheenColor、sheenRoughness）、`KHR_materials_unlit`（近似：baseColor 移至 emissive、baseColor 黑、roughness 1、metallic 0）、`KHR_lights_punctual`（`json.extensions.KHR_lights_punctual.lights` 與 node.extensions 的 light 索引 → `Light`：type 對應 directional/point/spot、color（linear）、intensity、range、spot `angle = outerConeAngle`（度）、`penumbra = 1 − inner/outer`；Light 物件附加於對應節點（local origin），方向光/聚光以節點世界 −Z 為行進方向）。不認識的 `extensionsUsed` 記入 `warnings`。

### animation.js
- `class AnimationClip { constructor({ name = 'clip', duration = 0, tracks = [] } = {}) }`：`name`、`duration`（秒；≤ 0 時自動取所有 track 的最大 key time）、`tracks`。非法輸入 throw `PrismRT: ...`。
- Track 格式：
  - 變換軌：`{ type: 'translation' | 'rotation' | 'scale', target: Object3D | string, times: Float32Array | number[], values: Float32Array | number[], interpolation: 'LINEAR' | 'STEP' | 'CUBICSPLINE' }`。`translation`/`scale` 每 key 3 分量；`rotation` 每 key 4 分量四元數 `[x, y, z, w]`；`CUBICSPLINE` 每 key 為 `[inTangent, value, outTangent]`（3× 或 4× 分量）；`times` 必須遞增且長度與 key 數一致，否則 throw。
  - 權重軌：`{ type: 'weights', target: Mesh | string, times, values, interpolation }`；`values` 每 key 為 `weightCount`（LINEAR/STEP）或 `3 × weightCount`（CUBICSPLINE）；套用至 `target.morphWeights`（`Float32Array`，不存在時建立）。
  - `target` 為字串時以 `root.getObjectByName(name)` 解析，找不到 throw `PrismRT: animation target not found ...`（於 `clipAction()` 時解析一次）。
- `class AnimationMixer { constructor(root); clipAction(clip) -> action; update(dt) -> boolean; stopAllAction() }`：action = `{ clip, time, timeScale = 1, paused = false, loop = true, enabled = true, weight = 1, play(), stop() }`；`play()` 設 `enabled = true`、`time = 0`；`stop()` 設 `enabled = false`、`time = 0`；`update(dt)` 推進所有 enabled 且未 paused 的 action：`time += dt * timeScale`；`loop = true` 時 `time = ((time % duration) + duration) % duration`，`loop = false` 時 clamp 至 `[0, duration]`；依 interpolation 套用（LINEAR：vec componentwise lerp、rotation quaternion slerp 並 normalize、weights 逐項 lerp；STEP：取前一 key；CUBICSPLINE：Hermite `h00/h10/h01/h11`，tangent × dt，rotation 結果 normalize）。回傳本次是否有任何軌被套用（供呼叫端 `renderer.markDirty()`）；mixer 不改動矩陣、不呼叫 `updateMatrixWorld`。
- 每幀動畫流程：`mixer.update(dt)` →（有蒙皮時）`root.updateMatrixWorld(); skinnedMesh.updateSkin()` → `renderer.markDirty()`（場景有變更才重傳 GPU）。

### skinning.js
- `class Bone extends Object3D`（`isBone = true`）。
- `class SkinnedMesh extends Mesh { constructor(geometry, material, { name = 'skinned_mesh', bones = [], inverseBindMatrices, skinIndices, skinWeights, bindMatrixInverse, morphTargets = [], morphWeights = null } = {}) }`：
  - `bones: Bone[]`；`inverseBindMatrices: Float32Array`（16 × joints，column-major）；`skinIndices: Uint16Array | Uint32Array`（每頂點 4 個關節索引）；`skinWeights: Float32Array`（每頂點 4 個權重，建構時正規化為和 1，全 0 權重視為 (1,0,0,0)）；`bindMatrixInverse: Mat4`（預設 identity）；`restPositions` / `restNormals`（建構時複製 `geometry.positions/normals`；無 normals 時為 null）。
  - `updateSkin()`：`p'_i = Σ_{j=0..3} w_ij · (bindMatrixInverse · bones[skinIndices_ij].matrixWorld · inverseBindMatrices[skinIndices_ij]) · p_i`（法線以同一矩陣的上 3×3 線性部分轉換後 normalize；若無 rest normals 則完成後 `geometry.computeNormals()`）；若設有 `morphTargets`/`morphWeights`，先對 rest 套用 `rest + Σ_k w_k · delta_k` 再蒙皮；結果寫回 `geometry.positions/normals` 並重算 geometry bounds。呼叫前需先 `root.updateMatrixWorld()`。
- `applyMorphTargets(mesh)`：對一般 `Mesh`（`mesh.morphTargets: { positions?: Float32Array, normals?: Float32Array }[]`、`mesh.morphWeights`；`restPositions`/`restNormals` 於首次呼叫時自 geometry 複製並存於 mesh）套用：`geometry.positions[i] = restPositions[i] + Σ_k w_k · morphTargets[k].positions[i]`，normals 同理後 normalize，重算 bounds。`SkinnedMesh.updateSkin()` 內部先套 morph 再蒙皮。權重數不足時缺少者視為 0。

### raycaster.js / frustum.js
- `src/core/frustum.js`：`class Frustum { planes: Float32Array(24); setFromProjectionMatrix(m: Mat4) -> this; intersectsAABB(aabb: AABB) -> boolean; intersectsSphere(center: Vec3, radius: number) -> boolean; }`。`setFromProjectionMatrix` 接收 view-projection 矩陣（column-major `Mat4`，WebGPU clip z ∈ [0,1]），以 Gribb–Hartmann 法取 6 個已正規化平面 `(a,b,c,d)`（`a·x+b·y+c·z+d ≥ 0` 為內側）：x ∈ [−w,w] → `w+x`、`w−x`；y → `w+y`、`w−y`；z ∈ [0,w] → `z`（近平面）、`w−z`（遠平面）。`intersectsAABB` 保守測試：任一平面若 AABB 的全部 8 角都在負側（取正頂點/負頂點測試：`a·(x 選 max if a≥0 else min) + … + d < 0`）回傳 false。`intersectsSphere`：`a·c.x+b·c.y+c·c.z+d < −radius` 任一平面 → false。非法輸入 throw `PrismRT: ...`。
- `src/core/raycaster.js`：`class Raycaster { ray: Ray; near = 0; far = Infinity; constructor(); set(origin, direction) -> this; setFromCamera(coords, camera) -> this; intersectObject(object, recursive = true) -> Hit[]; intersectObjects(objects, recursive = true) -> Hit[]; }`。
  - `set`：origin 為 `Vec3 | [x,y,z]`，direction 為 `Vec3 | [x,y,z]`（不可零長度；正規化）。`near/far` 為世界距離範圍（Raycaster 屬性，非參數）。
  - `setFromCamera`：`coords` 為 NDC `{ x, y }`（x,y ∈ [−1,1]）；內部先 `camera.updateMatrixWorld()`，`viewProj = projection(aspect=camera.aspect) × view`，以其反矩陣 unproject `(x, y, 0)` 與 `(x, y, 1)`（z=0 近平面、z=1 遠平面，反矩陣 transformPoint 時除以 w）；`ray.origin = camera 世界位置`、`ray.direction = normalize(farPoint − nearPoint)`。
  - Hit：`{ distance, point: Vec3, normal: Vec3, object, faceIndex, uv: [u, v] | null, instanceId: number | null }`（世界空間；`normal` 單位化並面向射線；`point = origin + direction·distance`；`faceIndex` 為 geometry 三角形索引 = index 陣列 tri 索引；`uv` 以 hit 重心座標內插或 null）；結果依 `distance` 升冪排序，僅回傳 `near ≤ distance ≤ far`。非法輸入 throw。
  - 行為：`intersectObject(object, recursive)` 先對 `object`（及其子孫若 recursive）呼叫 `updateMatrixWorld()`？——實際：呼叫 `object.updateMatrixWorld()` 後遞迴走訪，跳過 `visible === false` 的節點與子樹；`intersectObjects(array, recursive)` 走訪各物件合併排序（不重複命中同一物件）。
  - Mesh 測試：世界矩陣反變換射線到 local（`invWorld.transformPoint(origin)`、`invWorld.transformDirection(dir)`，方向不重新正規化 → 參數 t 即世界距離）；BVH 快取以 `WeakMap<Geometry, { bvh, version, positionsRef, indicesRef, positionsLength, indicesLength }>` 儲存（`new BVH({ maxLeafSize: 4 }).build(positions, indices)`），快取失效條件含 `geometry.version`／陣列參照／長度改變；`BVH.intersect(ray, tMin, tMax)` 回傳 `{ t, tri, u, v }`（`tri` 為重排前三角形索引，若為重排後索引則以 `bvh.triOrder` 對應回 geometry 索引作為 `faceIndex`）。命中後 `distance = t`（世界距離）；重心 u,v → 三角形頂點（i0,i1,i2），內插 smooth normal（`geometry.normals` 存在時，權重 (1−u−v, u, v)，否則用面法線）；`uv = [(1−u−v)·uv0 + u·uv1 + v·uv2]`（`geometry.uvs` 總是存在）；世界 normal = normalize( inverse-transpose(world) · n_local )（= `n.x·(M⁻¹ column?)` — 以 `Mat4` 的 inverse transpose 變換，或用世界矩陣 inverse 後取轉置；不可直接 `transformDirection(world)`），若 `dot(normal, ray.direction) > 0` 則取負（雙面命中）。
  - InstancedMesh：對每個實例 `worldM = matrixWorld × instanceMatrix[i]`（`getMatrixAt(i)`），射線轉入實例 local 測 BVH，回傳 `instanceId = i`、normal 以 worldM 的 inverse-transpose；`count === 0` 無命中。普通 Mesh 的 `instanceId = null`。`SkinnedMesh` 使用當前 `geometry.positions`（`updateSkin()` 會遞增 `geometry.version` 自動使快取失效）；`applyMorphTargets(mesh)` 亦同。
  - 被封裝/非 Mesh 節點（Group/Light/Camera）只遞迴子孫不自身測試。

### exporters
- `src/exporters/glb_exporter.js`：`exportGLB(root, { animations = [], includeMaterials = true } = {}) -> ArrayBuffer`（GLB 2.0：12-byte header + JSON chunk 以空格補齊 4 bytes + BIN chunk 以 0 補齊；`asset.generator = 'PrismRT'`；root 非 Object3D 或 animations 非法時 throw `PrismRT: ...`）。
  - 節點：走訪 root 子樹（`traverse`）；`Mesh` → 各自 node（geometry 以當前 `geometry.positions/normals/uvs`、indices 匯出；缺 normals 先補齊、缺 uvs 補 0、缺 indices 依序；POSITION accessor 必須含 min/max；若有 `mesh.morphTargets` 則寫入 `primitive.targets`（POSITION/NORMAL 增量 accessor）與 `mesh.weights`）；`InstancedMesh` → 容器 node（保留 TRS）＋每個實例一個獨立 node（`matrix` 為實例 local matrix，共用同一 mesh；count = 0 不產生 mesh）；`SkinnedMesh` 匯出當前變形後的靜態網格（不匯出 skin）；`Group`/`Object3D` 空節點保留（TRS）；`Light` → `KHR_lights_punctual`（directional/point/spot；color、intensity、range、spot angle/penumbra；node rotation 使 −Z 對齊光行進方向）。不匯出貼圖（atlas rect 無法還原；`includeMaterials = false` 時 primitive 省略 material）。
  - 材質：`pbrMetallicRoughness.baseColorFactor = [r, g, b, opacity]`、`metallicFactor`、`roughnessFactor`、`emissiveFactor`、`alphaMode = opacity < 0.999 ? 'BLEND' : 'OPAQUE'`、`doubleSided`、`KHR_materials_emissive_strength`（strength ≠ 1 時）；非預設值時加 `KHR_materials_transmission`（transmission）、`KHR_materials_volume`（thickness、attenuationColor、attenuationDistance）、`KHR_materials_ior`、`KHR_materials_clearcoat`（clearcoat、clearcoatRoughness）、`KHR_materials_sheen`（sheenColor、sheenRoughness）；`extensionsUsed` 對應填入。
  - 動畫（可選）：`animations: AnimationClip[]` → glTF animations；translation/rotation/scale/weights tracks 以 track.target（Object3D）對應匯出 node 索引（找不到則 throw）；LINEAR/STEP 維持原佈局，CUBICSPLINE 為 glTF `[inTangent, value, outTangent]` 佈局。
  - Round-trip 契約：`parseGLB(exportGLB(scene)).root` 應還原相同數量的網格、頂點數、材質參數與 TRS 階層。

### renderer
`class PrismRT { constructor({canvas, scene, camera?, mode='pathtrace', exposure=1, tonemap='agx', maxBounces=5, sky:{...}|false, denoise:{...}|false, fog:{...}|false, ssao:{...}|false, bloom:{...}|false, resolutionScale=1, wind:{enabled,strength,speed,turbulence}, water:{scale,strength}, shadowMapSize=2048, spotShadowMapSize=1024, atlasMaxSize=4096, msaa=4, onStats?, onLost?}); await init(); start(); stop(); renderFrame(); setMode(mode); setScene(scene); setCamera(camera); setAtlases({albedo,normal,orm}); markDirty(); resetAccumulation(); resize(w,h); addPassHook(stage,fn); removePassHook(stage,fn); dispose(); get stats(); onUpdate: (dt,time)=>void; time:number; }`
- 每幀：`onUpdate` → 自動 resize（canvas.clientWidth×DPR，上限 2）→ 偵測相機矩陣/曝光/燈光/設定變更 → PT 重置累積或 hybrid 重畫陰影（燈光/場景變更才重畫）→ 編碼 pass → submit。
- `denoise` 預設 `{ enabled: true, iterations: 4, sigmaNormal: 96, sigmaDepth: 0.03, sigmaAlbedo: 0.12, blendSamples: 0 }`：`blendSamples = 0` 永遠套用降噪；`> 0` 時 `frame.denoiseMix = clamp(sampleIdx / blendSamples, 0, 1)` 隨樣本數淡回原始累積（`denoiseMix ≥ 1` 時略過降噪 pass）。
- `ssao` 預設 `{ enabled: true, radius: 0.5, intensity: 0.85, bias: 0.025, power: 1.5 }`（`false` 停用）；僅 hybrid 使用。
- `bloom` 預設 `{ enabled: true, threshold: 1.1, strength: 0.07 }`（`false` 停用）；套用於 PT 與 hybrid 的最終 blit（見 §5.8）。驗證：threshold 有限 ≥ 0、strength 有限 ≥ 0，否則 throw。
- `fog` 預設 `false`；啟用時 `{ enabled: true, density: 0.02, heightMin: 0, heightMax: 4, anisotropy: 0.4, albedo: [1,1,1] }`（見 §7 介質霧）。
- `flare` 預設 `false`；啟用時 `{ enabled: true, threshold: 1.0, strength: 0.35, arms: 6, length: 0.35, sharpness: 2.5, halo: 0.25, rotation: 0, tint: [1,1,1] }`（見 §5.9、§4.16；驗證：threshold/strength/length/sharpness/halo/rotation finite、threshold ≥ 0、strength ≥ 0、length ∈ (0, 0.6]、arms 整數 2..12、tint 為 3 個有限非負數）。BlitPass 於 bloom 後編碼 flare compute；blit 合成 `bp.reserved0 = (strength, flareW, flareH, 0)`。
- `sky` 另支援 `clouds: false | { enabled: true, coverage: 0.45, density: 0.8, scale: 1.6, speed: 0.004 }` 與 `stars: false | { enabled: true, intensity: 0.8, density: 0.6, twinkle: 0.35 }`（見 §8.5；打包進 `FrameParams.skyClouds @192`／`skyStars @208`；未啟用寫 0；非法值 throw `PrismRT: sky.clouds...`）。
- 光照順序：`sunLight` = 首個 `type === 'directional'` 且 `castShadow !== false` 的光；`_packLightData` 將其排為 `lights[0]`，其餘保持原順序；渲染器 `stats` 增加 `spotShadowCount`。
- `frustumCulling` 預設 `true`（boolean，非法 throw）：僅 hybrid 使用；`_uploadScene` 為每個 draw 記錄 `boundsWorld`（`Mesh` = geometry bounds 經 `matrixWorld`；`InstancedMesh` = 所有實例世界 bounds 聯集，風旗標外擴沿用）；`HybridPass` 每幀以相機 view-projection 建 `Frustum`，於主 pass 與 SSAO 深度預處理剔除不相交的 draw；陰影 pass 與 PT 不做剔除。`stats.culled` 為當幀被剔除的 hybrid draw 數（PT 為 0）；`stats.drawCalls` 只計實際繪製的 draw。
- `types/prismrt.d.ts` + `package.json`：`"types": "types/prismrt.d.ts"`、`exports["."] = { "types": "./types/prismrt.d.ts", "default": "./src/index.js" }`；d.ts 必須宣告 `src/index.js` 全部具名匯出（`verify_core` 逐一掃描匯出名稱存在於 d.ts）。
- `device.lost`：停止迴圈、標記 `renderer.lost = true`、呼叫 `onLost(info)`、之後 `renderFrame` 直接 throw。

## 11. 建置與測試

- `node tests/verify_core.mjs`：CPU 契約測試（math、layout 常數與 WGSL struct 欄位檢查、geometry、BVH 對照暴力法、Atlas、noise、material/presets/registry、loaders（合成 OBJ/GLB）、shader 拼接與靜態檢查、build 產物可 import、`src/` 零 UI 污染掃描、單檔打包（`dist/*.html` 零外部依賴掃描、`<script>` 逐塊 `vm.Script` 語法檢查、`--html` 通用打包與大聲失敗））。
- `node scripts/bundle.mjs`：零依賴打包（純 Node 內建模組，無 npm 套件；依靜態 `import` 相依拓撲排序，循環匯入大聲 throw）。產出：
  - `dist/prismrt.js`：單檔 ESM（factory 註冊表隔離模組作用域；`INLINED_SHADERS` 以 `JSON.stringify()` 逐項跳脫內聯全部 `.wgsl`，同時注入 `globalThis.__PRISM_INLINE_SHADERS__`；入口具名匯出攤平為 `export const`，並自動 `import` 驗證）。
  - `dist/prismrt-standalone-template.html`：空白可複製範本（內聯完整引擎 IIFE，僅底部 `// === 在這裡撰寫你的 3D 場景 ===` 區塊為範例場景）。
  - `dist/<example>.standalone.html`：`examples/*.html` 各自打包的單檔 HTML（`minimal`、`showcase_macro`、`interior_skylight`）。
  - `--lib-only`：僅產出 `dist/prismrt.js`；`node scripts/build.mjs` 為其相容委派入口。
  - `--html <輸入.html> --out <輸出.html>`：通用單檔 HTML 打包；module script 僅可從 `src/index.js` 或 `dist/prismrt.js` 具名匯入，本地 `<link rel="stylesheet">` 內聯為 `<style>`，其餘外部依賴大聲 throw。
  - 單檔 HTML 契約：不得出現外部 `<script src>`、`<link href>`、`fetch(`、ES `import ... from`、`export`、`import.meta`、`type="module"`；引擎本體包進 IIFE 並掛於 `globalThis.__PrismRT_Bundle`，場景程式以一般 classic `<script>` 的 async IIFE 執行（`const { ... } = globalThis.__PrismRT_Bundle;`）；內聯任何程式碼前把 `</script`（不分大小寫）跳脫為 `<\/script`；standalone 轉換把 `shader_loader.js` 的 `<prism-dev-fetch>` 區塊換成丟錯、把 `obj_loader.js`/`glb_loader.js` 的 `fetch(` 改為 `__prismNetFetch(`（外殼實作：僅放行 `data:` URI，其餘拒絕）；WebGPU 不可用或初始化失敗的繁體中文提示只存在於產生的 HTML 外殼（`src/` 維持零 UI）。打包器對最終輸出掃描禁止樣式並以 `vm.Script` 驗證每段 `<script>`，違規大聲 throw。
  - `shader_loader.js` 契約：`loadRaw` 優先讀 `globalThis.__PRISM_INLINE_SHADERS__`（或 `INLINED_SHADERS`）；僅在 `// <prism-dev-fetch>` … `// </prism-dev-fetch>` 標記區塊內（開發模式、無內聯表）才 `fetch(new URL(\`../shaders/${name}\`, import.meta.url))`。
- `node scripts/serve.mjs`：http://127.0.0.1:8765/ 預覽 `examples/*.html`。
- `tests/verify_gpu.html`：瀏覽器內編譯全部 WGSL、建立最小場景（PT + hybrid）回讀像素斷言（非黑、收斂、玻璃透射、降噪不抹邊）。
- 視覺驗收：`examples/showcase_macro.html`、`examples/interior_skylight.html`、`examples/minimal.html`。

## 12. 已知近似與限制（必須同步記載於 README / API.md）
- WebGPU 無硬體光追：軟體 BVH；PT 為漸進累積，內顯上高解析度需數秒～數十秒收斂。
- SSS、Dispersion、多散射能量補償、Wind（射線位移）、Thin translucency、À-Trous 皆為近似。
- Atlas 現已生成 mip 鏈（M12）；PT 仍以亞像素抖動累積抗鋸齒，hybrid 以 4x MSAA + mip 自動選級。hybrid 無陰影的點光（spot 最多 4 盞有陰影）、無真實折射（以 Fresnel 反射 + alpha 混合近似）、無物理景深；SSAO 為螢幕空間近似（僅 opaque 深度、乘於最終顏色）；hybrid 環境光 IBL 由解析天空預濾波而來（非外部 HDRI），僅靜態、不隨時間/場景動態更新；PT 不套用 IBL。
- M13 glTF `KHR_texture_transform` 的 scale/offset/rotation 已解析並存入 `material.uvMatrix` / `uvRotation` 與 `maps[key].uv*`；renderer/shader 現階段僅消費全域 `uvScale/uvOffset`（即 scale+offset 生效），rotation 數據保留於材質但未參與 GPU 取樣（已知限制）。
- M13 膠囊-AABB 重疊與膠囊碰撞解析為沿線段取樣近似（`samples` 越大越精確），非解析解。
- M14 LOD 為獨立 CPU 模組，renderer 尚未自動消費；需由应用每幀對 `LODGroup.update(camera.position, frustum)` 並套用回 mesh。視覺回歸腳本需 Playwright + Chrome（環境未安裝時給提示，不自動安裝）。
- glTF：靜態網格（TRIANGLES）、PNG/JPEG/WebP 與未壓縮 RGBA8 KTX2 貼圖、OPAQUE/BLEND（MASK 降級）；動畫、蒙皮（CPU LBS）、morph target、`KHR_materials_*`（transmission/volume/ior/clearcoat/sheen/unlit/emissive_strength）與 `KHR_lights_punctual` 已支援；不支援 Draco、meshopt、block-compressed 或 Basis/UASTC KTX2（需 `decodeKtx2` hook）、非 TRIANGLES primitive、相機、`KHR_texture_transform`（記 warning 或跳過）。
- OBJ：MTL 顏色/純量與 `map_Kd`/`map_Ke`/`map_Bump`/`map_Ns`/`map_Pr` 貼圖（需瀏覽器影像解碼器或 `loadTexture` hook）；其餘貼圖與未知指令記入 warnings。
- 動畫、蒙皮、morph target 以 CPU 更新幾何後由呼叫端 `renderer.markDirty()` 重新上傳 GPU（無 GPU skinning）；大量頂點即時蒙皮效能有限。
- `exportGLB` 不匯出貼圖與 skin（`SkinnedMesh` 匯出當前變形後的靜態網格）。
- Raycaster 為 CPU 射線拾取（BVH 快取；蒙皮/變形後需 geometry.version 失效）；Frustum culling 僅作用於 hybrid 逐 draw 世界 AABB（保守測試，無遮擋剔除）；`types/prismrt.d.ts` 為手動維護的型別宣告，需與 `src/index.js` 同步。
- 程序化雲層／星空為 `skyRadiance` 內的解析疊加近似（非體積光線行進），雲不投射陰影、不遮蔽太陽盤面；flare 為螢幕空間星芒近似（非物理鏡頭模型）。
- M11 新幾何 builders（五重塔／本堂／鳥居／拱橋／石燈籠／格構塔／樓宇／路燈／山體）為程序化精細模型，非掃描或手工美術資產，細節密度以程式參數控制。
