# PrismRT

> **已結束維護（已封存 / Archived）** — 本專案不再維護，可能仍有未修正的錯誤；使用前請先閱讀 [STATUS.md](STATUS.md) 的風險清單。
>
> **Unmaintained / Archived** — This project is no longer maintained and may still contain bugs. Read [STATUS.md](STATUS.md) for known risks before use.

![PrismRT showcase（hybrid 模式）](docs/showcase_hybrid.jpg)

零依賴、零 UI 的純 ES Modules WebGPU 3D 渲染函式庫。內建漸進累積 Compute Shader 路徑追蹤（PBR + NEE/MIS + G-Buffer À-Trous 降噪 + 物理天空 + 薄透鏡景深）與即時混合光柵模式（GPU Instancing + 陰影貼圖 + 共用 Uber BSDF）。

- 不依賴 Three.js / Babylon.js / gl-matrix / CDN / 任何 runtime npm 套件（`package.json` dependencies 為空）
- `src/` 內不建立任何 DOM、控制面板或按鈕；範例頁面自行處理鍵盤快捷鍵與提示文字
- 所有幾何、材質、微表面紋理、舊化、植被與環境皆可程式化生成，無需外部資產
- 所有 GPU struct byte layout、binding、材質語意以 [AGENTS.md](AGENTS.md) 為唯一事實來源；完整 API 見 [API.md](API.md)

## 適用場景、優勢與缺點

### 適合的場景

- **程式化生成、零外部資產的視覺展示**：幾何、材質、微紋理、舊化、植被、天空皆可程式化生成，適合展示「用程式畫出寫實畫面」的技術演示、作品集、GitHub Pages 首頁。
- **單檔離線交付**：可打包成零依賴的單一 HTML（`file://` 可開），適合傳給別人、內嵌到簡報或作為可分享的互動作品；不需要建置工具或 npm 安裝。
- **WebGPU / 路徑追蹤教學與實驗**：原始碼即為 WebGPU Compute + WGSL 的實際範例（BVH、NEE/MIS、À-Trous、色調映射、Atlas mip、IBL 預濾波），契約集中在 `AGENTS.md`，適合作為學習或修改的起點。
- **需要「最終畫質 + 即時預覽」雙模式的專案**：PT 負責高品質最終幀，hybrid 負責即時預覽，兩者共用材質/BxDF/圖集與緩衝，適合反覆調整場景後產圖的工作流。
- **嵌入零依賴專案**：只要現代瀏覽器有 WebGPU，複製 `dist/prismrt.js` 即可用；不引入任何 runtime 套件。

### 不適合的場景

- **需要硬體光線追蹤或超大場景**：沒有硬體 RT，PT 使用 CPU SAH BVH（BLAS + TLAS）；場景過大時 BVH 建立與記憶體開銷明顯，不適合大規模場景。
- **行動裝置 / 低功耗即時 60 FPS**：PT 為漸進累積，高解析度需數秒至數十秒收斂；hybrid 雖即時但功能較精簡；不適合要求穩定高幀率的遊戲或 AR/VR。
- **需要完整 DCC / 通用引擎功能**：`src/` 刻意零 UI、無編輯器、無場景序列化格式；沒有關卡編輯、材質節點圖、動畫時間軸介面，需自行撰寫程式與外殼。
- **依賴真實折射 / 全域照明 / 真實鏡頭模型的工作流**：玻璃折射為 Fresnel 近似（hybrid）或薄片單介面/吸收（PT）；無真 GI 探針；無運動模糊/真實鏡頭模型。**外部 HDRI 環境圖已支援（M16）：** `sky: { hdri: urlOrParsed }`（Radiance `.hdr` RGBE）取代解析天空，供 PT、hybrid 可見天空與 IBL 預濾波使用；單檔模式只接受 data: URI。
- **重型 glTF 資產管線**：不支援 Draco / meshopt / block-compressed 或 Basis/UASTC KTX2、非 TRIANGLES 圖元；`KHR_texture_transform` 的 rotation 尚未接入 GPU 取樣。
- **需要 WebGL 回退**：僅支援 WebGPU；舊瀏覽器或無 `navigator.gpu` 環境無法使用（單檔外殼會顯示提示）。

### 優點

- **真正零依賴**：`package.json` dependencies 為空，不依賴 Three.js / gl-matrix / CDN；`src/` 零 DOM、零 UI。
- **契約驅動、可維護**：所有 struct byte layout、binding、材質語意先寫入 `AGENTS.md` 再改程式，降低 GPU/CPU 不同步的風險。
- **單檔分發**：`scripts/bundle.mjs` 把全部模組與 13 份 WGSL 內聯成單一 HTML，掃描保證零外部請求、相容 `file://`。
- **雙模式共用同一份資料**：PT 與 hybrid 共用頂點/實例緩衝、材質、程序化與色調映射，切換成本低。
- **程式化內容豐富**：多種幾何生成器、材質 preset、13 種程序化微紋理、舊化、日式/城市/地形 builders、雲層/星空/flare、碰撞與 LOD。
- **完備的驗證**：CPU 契約測試（53 組）、瀏覽器 GPU 測試（19 組）、`verify_m13`/`verify_m14`、性能基準、視覺回歸框架與 CI。

### 缺點

- **WebGPU only**：無 WebGL fallback，browser/平臺支援受限。
- **無硬體 RT**：PT 收斂時間與場景規模正相關；CPU BVH 需隨幾何變動重建。
- **多處近似**：SSS、色散、多散射能量補償、介質霧（單次散射 + 均勻 slab）、雲/星/flare、SSAO、玻璃折射皆為近似。
- **無作者工具**：零 UI 設計意味著所有場景都要寫程式；d.ts 手動維護，新增公開匯出需同步更新。
- **部分 glTF 限制**：見上「不適合的場景」；`KHR_texture_transform` rotation 與 M14 LOD 的 renderer 整合仍待完成（詳見「已知近似與限制」）。


## 分享與使用（單檔 HTML／GitHub Pages／函式庫）

