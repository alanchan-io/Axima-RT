# 專案狀態 / Project Status

> **已結束維護 / Unmaintained（Archived）**

## 已結束維護 / Unmaintained

- **中文**：本專案已**結束維護**，倉庫已封存（Archived、唯讀）。不再接受新功能、錯誤修正或 Pull Request；內容按「原樣」（as-is）提供，不附帶任何明示或默示保證。如需繼續使用，請自行 fork 並承擔維護責任。
- **English**: This project is **no longer maintained**; the repository is archived (read-only). No new features, bug fixes or pull requests will be accepted. The code is provided **"as is"** without warranty of any kind. Fork it and maintain it at your own risk if you wish to continue.

## 可能仍有錯誤 / Bugs May Exist

- **中文**：專案可能仍包含未發現或未修正的錯誤。特別是 **M15–M24** 期間新增的程式碼（發光窗實例、HDRI 載入、異質霧、temporal reprojection、貼圖自動降採樣、雙模式貼圖內聯、Light CDF / 256 燈、Catmull-Clark 細分、藍噪聲、FFT 海洋波場）大多只經過 Node 端契約／靜態測試，**未經真實 WebGPU 瀏覽器全面驗證**，請勿在生產環境直接依賴。
- **English**: The project may still contain undiscovered or unfixed bugs. In particular, code added during **M15–M24** (emissive instancing, HDRI loading, heterogeneous fog, temporal reprojection, atlas auto-downsampling, dual-mode texture inlining, light CDF / 256 lights, Catmull-Clark subdivision, blue noise, FFT ocean wave field) has mostly been validated only by Node-side contract/static tests and **not fully verified in a real WebGPU browser**. Do not rely on it directly in production.

## 目前主要風險 / Known Risks

1. **GPU 未實機驗證（最高風險） / GPU runtime not verified (highest risk)**
   - 中文：M16–M21 的 WGSL 改動（HDRI、異質霧、temporal reprojection、Light CDF、hybrid 移除 64 燈上限等）只通過 `verify_core`（62/62）、`verify_m13`、`verify_m14` 的 CPU／靜態契約測試與打包測試，**未在 WebGPU 瀏覽器內執行 `tests/verify_gpu.html` 或完整範例**。可能出現 WGSL 編譯錯誤、binding 不一致、數值偏差或畫面異常。使用前請先以支援 WebGPU 的瀏覽器跑 `tests/verify_gpu.html` 與 `examples/`。
   - English: WGSL changes in M16–M21 (HDRI, heterogeneous fog, temporal reprojection, light CDF, hybrid 64-light cap removal, etc.) passed only CPU/static contract tests (`verify_core` 62/62, `verify_m13`, `verify_m14`) and bundling tests; they were **not run through `tests/verify_gpu.html` or full examples in a WebGPU browser**. WGSL compile errors, binding mismatches, numeric deviations or visual glitches are possible. Run `tests/verify_gpu.html` and `examples/` in a WebGPU browser before use.

2. **未完成項目 / Incomplete features**
   - 中文：體積雲 ray marching（天空雲仍為解析疊加，不投影）、FFT 水體未接入 GPU 水材質且無焦散、藍噪聲未接入 PT 抖動取樣、ReSTIR / light BVH、GPU 蒙皮、動畫 crossfade、CSM、virtual texture 等均未實作。
   - English: Volumetric ray-marched clouds (clouds are still an analytic layer with no shadows), FFT water not wired into GPU water shading and no caustics, blue noise not wired into PT sampling, ReSTIR / light BVH, GPU skinning, animation crossfade, CSM, virtual texturing, etc. are not implemented.

3. **近似與品質限制 / Approximations and quality limits**
   - 中文：SSS、色散、多散射能量補償、薄片玻璃、介質霧 slab、解析天空、SSAO 等皆為近似；temporal reprojection 使用啟發式 0.12 混合權重，快速移動或遮擋邊緣可能出現鬼影／模糊；Light CDF 佔用了原本未使用的 `params.z`（sourceRadius 不再可用）。
   - English: SSS, dispersion, multiscatter energy compensation, thin-sheet glass, slab fog, analytic sky, SSAO are approximations; temporal reprojection uses a heuristic 0.12 blend weight that may ghost or blur on fast motion / disocclusion; the light CDF reuses the previously unused `params.z` (sourceRadius is no longer available).

4. **行為變更 / Behaviour changes to be aware of**
   - 中文：`temporalReprojection` 預設為 `true`（相機移動不再直接清空累積）；`TextureAtlas.autoDownsample` 預設為 `true`（超限單張貼圖改為自動降採樣，不再 throw）；`MAX_LIGHTS` 由 64 提升至 256；`API.md`／`AGENTS.md` 的 M17–M24 增補為事後追加。
   - English: `temporalReprojection` defaults to `true` (camera motion no longer clears accumulation immediately); `TextureAtlas.autoDownsample` defaults to `true` (oversized tiles are downsampled instead of throwing); `MAX_LIGHTS` raised from 64 to 256; the M17–M24 addenda in `API.md`/`AGENTS.md` were appended after the fact.

5. **資產與相容性限制 / Asset and compatibility limits**
   - 中文：僅支援 WebGPU（無 WebGL fallback）；glTF 不支援 Draco / meshopt / BasisU（KTX2 壓縮需 hook）、`alphaMode: MASK` 降級為 OPAQUE、外部 buffer URI 被拒絕、`KHR_texture_transform` rotation 未接入 GPU 取樣；單檔模式僅放行 `data:` URI。
   - English: WebGPU only (no WebGL fallback); glTF lacks Draco / meshopt / BasisU (compressed KTX2 needs a hook), `alphaMode: MASK` degrades to OPAQUE, external buffer URIs are rejected, `KHR_texture_transform` rotation is not wired into GPU sampling; standalone builds only allow `data:` URIs.

6. **拆出的自研技術子倉庫 / Split technology repositories**
   - 中文：`prismrt-*`（共約 20 個，全部 private）為示意性抽取，未必與主倉完全同步，且部分可能未建立成功（曾受 GitHub 建庫速率限制）。它們不是本倉庫的執行相依。
   - English: The `prismrt-*` split repositories (~20, all private) are illustrative extracts, may not be fully in sync with this repo, and some may fail to exist (GitHub repository creation rate limits were hit). They are not runtime dependencies of this repo.
