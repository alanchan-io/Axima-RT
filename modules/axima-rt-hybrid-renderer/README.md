<div align="center"><img src="https://raw.githubusercontent.com/axima-io/.github/main/assets/axima-logo.png" width="100" alt="Axima"></div>

# axima-rt-hybrid-renderer · 混合渲染器

GPU 实例化前向 WebGPU 渲染：阴影、SSAO、视锥剔除、MSAA HDR。

## 这是什么 / What is it

**中文**：GPU 实例化前向 WebGPU 渲染：阴影、SSAO、视锥剔除、MSAA HDR。 这是 Axima-RT 渲染管线的独立模块，可单独用于 WebGPU 项目。

**English**: GPU 实例化前向 WebGPU 渲染：阴影、SSAO、视锥剔除、MSAA HDR。 A standalone module of the Axima-RT rendering pipeline, usable in any WebGPU project.

## 如何使用 / How to use

**中文**：Import renderer; `render(scene, camera)`.

**English**: Import renderer; `render(scene, camera)`.

## 单独使用 / Standalone use

**中文**：克隆本仓库，作为 ES 模块 import 即可，无需其他 RT 模块（除非该模块明确依赖）。

**English**: Clone and import as an ES module; no other RT modules required unless stated.

## License

见仓库 LICENSE / See repo LICENSE.
