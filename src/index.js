// PrismRT 唯一公開入口：統一匯出核心、Builders、Loaders、Controls、渲染器與擴充登錄函式

export * from './core/math.js';
export * from './core/gpu_buffer.js';
export * from './core/scene.js';
export * from './core/geometry.js';
export * from './core/material.js';
export * from './core/texture_atlas.js';
export * from './core/bvh.js';
export * from './core/procedural_noise.js';
export * from './core/controls.js';
export * from './core/animation.js';
export * from './core/skinning.js';
export * from './core/raycaster.js';
export * from './core/frustum.js';
export * from './core/collision.js';
export { LODLevel, LODGroup, registerLOD, getLOD, createLOD, listLODs } from './core/lod.js';
export * from './core/blue_noise.js';
export * from './core/water.js';

export * from './builders/arch_builder.js';
export * from './builders/hard_surface_builder.js';
export * from './builders/botany_builder.js';
export * from './builders/env_builder.js';
export * from './builders/east_asian_builder.js';
export * from './builders/city_builder.js';
export * from './builders/landscape_builder.js';
export * from './importers/obj_loader.js';
export * from './importers/glb_loader.js';
export * from './importers/hdr_loader.js';
export * from './importers/image_loader.js';
export * from './exporters/glb_exporter.js';

import { PrismRT } from './renderer/renderer.js';
import { registerMaterialPreset, registerProceduralTexture } from './core/material.js';
import { registerGeometryGenerator } from './core/geometry.js';

PrismRT.registerMaterialPreset = registerMaterialPreset;
PrismRT.registerProceduralTexture = registerProceduralTexture;
PrismRT.registerGeometryGenerator = registerGeometryGenerator;

export { PrismRT };
