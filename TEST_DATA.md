# Axima-RT-HUB · PrismRT WebGPU 渲染 — 测试数据说明 / Test Data

> **诚实声明**：以下全部数字来自本大仓各模块 `test_*.py` 实际运行采集，统计口径为「逐条 `[PASS]` 断言数」，非估算、非编造。
> 每个模块列出：测试文件与测试函数（测什么）、实测数字（代表什么）、能用来做什么、不能用来做什么。

## 总览（真实实测）

| 指标 | 实测值 | 含义 |
|---|---:|---|
| 模块数 | 22 | 本大仓合并的原独立仓库数 |
| 测试文件数 | 0 | `test_*.py` 文件总数 |
| 逐条 PASS | 0 | 运行通过的逐条 `[PASS]` 断言数（不含文件末尾汇总行） |

**这些数字能用来做**：
- 判断本大仓合并后各模块测试是否仍全部通过（回归基线）；
- 作为 CI 的通过/失败门槛（全部 `test_*.py` 退出码 0）；
- 量化各模块测试覆盖的断言密度，定位测试薄弱模块。

**这些数字不能用来做（诚实边界）**：
- 不等于代码覆盖率、不等于无 bug、不等于生产可用性；
- `[PASS]` 计数只反映测试脚本自报的断言，不代表第三方审计；
- 随机/数值/性能类数字受 seed、样本量、运行环境（CPU/浏览器）影响，不可跨环境当作绝对基准；
- RT 大仓为 JS/WGSL，无 Python `test_*.py`，数字为 0 不代表「没测试」，而是测试形态不同（见下）。

---

## 逐模块明细

### `axima-rt-asset-io`

- 语言形态：.js,.mjs ｜ 文件数：46（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-atrous-denoiser`

- 语言形态：.mjs,.wgsl ｜ 文件数：37（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-blue-noise`

- 语言形态：.js,.mjs ｜ 文件数：36（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-bvh`

- 语言形态：.js,.mjs,.wgsl ｜ 文件数：39（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-catmull-clark`

- 语言形态：.js,.mjs ｜ 文件数：38（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-dual-mode-textures`

- 语言形态：.js,.mjs ｜ 文件数：37（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-fft-ocean`

- 语言形态：.js,.mjs ｜ 文件数：36（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-gpu-contract`

- 语言形态：.js,.mjs ｜ 文件数：36（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-hdri-environment`

- 语言形态：.js,.mjs ｜ 文件数：36（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-heterogeneous-fog`

- 语言形态：.mjs,.wgsl ｜ 文件数：37（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-hybrid-renderer`

- 语言形态：.js,.mjs,.wgsl ｜ 文件数：46（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-ibl-prefilter`

- 语言形态：.mjs,.wgsl ｜ 文件数：39（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-light-cdf`

- 语言形态：.js,.mjs,.wgsl ｜ 文件数：40（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-pathtracer`

- 语言形态：.js,.mjs,.wgsl ｜ 文件数：49（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-postfx`

- 语言形态：.mjs,.wgsl ｜ 文件数：39（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-procedural-builders`

- 语言形态：.js,.mjs ｜ 文件数：47（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-procedural-geometry`

- 语言形态：.js,.mjs ｜ 文件数：38（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-procedural-materials`

- 语言形态：.js,.mjs,.wgsl ｜ 文件数：41（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-scene-tools`

- 语言形态：.js,.mjs ｜ 文件数：46（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-single-file-bundler`

- 语言形态：.mjs ｜ 文件数：37（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-temporal-reprojection`

- 语言形态：.js,.mjs,.wgsl ｜ 文件数：37（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

### `axima-rt-texture-atlas`

- 语言形态：.js,.mjs,.wgsl ｜ 文件数：39（无 Python `test_*.py`）

**能/不能用来做**：源码为 ESM/WGSL，需在支持 WebGPU 的浏览器实机运行；本项目无 Python 单元断言，故 PASS=0 属正常，不代表未测试。

---

## 复现方式

```bash
# 在本大仓根目录运行全部 Python 测试
for f in test_*.py modules/*/test_*.py; do [ -f "$f" ] && python "$f"; done
```

> 数字口径：计数每行 `[PASS]`（不含 `all tests passed` 汇总行）。RT 的视觉回归见其 `examples/visual_regression.mjs` 与 Live demo。
