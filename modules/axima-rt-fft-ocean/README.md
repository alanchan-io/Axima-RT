<div align="center"><img src="https://raw.githubusercontent.com/axima-io/.github/main/assets/axima-logo.png" width="100" alt="Axima"></div>

# axima-rt-fft-ocean · FFT 海洋

Phillips 谱 + 基2二维逆 FFT 海浪高度场（纯 CPU）。

## 这是什么 / What is it

**中文**：Phillips 谱 + 基2二维逆 FFT 海浪高度场（纯 CPU）。 这是 Axima-RT 渲染管线的独立模块，可单独用于 WebGPU 项目。

**English**: Phillips 谱 + 基2二维逆 FFT 海浪高度场（纯 CPU）。 A standalone module of the Axima-RT rendering pipeline, usable in any WebGPU project.

## 如何使用 / How to use

**中文**：Import `FFTOcean`; `update(time)` → height field.

**English**: Import `FFTOcean`; `update(time)` → height field.

## 单独使用 / Standalone use

**中文**：克隆本仓库，作为 ES 模块 import 即可，无需其他 RT 模块（除非该模块明确依赖）。

**English**: Clone and import as an ES module; no other RT modules required unless stated.

## License

见仓库 LICENSE / See repo LICENSE.