- **單一 HTML 檔直接分享**：`dist/showcase_macro.standalone.html`、`dist/interior_skylight.standalone.html`、`dist/minimal.standalone.html` 皆零外部依賴，可直接傳給別人、用支援 WebGPU 的 Chrome／Edge 打開（`file://` 亦可）。空白起點：`dist/prismrt-standalone-template.html`。
- **GitHub Pages**：倉庫根目錄的 `index.html` 為首頁（含預覽圖、單檔下載連結與優缺點摘要）；公開倉庫並啟用 Pages（main / root）後即可用 `https://alanchan-io.github.io/PrismRT/` 分享。
- **在自己的專案用 PrismRT**：複製 `dist/prismrt.js`（單檔 ESM，具名匯出全部 API）或發布為 npm 套件；亦可透過 jsDelivr 載入 `https://cdn.jsdelivr.net/gh/alanchan-io/PrismRT@main/dist/prismrt.js`。
- 備註：`http://127.0.0.1:8765` 只綁定本機；區網 IP 的 HTTP 不是安全來源，Chrome 不會提供 `navigator.gpu`，請改用單檔 HTML 或 HTTPS（Pages）。

## 快速開始

```powershell
# 啟動零依賴靜態伺服器（http://127.0.0.1:8765/）
node scripts/serve.mjs

# CPU 契約測試（layout、math、geometry、BVH、Atlas、noise、material、scene、controls、shaders）
node tests/verify_core.mjs

# 單檔打包：dist/prismrt.js（ESM）+ 空白範本 + examples 全部單檔 HTML
node scripts/bundle.mjs
```

**在 GitHub 上直接開啟（推薦）**——以下是已打包的單檔 HTML，點開或下載後雙擊以 `file://` 開啟皆可，**不需伺服器**：

- [dist/minimal.standalone.html](dist/minimal.standalone.html) — 約 40 行的最小路徑追蹤場景
- [dist/showcase_macro.standalone.html](dist/showcase_macro.standalone.html) — 綜合微距驗收場景（建築、金屬、玻璃、水景、5000 葉樹木）
- [dist/interior_skylight.standalone.html](dist/interior_skylight.standalone.html) — 室內天窗美術館（木地板、灰泥牆、色溢、吊燈、翡翠 SSS、吸收玻璃器皿）
- [dist/photoreal_garden.standalone.html](dist/photoreal_garden.standalone.html) — 高畫質日式庭園（五重塔、鳥居、櫻花、反射水池、遠山；4 視角）

**本機開發版（僅本機有效）**——需先執行上面的 `node scripts/serve.mjs`，再開 `http://127.0.0.1:8765/`。此 URL 只綁定你自己的機器，GitHub 訪客請改用上面的單檔版：

- `examples/minimal.html` / `examples/showcase_macro.html` / `examples/interior_skylight.html` / `examples/photoreal_garden.html`
- `tests/verify_gpu.html` — 瀏覽器內 GPU 契約測試（WGSL 編譯 + 數值回讀斷言）

最小用法：

```html
<script type="module">
  import { PrismRT, Scene, Camera, Light, Mesh, Material, OrbitControls, createPlane, createBeveledBox } from '../src/index.js';
  // 打包後可改為：import { ... } from '../dist/prismrt.js';

  const canvas = document.querySelector('canvas');
  const scene = new Scene();
  const camera = new Camera({ fov: 38, position: [1.8, 1.25, 2.6], target: [0, 0.55, 0] });
  scene.add(camera);
  scene.add(new Mesh(createPlane({ width: 12, depth: 12 }), Material.fromPreset('concrete')));
  const light = new Light('directional', { color: 0xfff1dc, intensity: 4.2, position: [4, 6, 3], target: [0, 0, 0] });
  scene.add(light);

  const renderer = new PrismRT({ canvas, scene, camera, exposure: 1.0, maxBounces: 5 });
  await renderer.init();
  const controls = new OrbitControls(camera, canvas, { target: camera.position.clone().set(0, 0.5, 0) });
  renderer.onUpdate = (dt) => controls.update(dt);
  renderer.start();
</script>
```

## 單一 HTML 獨立模式（Standalone）

不需伺服器、不需外部 JS / CSS / WGSL 請求：整個 PrismRT 引擎（全部模組 + 13 份 WGSL）與場景程式內聯成**一個 HTML 檔**，可雙擊以 `file://` 開啟或單檔分享。`src/` 本身仍維持零 UI；WebGPU 不可用或初始化失敗時的繁體中文提示只存在於產生的 HTML 外殼。

```powershell
# 一次產生 dist/prismrt.js、空白範本與 examples 全部單檔 HTML
node scripts/bundle.mjs

# 僅產生單檔 ESM 函式庫 dist/prismrt.js（node scripts/build.mjs 為相容入口）
node scripts/bundle.mjs --lib-only

# 把自己寫的頁面（引入 src/index.js 或 dist/prismrt.js）壓成單一 HTML
node scripts/bundle.mjs --html examples/showcase_macro.html --out dist/showcase_macro.standalone.html
```

產物（`dist/`）：

| 檔案 | 說明 |
|---|---|
| `dist/prismrt.js` | 單檔 ESM 函式庫（多頁專案 `import` 用；174 個具名匯出、約 913 KB） |
| `dist/prismrt-standalone-template.html` | 空白可複製範本：已內聯完整引擎，只改 `// === 在這裡撰寫你的 3D 場景 ===` 區塊即可開新專案 |
| `dist/minimal.standalone.html` | `examples/minimal.html` 的單檔版 |
| `dist/showcase_macro.standalone.html` | `examples/showcase_macro.html` 的單檔版（5 視角、快捷鍵完整保留） |
| `dist/interior_skylight.standalone.html` | `examples/interior_skylight.html` 的單檔版（4 視角完整保留） |
| `dist/photoreal_garden.standalone.html` | `examples/photoreal_garden.html` 的單檔版（高畫質交付場景，4 視角完整保留） |

複製範本開始新專案：

```powershell
Copy-Item dist/prismrt-standalone-template.html my_scene.html
```

打開 `my_scene.html`，搜尋 `// === 在這裡撰寫你的 3D 場景 ===`，改幾行建立自己的幾何、材質、相機與燈光即可；常用符號已從 `globalThis.__PrismRT_Bundle` 解構（其餘匯出可用 `__PrismRT_Bundle.<名稱>` 取得）。

打包保證（由 `scripts/bundle.mjs` 自我掃描 + `tests/verify_core.mjs` 驗證）：

