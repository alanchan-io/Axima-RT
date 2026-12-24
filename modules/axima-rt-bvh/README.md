<div align="center"><img src="https://raw.githubusercontent.com/axima-io/.github/main/assets/axima-logo.png" width="100" alt="Axima"></div>

# axima-rt-bvh · BVH 加速结构

CPU binned-SAH BVH + TLAS，GPU 同构节点布局与 WGSL 栈遍历。

## 这是什么 / What is it

**中文**：CPU binned-SAH BVH + TLAS，GPU 同构节点布局与 WGSL 栈遍历。 这是 Axima-RT 渲染管线的独立模块，可单独用于 WebGPU 项目。

**English**: CPU binned-SAH BVH + TLAS，GPU 同构节点布局与 WGSL 栈遍历。 A standalone module of the Axima-RT rendering pipeline, usable in any WebGPU project.

## 如何使用 / How to use

**中文**：Build BVH from mesh, upload nodes to GPU buffer.

**English**: Build BVH from mesh, upload nodes to GPU buffer.

## 单独使用 / Standalone use

**中文**：克隆本仓库，作为 ES 模块 import 即可，无需其他 RT 模块（除非该模块明确依赖）。

**English**: Clone and import as an ES module; no other RT modules required unless stated.

## License

见仓库 LICENSE / See repo LICENSE.