- **零外部依賴**：生成物不含 `<script src>`、`<link href>`、`fetch(`、ES `import ... from`、`export`、`import.meta`、`type="module"`。
- **`INLINED_SHADERS`**：全部 `.wgsl` 以 `JSON.stringify()` 逐項跳脫成對照表（不用範本字串硬塞，反引號、`${`、反斜線皆安全），`shader_loader.js` 優先讀取，只有開發模式才 `fetch`。
- **`</script>` 跳脫**：內聯任何 JS / WGSL 前，`</script`（不分大小寫）一律替換為 `<\/script`。
- **拓撲排序**：依靜態 `import`／re-export 相依排序並偵測循環匯入，factory 註冊表隔離作用域。
- **相容 `file://`**：引擎包成 IIFE 掛在 `globalThis.__PrismRT_Bundle`，場景以一般 `<script>` 的 async IIFE 執行，避開 `import.meta.url`、頂層 `await` 與模組 CORS 限制。
- **單檔模式網路限制**：`loadOBJ` / `loadGLB` 僅放行 `data:` URI（模型以 data URI 內嵌），一般外部 URL 會大聲丟錯。
- **通用 `--html` 限制**：module script 僅可具名匯入 `src/index.js` 或 `dist/prismrt.js`；本地 `<link rel="stylesheet">` 自動內聯為 `<style>`；外部樣式表、外部 `<script src>`、`fetch(`、未知匯出等一律 throw。

若在瀏覽器以 `file://` 開啟時 WebGPU 被停用，或瀏覽器過舊，單檔 HTML 外殼會顯示繁體中文說明，提醒改用支援 WebGPU 的最新版 Chrome / Edge / Firefox / Safari，或改以 `http://localhost` 開啟（例：`node scripts/serve.mjs` 後開 `http://127.0.0.1:8765/`）。

## 兩種渲染模式

| 模式 | 說明 | 適用 |
|---|---|---|
| `pathtrace`（預設） | Compute Shader 漸進累積路徑追蹤：Uber BSDF（GGX + 多重散射能量補償、各向異性、Clearcoat、Sheen、玻璃透射/吸收/色散、薄透射、SSS 近似、Emission）、NEE + MIS（解析燈光 + 發光三角形 CDF）、Russian roulette、firefly clamp、G-Buffer、À-Trous 降噪、物理天空、薄透鏡景深 | 最終畫質、微距驗收、離線式渲染 |
| `hybrid` | GPU Instancing 前向光柵：方向光陰影貼圖（3×3 PCF、法線/斜率偏移）、4x MSAA HDR 目標、透明混合、共用同一份材質/程序化/BxDF 著色函式與 `blit` 色調映射、天空背景 | 即時預覽、低功耗裝置 |

`renderer.setMode('pathtrace' | 'hybrid')` 可隨時切換。兩模式共用同一份頂點/索引/實例緩衝與 BVH `triOrder`。

## 核心能力（對應五大品質支柱）

### 1. 幾何保真
- `createBeveledBox`（圓角盒投影法）、`createLathe`、`createSweep` / `createTube`（平行移動框架）、`createBeveledExtrude`（ear clipping + 孔洞橋接 + 倒角剖面）、`createHoledWall`、`createCylinder`、`createSphere`、`createTerrain`、`createPlane`
- `mergeGeometries`、`transformGeometry`（inverse-transpose 法線、鏡像翻轉纏繞）、`scatterOnHeightField`（最小間距 + 法線限制）、`filterByMinSpacing`、`snapToHeight`、`evaluateHeightFieldNormal`
- 離散曲率 `computeCurvature`（+凸 −凹）與 `computeTangents`（vec4 手性）
- `InstancedMesh`（逐實例矩陣、seed、wind 旗標）與 `attachToSocket` 錨定
- Builders：`createPavilion`、`createStaircase`、`createWindowFrame`、`createWallPanel`；`createScrewGeometry`、`createScrewArray`、`createMetalPanel`、`createGlassware`；`createLeafGeometry`（恰好 8 三角、主脈 V 折 + 垂墜）、`createTree`（遞迴分枝、葉柄錨定枝條、預設 5000 葉、向陽亮綠/內層暗橄欖/約 4% 黃色老葉）、`createLeafCluster`；`createGround`、`createReflectingPool`、`createStonePath`、`createGrassPatch`

### 2. 微表面與圖集
- `TextureAtlas`：RGBA8 Shelf Packing、padding ≥ 2 texel、溢出大聲 throw；三張圖集 albedo / normal / orm；**M12** 生成完整 mip 鏈（每級 2×2 box downsample、最多 8 級、tile 內縮避免滲色）
- Shader 端 `atlasSample(..., lod)` / `atlasSampleAuto` 以 4 次 `textureLoad` 手動雙線性（texel 中心內縮），支援 repeat/clamp（`tile` 旗標），永不跨 tile 滲色；PT 固定 lod=0，hybrid 以導數自動選級
- 可平鋪 3D 噪聲體積（`generateNoiseVolume`：低/中/高頻 FBM + Worley F1）
- 13 種內建程序化微紋理（清水模板縫/對拉孔/砂孔、木年輪/纖維/導管、拉絲金屬、織紋、石材、瀝青、土壤、苔蘚、灰泥、葉脈/色偏、玻璃微塵水漬、陶瓷釉面、翡翠絮紋），triplanar 世界空間評估 + 微凹凸有限差分法線
- 程序化舊化：縫隙髒污、稜角磨損、底部潮濕、刮痕；`microBump` 微凹凸
- `parseGLB` / `loadGLB`：內嵌 PNG/JPEG/WebP 與未壓縮 RGBA8 KTX2 貼圖自動解碼並打包進三張圖集；動畫（translation/rotation/scale/weights，LINEAR/STEP/CUBICSPLINE）、蒙皮（Bone + `SkinnedMesh` CPU LBS）、morph target、`KHR_materials_*`（transmission/volume/ior/clearcoat/sheen/unlit/emissive_strength）與 `KHR_lights_punctual`（direction/point/spot 燈光）；**M13** 另支援 sparse accessor、共享 node 與 `KHR_texture_transform`（scale/offset/rotation 解析並存入材質；rotation 尚未接入 GPU 取樣）；`decodeKtx2` hook 支援壓縮 KTX2
- `parseOBJ` / `loadOBJ`：MTL 貼圖 `map_Kd` / `map_Ke` / `map_Bump` / `map_Ns` / `map_Pr` 自動打包進圖集（`loadTexture` hook 或瀏覽器預設解碼器）
- `AnimationClip` / `AnimationMixer`（CUBICSPLINE Hermite、四元數 slerp、權重回寫）、`Bone` / `SkinnedMesh` / `applyMorphTargets`（CPU 變形後 `renderer.markDirty()` 重傳）
- `exportGLB(root, { animations })`：匯出 GLB 2.0（TRS 階層、幾何、材質、`KHR_materials_*`、`KHR_lights_punctual`、動畫、InstancedMesh 展開）

### 3. 統一 Uber BSDF
- Disney/GGX（各向異性 αt/αb、Smith height-correlated G、Schlick Fresnel、多散射能量補償近似）
- Clearcoat 獨立 GGX 層、Sheen Charlie 絨毛層
- 透射：精確 Fresnel、roughness 微法線擾動、薄片玻璃（單介面、`thickness>0`、Beer-Lambert 吸收）、實體介面追蹤（`thickness=0`、介質內距離吸收、TIR）、色散（RGB 通道隨機 IOR 偏移）
- 薄透射（背面 Lambert）、SSS 近似、自發光（相機射線全額、非相機射線 MIS；emissive 貼圖）、`opacity < 1` 隨機覆蓋（PT）／預乘 alpha（hybrid）
- 切線空間法線貼圖（`normalScale`、`normalRect`）

### 4. 精度與降噪
- 距離自適應射線 epsilon：`eps(p, t) = max(1e-5, (|p|₁ + t) · 2e-6)`
- 逆向轉置法線、切線手性依行列式修正
- 亞像素 R2 抖動 + 每像素隨機旋轉、乒乓累積（rgba32float）
- À-Trous 小波降噪：5×5 B3 核心、世界法線/線性深度/albedo/區塊亮度變異數邊緣停止權重、albedo 解調（demodulation）避免抹除螺絲、板縫、木紋、葉片輪廓；預設持續套用（`blendSamples: 0`），設正整數時隨樣本數 `denoiseMix` 平滑淡回原始累積
- 解析 Rayleigh + Mie 單散射天空 + 物理太陽盤面 `sunDiscRadiance`（與方向光 NEE 能量守恆；PT 相機直視／鏡面反射、hybrid 天空背景皆可見）、AgX 與 Khronos PBR Neutral 色調映射、手動 sRGB 編碼
- 功率加權多解析燈 NEE（依 `luminance(light.color)` 選燈，貢獻乘 `totalPower / p_i`）
- PT 介質霧（`fog` 選項）：水平 slab 均勻介質、自由飛行散射事件、HG 相位取樣與散射 NEE、解析穿透率乘入 `traceShadow`
- Bloom（`bloom` 選項，PT 與 hybrid 共用）：HDR 亮部擷取（soft-knee 門檻）+ 三輪可分離 9-tap Gaussian，blit 前合成
- Hybrid 進階：最多 4 盞 spot 透視陰影（3×3 PCF）、方向光 texel 尺度自適應偏移、SSAO（深度預處理 → 半球核 compute → composite）、**M12 真 IBL**（`ibl_prefilter.wgsl` 從解析天空預濾波 GGX specular 多 mip + irradiance，替代 M11 多點天空取樣近似；僅 hybrid）
- **M11**：flare 螢幕空間星芒（24 步星芒 + 8 方向 halo，blit 合成）；程序化天空雲層與星空；日式/城市/地形 builders
- **M13 碰撞系統**（`collision.js`）：AABB/球/膠囊重疊、`CollisionWorld` proxy、`sweepSphere`（Raycaster/BVH 精確求交）、`resolveSphere`/`resolveCapsule`（取樣近似）
- **M14 LOD**（`lod.js`）：依相機距離選級 + M10 視錐剔除、純 CPU；含性能基準、視覺回歸框架與 CI
- 方向光/點光/聚光燈/自發光面積光；薄透鏡景深（`aperture`、`focusDistance`）
- `OrbitControls`：近裁剪自適應（`near = clamp(radius·0.05, 0.0005, baseNear)`）、速度隨半徑縮放、阻尼與 `onMacroChange` 回呼

### 5. 擴充性
- `registerMaterialPreset(name, paramsOrFactory)`、`Material.fromPreset(name, overrides)`
- `registerProceduralTexture(name, { wgsl })`（ID ≥ 64，`fn prismProc_<name>(p, n, curv, seed) -> ProcSample`，版本遞增使 shader 快取失效）
- `registerGeometryGenerator(name, fn)` / `createGeometry(name, params)`
- Wind 擺動：世界空間位移（`bvh.wgsl` 的 `windOffset` 換回 local 空間與 `hybrid.wgsl` 的 `windSway` 同一公式）+ CPU AABB 外擴，無需重建 BVH 或每幀上傳實例矩陣
- 水波紋：`waterRippleNormal` 擾動世界空間著色法線（反射/折射共用）
- `renderer.addPassHook(stage, fn)`：`beforePathtrace / afterPathtrace / beforeDenoise / afterDenoise / beforeBlit / afterBlit / beforeShadow / beforeHybrid / afterHybrid`
- CPU 射線拾取 `Raycaster`（BVH 快取、`setFromCamera`、Mesh/InstancedMesh/SkinnedMesh/Group 遞迴、世界法線/UV/`instanceId`）與 `Frustum`（Gribb–Hartmann 六平面剔除）；**M13 碰撞系統**（AABB/球/膠囊、`CollisionWorld`、`sweepSphere`、`resolveSphere`/`resolveCapsule`）與 **M14 LOD**（距離選級 + 視錐剔除）
- Hybrid 視錐體剔除（`frustumCulling` 預設開啟，逐 draw 世界 AABB；`stats.culled`／`drawCalls` 反映實際繪製）
- TypeScript 型別宣告 `types/prismrt.d.ts`（涵蓋全部 174 個具名匯出，含 M12 IBL / M13 碰撞 / M14 LOD；`package.json` `types` / `exports` 已設定）

```js
import { PrismRT, registerProceduralTexture } from './src/index.js';

registerProceduralTexture('honeycomb', {
  wgsl: `fn prismProc_honeycomb(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample {
    let q = abs(fract(p.xz * 20.0) - 0.5);
    let h = 1.0 - smoothstep(0.35, 0.48, max(q.x, q.y));
    return ProcSample(vec3f(0.86 + 0.2 * h), h, 0.05, 0.85 + 0.15 * h);
  }`,
});
// new Material({ procedural: 'honeycomb', ... })
```

## 範例

| 檔案 | 內容 | 快捷鍵 |
|---|---|---|
| `examples/minimal.html` | 約 40 行：混凝土地面、拉絲金屬圓角盒、翡翠花瓶、吸收玻璃球，路徑追蹤 | 滑鼠軌道控制 |
| `examples/showcase_macro.html` | 綜合驗收：混凝土 + 木構亭、鋁框玻璃、反射水池、5000 葉樹木、石板路、草地、拉絲金屬螺絲陣列、布藝坐墊、吸收玻璃器皿 | `1`–`5` 視角（全景 / 葉片微距 / 建築接縫微距 / 金屬螺絲微距 / 玻璃水景微距）、`M` 切換 pathtrace/hybrid、`T` 循環時段、`F` 開關風、`W A S D`/方向鍵 移動、`R` 重置視角 |
| `examples/interior_skylight.html` | 室內天窗美術館：木地板、灰泥牆、彩色牆面色溢、線性發光吊燈、拉絲金屬、翡翠 SSS、吸收玻璃器皿 | `1`–`4` 視角（全景 / 翡翠 / 玻璃器皿 / 色溢全景）、`M` 模式、`T` 時段／燈光、`R` 重置 |
| `examples/photoreal_garden.html` | **M11–M14 高畫質交付場景**：五重塔、鳥居、紙/石燈籠、櫻花樹、常綠樹、反射水池、石板路、草地、遠山；PT 模式、AGX、8 bounces、全解析度、雲層／星空／Bloom／flare／霧／風／水波，約 69 萬三角面 | `1`–`4` 視角（全景 / 塔與櫻花 / 水面倒影 / 燈籠特寫）、`M` 切模式、`R` 重置、`F` 風 |

## 測試與驗證

- `node tests/verify_core.mjs` — 53 組 CPU 契約測試：WGSL struct byte layout 對照 `gpu_buffer.js`、math、BufferWriter、material/presets/aliases/registry、scene/sockets、10 種幾何生成器（纏繞、法線、切線、曲率、倒角面積守恆、孔洞）、BVH/TLAS 對照暴力法、Atlas shelf packing/padding/overflow、noise 可平鋪性、OrbitControls（旋轉/縮放/平移/鍵盤/雙指/重置/自適應 near/dispose）、shader 組裝（含 M8 霧/太陽盤面/功率加權符號）與自訂注入、4 組 builders、OBJ/GLB importers（含 Ke 拆分、s off 平面法線、percent data URI）、Light/Material 嚴格驗證、M9 動畫/蒙皮/morph/glTF 擴充/KTX2/OBJ 貼圖/exportGLB round-trip、M10 Frustum/Raycaster/Geometry.version/hybrid 剔除契約/TypeScript d.ts 匯出覆蓋、build 產物可 import、`src/` 零 UI 污染掃描、單檔 HTML 掃描（零外部依賴 + `<script>` 逐塊 `vm.Script` 語法檢查 + 模板標記）與 `--html` 通用打包／大聲失敗測試
- `tests/verify_gpu.html` — 19 組瀏覽器 GPU 契約測試：9 個 WGSL entry 全編譯（含 flare / ibl）、PT Lambert 平面解析亮度、albedo 比例與收斂、吸收玻璃 Beer-Lambert、À-Trous 降噪（高頻變異下降 + 紅藍邊界不抹除）、Hybrid HDR/陰影/MSAA/切換、Hybrid 玻璃色調、物理天空、Hybrid spot 透視陰影、SSAO、Opacity（PT 隨機覆蓋 / Hybrid 預乘混合）、Bloom、Fog 純吸收與散射、多燈功率加權 NEE、太陽盤面（PT + Hybrid）、生命週期
- `node scripts/bundle.mjs` — 產出 `dist/prismrt.js`、`dist/prismrt-standalone-template.html`、`dist/*.standalone.html` 並自動 import 驗證；`node scripts/build.mjs` 為僅打包 ESM 的相容入口

## 已知近似與限制

- WebGPU 無硬體光線追蹤：使用 CPU SAH BVH（BLAS + TLAS），PT 為漸進累積；內顯高解析度需數秒至數十秒收斂
- SSS、色散、多散射能量補償、Wind（世界空間射線位移）、薄透射、À-Trous、介質霧（單次散射 + 均勻 slab）皆為近似
- Atlas 現已生成 mip 鏈（M12）；PT 固定 lod=0 並依亞像素累積抗鋸齒，hybrid 以 4x MSAA + 導數自動選級；每級 tile 內縮避免跨 tile 滲色
- Hybrid：點光無陰影（方向光 + 最多 4 盞 spot 有 PCF 陰影）；玻璃以 Fresnel 反射 + 加權 alpha 混合近似（無真實折射/吸收路徑）；SSAO 為螢幕空間近似（僅 opaque 深度）；M12 IBL 由解析天空預濾波而來（非外部 HDRI、僅靜態不隨時間/場景更新），PT 不套用 IBL；不套用介質霧；無物理景深、無全域照明
- `thickness > 0` 薄片玻璃視為單一介面：封閉薄殼僅吸收一次並跳過同實例背面
- 介質霧僅 PT：均勻水平 slab、無體積陰影貼圖（以 `traceShadow` 解析穿透率近似）、散射 NEE 僅解析燈光（發光體靠路徑命中）
- glTF：靜態網格（TRIANGLES）、PNG/JPEG/WebP 與未壓縮 RGBA8 KTX2 內嵌貼圖、`OPAQUE` 與 `BLEND`（對應 `opacity`）；`MASK` 降級並記錄 warning；動畫、蒙皮（CPU LBS）、morph target、`KHR_materials_*` 與 `KHR_lights_punctual` 已支援；**M13** 另支援 sparse accessor、共享 node 與 `KHR_texture_transform`（scale/offset 生效；rotation 數據已解析並保留於材質，但未接入 GPU 取樣）；不支援 Draco / meshopt / block-compressed 或 Basis/UASTC KTX2（需 `decodeKtx2` hook）、非 TRIANGLES 圖元、相機
- M13 碰撞：膠囊-AABB 與膠囊解析為沿線段取樣近似（`samples` 越大越精確），非解析解
- M14 LOD：為獨立 CPU 模組，renderer 不自動消費；需應用每幀呼叫 `LODGroup.update(camera.position, frustum)` 並套用回 mesh；視覺回歸需 Playwright + Chrome（環境未安裝時給提示，不自動安裝）
- OBJ：僅基礎 MTL（顏色與純量），貼圖與未知指令記入 `warnings`
- 天空為解析單散射近似（非大氣路徑追蹤）；程序化雲層／星空為 `skyRadiance` 內的解析疊加近似（非體積光線行進），雲不投射陰影、不遮蔽太陽盤面；flare 為螢幕空間星芒近似（非物理鏡頭模型）；霧僅支援均勻 slab，無高度變化密度或紋理噪聲
- 方向光為理想平行光（`sourceRadius` 保留給柔化，目前僅天空太陽盤面使用角度參數）

## 專案結構

```
AGENTS.md / API.md / README.md / package.json
scripts/serve.mjs        零依賴靜態伺服器（127.0.0.1:8765）
scripts/bundle.mjs       零依賴打包：ESM、單檔 HTML 模板、examples standalone、--html 通用打包
scripts/build.mjs        相容入口（委派 bundle.mjs --lib-only）
scripts/benchmark.mjs    M14 CPU 側性能基準（Node 可跑、零依賴）
scripts/visual_regression.mjs  M14 視覺回歸（Playwright + Chrome，需自行安裝）
src/index.js             唯一公開入口
src/core/                math, scene, geometry, material, texture_atlas, bvh, gpu_buffer, procedural_noise, controls, animation, skinning, raycaster, frustum, collision, lod
src/builders/            arch_builder, hard_surface_builder, botany_builder, env_builder, east_asian_builder, city_builder, landscape_builder
src/importers/           obj_loader, glb_loader, hdr_loader
src/exporters/           glb_exporter
src/renderer/            renderer, path_tracer, realtime_hybrid, shader_loader
src/shaders/             common, procedural, bsdf, bvh, pathtrace, denoise_atrous, blit, hybrid, bloom, hybrid_ao, hybrid_composite, flare, ibl_prefilter (.wgsl)
examples/                minimal.html, showcase_macro.html, interior_skylight.html, photoreal_garden.html
tests/                   verify_core.mjs, verify_m13.mjs, verify_m14.mjs, verify_gpu.html, webgpu_probe.html
.github/workflows/ci.yml Node 22 CI：契約測試 + 打包驗證 + benchmark
dist/prismrt.js                      單檔 ESM 產物（node scripts/bundle.mjs / build.mjs 生成）
dist/prismrt-standalone-template.html 空白單檔範本（複製後改場景區塊即可開新專案）
dist/*.standalone.html               範例單檔 HTML（minimal / showcase_macro / interior_skylight / photoreal_garden）
```

---

# English Version

PrismRT is a zero-dependency, zero-UI, pure ES Modules WebGPU 3D rendering library. It ships a progressive-accumulation compute path tracer (PBR + NEE/MIS + G-Buffer À-Trous denoiser + physical sky + thin-lens depth of field) and a realtime hybrid raster mode (GPU instancing + shadow maps + shared Uber BSDF).

- No dependency on Three.js / Babylon.js / gl-matrix / CDN / any runtime npm package (`package.json` dependencies are empty)
- No DOM, control panels or buttons inside `src/`; example pages handle their own keyboard shortcuts and hints
- All geometry, materials, micro-surface textures, weathering, vegetation and environments can be generated procedurally, with no external assets
- GPU struct byte layouts, bindings and material semantics are defined by [AGENTS.md](AGENTS.md) as the single source of truth; the full API is documented in [API.md](API.md)

## Use cases, strengths and weaknesses

### Good fit
- **Procedural, asset-free visual showcases**: geometry, materials, micro-textures, weathering, vegetation and sky are all generated in code; ideal for demos, portfolios and GitHub Pages.
- **Single-file offline delivery**: can be bundled into one zero-dependency HTML file (opens via `file://`), easy to share, embed in slides or publish as an interactive piece.
- **WebGPU / path tracing learning and experiments**: the source is a working example of WebGPU compute + WGSL (BVH, NEE/MIS, À-Trous, tone mapping, atlas mips, IBL prefiltering).
- **Projects needing both final-quality stills and instant preview**: PT for final frames, hybrid for interactive preview, sharing the same materials / BxDF / atlas / buffers.
- **Embedding in zero-dependency projects**: copy `dist/prismrt.js` (single-file ESM with all named exports) or publish as an npm package.

### Not a good fit
- **Hardware ray tracing or huge scenes**: no hardware RT; PT uses a CPU SAH BVH (BLAS + TLAS), which has noticeable build and memory cost for very large scenes.
- **Mobile / low-power realtime 60 FPS**: PT converges progressively (seconds to tens of seconds at high resolution); hybrid is realtime but more limited; not aimed at stable high-FPS games or AR/VR.
- **Full DCC / general-purpose engine features**: `src/` is deliberately UI-less with no editor, level tooling, material node graph or animation timeline.
- **Workflows requiring true refraction / global illumination / physical lens models**: glass refraction is Fresnel-approximated (hybrid) or single-interface absorption (PT); no GI probes, motion blur or physical lens model. **External HDRI environment maps ARE supported (M16)**: `sky: { hdri: urlOrParsed }` (Radiance `.hdr` RGBE) replaces the analytic sky for the visible sky and IBL prefiltering; standalone builds accept `data:` URIs only.
- **Heavy glTF asset pipelines**: no Draco / meshopt / block-compressed or Basis/UASTC KTX2; non-TRIANGLES primitives; `KHR_texture_transform` rotation not yet wired into GPU sampling.
- **WebGL fallback**: WebGPU only.

### Strengths
- Truly zero dependencies; `src/` has zero DOM/UI
- Contract-driven and maintainable: GPU struct layouts, bindings and material semantics are written into `AGENTS.md` before implementation changes
- Single-file distribution: `scripts/bundle.mjs` inlines all modules and 13 WGSL files into one HTML with zero external requests and `file://` compatibility
- Both modes share one data set: buffers, materials, procedural textures and tone mapping
- Rich procedural content: generators, presets, 13 procedural micro-textures, weathering, East Asian / city / landscape builders, clouds / stars / flare, collision and LOD
- Comprehensive verification: 55 CPU contract tests, 19 browser GPU tests, `verify_m13` / `verify_m14`, benchmarks, visual regression and CI

### Weaknesses
- WebGPU only, no WebGL fallback
- No hardware RT; PT convergence time scales with scene size; CPU BVH rebuilds when geometry changes
- Many approximations: SSS, dispersion, multiscatter compensation, medium fog (single-scatter slab), clouds/stars/flare, SSAO, glass refraction
- No authoring UI: every scene is code; `d.ts` is maintained by hand
- Partial glTF limitations (see above)

## Two render modes
| Mode | Description | Good for |
|---|---|---|
| `pathtrace` (default) | Compute-shader progressive path tracing: Uber BSDF (GGX + multiscatter compensation, anisotropy, clearcoat, sheen, glass transmission/absorption/dispersion, thin transmission, SSS approximation, emission), NEE + MIS (analytic lights + emissive triangle CDF), Russian roulette, firefly clamp, G-Buffer, À-Trous denoise, physical sky or HDRI, thin-lens DOF | Final stills, macro validation, offline rendering |
| `hybrid` | GPU-instanced forward raster: directional shadow map (3x3 PCF, normal/slope bias), up to 4 perspective spot shadows, 4x MSAA HDR target, alpha blending, shared material/procedural/BxDF shading functions, unified `blit` tone mapping, sky background (analytic or HDRI) | Realtime preview, low-power devices |

`renderer.setMode('pathtrace' | 'hybrid')` switches any time; both modes share vertex/index/instance buffers and BVH `triOrder`.

## Core capabilities (five quality pillars)
1. **Geometry fidelity**: `createBeveledBox`, `createLathe`, `createSweep` / `createTube`, `createBeveledExtrude` (ear clipping + hole bridging + bevel), `createHoledWall`, `createCylinder`, `createSphere`, `createTerrain`, `createPlane`; `mergeGeometries`, `transformGeometry`, `scatterOnHeightField`, `filterByMinSpacing`, `snapToHeight`, `evaluateHeightFieldNormal`; discrete curvature and tangents; `InstancedMesh` and `attachToSocket`; procedural builders (pavilion, staircase, window frame, wall panel, screws, metal panel, glassware, leaves, trees, sakura, city buildings, East Asian pagoda / torii / bridge / lanterns, ground / pool / paths / grass, mountain).
2. **Micro-surface and atlases**: `TextureAtlas` RGBA8 shelf packing with padding >= 2, three atlases (albedo / normal / orm), CPU mip chain (up to 8 levels) with per-tile inset, WGSL manual bilinear `atlasSample` / `atlasSampleAuto`; tileable 3D noise volume; 13 built-in procedural micro-textures; procedural weathering; `microBump`.
3. **Unified Uber BSDF**: Disney/GGX base with anisotropic alphas, Smith height-correlated visibility, Schlick Fresnel, multiscatter energy compensation; clearcoat, sheen; transmission (Fresnel, roughness perturbation, thin-sheet Beer-Lambert, solid-interface tracking with absorption and TIR), dispersion, thin transmission, SSS approximation, emission; opacity; tangent-space normal maps.
4. **Precision and denoising**: distance-adaptive ray epsilon, inverse-transpose normals, tangent handedness by determinant; subpixel R2 jitter + per-pixel rotation; ping-pong `rgba32float` accumulation; À-Trous edge-stopping denoise (world normal / linear depth / albedo / variance + albedo demodulation); analytic Rayleigh + Mie sky with energy-consistent sun disc; AgX and Khronos PBR Neutral tone mapping plus manual sRGB; power-weighted multi-light NEE; PT slab fog; bloom; hybrid IBL prefilter; hybrid spot shadows, SSAO, frustum culling; **M15** emissive triangle listing now includes `InstancedMesh` (per-instance expansion); **M16** Radiance `.hdr` HDRI loader (`parseHDR` / `loadHDR` / `hdrToRGBA16F`, `sky.hdri`) driving PT sky, hybrid sky and IBL prefilter.
5. **Extensibility**: `registerMaterialPreset`, `registerProceduralTexture`, `registerGeometryGenerator`, `renderer.addPassHook`, wind animation, water ripples, CPU `Raycaster`, `Frustum`, collision system, LOD, TypeScript declarations.

## Known approximations and limitations
- No hardware RT; CPU SAH BVH; PT is progressive accumulation
- SSS, dispersion, multiscatter compensation, wind world-space ray displacement, thin transmission, À-Trous, slab fog are approximations
- Atlas has mip chain (M12); PT samples lod 0 with subpixel accumulation, hybrid uses MSAA + derivative LOD
- Hybrid: point lights cast no shadows (directional + up to 4 spot lights have PCF); glass is a Fresnel + alpha approximation; SSAO is a screen-space approximation; M12 IBL is prefiltered from the analytic sky or HDRI, static per sky signature
- `thickness > 0` thin glass is treated as a single interface
- Fog is PT-only: uniform horizontal slab, no volumetric shadow map
- glTF: static triangle meshes, embedded PNG/JPEG/WebP and uncompressed RGBA8 KTX2; animations, CPU LBS skinning, morph targets, KHR_materials_* and KHR_lights_punctual supported; MASK downgraded
- Full details in [AGENTS.md](AGENTS.md) and [API.md](API.md)

## Quick start
```bash
node scripts/serve.mjs            # zero-dependency static server at http://127.0.0.1:8765/
node tests/verify_core.mjs        # CPU contract tests
node scripts/bundle.mjs           # dist/prismrt.js + standalone template + example single files
```

```html
<script type="module">
  import { PrismRT, Scene, Camera, Light, Mesh, Material, OrbitControls, createPlane, createBeveledBox } from './src/index.js';
  const canvas = document.querySelector('canvas');
  const scene = new Scene();
  const camera = new Camera({ fov: 38, position: [1.8, 1.25, 2.6], target: [0, 0.55, 0] });
  scene.add(camera);
  scene.add(new Mesh(createPlane({ width: 12, depth: 12 }), Material.fromPreset('concrete')));
  const light = new Light('directional', { color: 0xfff1dc, intensity: 4.2, position: [4, 6, 3], target: [0, 0, 0] });
  scene.add(light);
  const renderer = new PrismRT({ canvas, scene, camera, exposure: 1.0, maxBounces: 5 });
  await renderer.init();
  const controls = new OrbitControls(camera, canvas, { target: camera.position.clone().set(0, 0.5, 0) });
  renderer.onUpdate = (dt) => controls.update(dt);
  renderer.start();
</script>
```

## Standalone single HTML
```bash
node scripts/bundle.mjs
node scripts/bundle.mjs --lib-only
node scripts/bundle.mjs --html examples/showcase_macro.html --out dist/showcase_macro.standalone.html
```

Deliverables in `dist/`: `prismrt.js` (single-file ESM), `prismrt-standalone-template.html`, and standalone HTML builds of all examples (`minimal`, `showcase_macro`, `interior_skylight`, `photoreal_garden`). Standalone builds are guaranteed zero external requests: no `<script src>`, `<link href>`, `fetch(`, ES `import`/`export`, `import.meta` or `type="module"`.

## Examples
| File | Content | Shortcuts |
|---|---|---|
| `examples/minimal.html` | ~40 lines: concrete ground, brushed-metal beveled box, jade vase, absorbing glass sphere, path traced | mouse orbit |
| `examples/showcase_macro.html` | Concrete + timber pavilion, aluminum-framed glass, reflecting pool, 5000-leaf tree, stone path, grass, metal screw array, fabric cushions, absorbing glassware | `1`–`5` views, `M` mode, `T` time, `F` wind, `W A S D` move, `R` reset |
| `examples/interior_skylight.html` | Interior skylight gallery: wood floor, plaster walls, colored bounce, linear lights, brushed metal, jade SSS, absorbing glassware | `1`–`4` views, `M` mode, `T` time, `R` reset |
| `examples/photoreal_garden.html` | M11–M14 showcase: five-story pagoda, torii, lanterns, sakura, reflecting pool, stone path, mountains (~690k triangles) | `1`–`4` views, `M` mode, `R` reset, `F` wind |

## Project structure
See the Chinese section above: `src/core`, `src/builders`, `src/importers` (now includes `hdr_loader.js`), `src/exporters`, `src/renderer`, `src/shaders`, `examples`, `tests`, `.github/workflows/ci.yml`, `dist`.

---

## M15–M20 新增能力 / What's New (M15–M20)

### 中文
- **M15 發光體清單收錄 `InstancedMesh`**：大量發光窗可逐實例列入 NEE 取樣（CDF + MIS），直接服務城市夜景。
- **M16 HDRI 環境圖**：`import { parseHDR, loadHDR } from 'prismrt'`；`new PrismRT({ ..., sky: { hdri: 'studio.hdr' } })`。Radiance `.hdr`（RGBE，RLE/翻轉）→ `rgba16float` equirect，供 PT 天空、hybrid 天空與 IBL 預濾波；單檔模式以 `data:` URI 內嵌。
- **M17 異質介質霧（PT）**：`fog: { density: 0.05, heightMin: 0, heightMax: 6, noise: { amount: 0.7, scale: 0.15 } }`（3D 噪聲調變 σ、數值光深度反演、數值穿透率）。
- **M18 Temporal reprojection（PT）**：`temporalReprojection: true`（預設）；相機移動不再直接清空累積，改以上一幀 view-projection + 深度重投影混合（深度檢查、heuristic 淘汰）；`temporalReprojection: false` 可回到舊行為。
- **M19 TextureAtlas 自動降採樣**：8K 等超限貼圖自動 2×2 box 降採樣至可放入圖集（`autoDownsample` 預設 true）。
- **M20 貼圖雙模式內聯**：`loadTextureInto(atlas, key, './assets/wood.png')` / `loadImagePixels(src)`；開發模式讀外部檔，`bundle.mjs --html` 自動把本地字串字面量圖片轉 `data:` URI 表（`__PRISM_INLINE_ASSETS__`），同一份場景單檔亦可執行。

### English
- **M15 emissive instancing**: `InstancedMesh` emissive triangles are expanded per instance into the NEE light list (CDF + MIS) — built for dense night-city window lighting.
- **M16 HDRI environment maps**: `import { parseHDR, loadHDR } from 'prismrt'`; `new PrismRT({ ..., sky: { hdri: 'studio.hdr' } })`. Radiance `.hdr` (RGBE, RLE/orientation) → `rgba16float` equirect, used by PT sky, hybrid sky and IBL prefilter; standalone builds embed via `data:` URI.
- **M17 heterogeneous fog (PT)**: `fog: { density: 0.05, heightMin: 0, heightMax: 6, noise: { amount: 0.7, scale: 0.15 } }` (3D-noise-modulated σ, numeric optical-depth inversion, numeric transmittance).
- **M18 temporal reprojection (PT)**: `temporalReprojection: true` (default); camera motion no longer discards the accumulation — previous view-projection + depth reprojection with depth checks and heuristic rejection; `temporalReprojection: false` restores the legacy behavior.
- **M19 TextureAtlas auto-downsampling**: oversized textures (e.g. 8K) are automatically 2×2 box-downsampled until they fit (`autoDownsample` defaults to true).
- **M20 dual-mode texture inlining**: `loadTextureInto(atlas, key, './assets/wood.png')` / `loadImagePixels(src)`; dev mode fetches external files while `bundle.mjs --html` converts local image string literals into a `data:` URI table (`__PRISM_INLINE_ASSETS__`), so the same scene runs as a single HTML file.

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

---

## 合并子模块 / Consolidated modules

本仓为 Axima 五大仓之一，已并入 22 个原独立模块到 `modules/`。每个测试测什么、真实数字代表什么、能/不能用来做什么，见 [TEST_DATA.md](TEST_DATA.md)。
