// PrismRT realtime_hybrid.js — 即時光柵模式：方向光/聚光燈陰影貼圖（PCF）、HDR 前向著色、透明混合、SSAO 降噪與合成、共用 Blit 色調映射

import { loadShader } from './shader_loader.js';
import { Vec3, Mat4, degToRad } from '../core/math.js';
import { Frustum } from '../core/frustum.js';
import {
  SPOT_SHADOW_COUNT, SPOT_SHADOW_UBO_SIZE, SPOT_LAYER_UBO_SIZE, SSAO_PARAMS_UBO_SIZE,
} from '../core/gpu_buffer.js';

const SHADOW_FORMAT = 'depth32float';
const HDR_FORMAT = 'rgba16float';
const DEPTH_FORMAT = 'depth24plus';

export class HybridPass {
  constructor(renderer) {
    this.r = renderer;
    this.module = null;
    this.ssaoModule = null;
    this.compositeModule = null;
    this.layout = null;
    this.pipelineLayout = null;
    this.shadowPipeline = null;
    this.spotShadowPipeline = null;
    this.depthPrePipeline = null;
    this.skyPipeline = null;
    this.opaquePipeline = null;
    this.transparentPipeline = null;
    this.aoLayout = null;
    this.aoPipelineLayout = null;
    this.aoPipeline = null;
    this.compositeLayout = null;
    this.compositePipelineLayout = null;
    this.compositePipeline = null;
    this.shadowBuffer = null;
    this.shadowScratch = new ArrayBuffer(64);
    this.shadowMapSize = 2048;
    this.shadowTexture = null;
    this.shadowMapView = null;
    this.spotShadowSize = 1024;
    this.spotShadowTexture = null;
    this.spotShadowView = null;
    this.spotShadowLayerViews = [];
    this.spotShadowBuffer = null;
    this.spotLayerBuffers = [];
    this.spotLights = [];
    this.aoParamsBuffer = null;
    this.hdrTexture = null;
    this.hdrView = null;
    this.hdrPostTexture = null;
    this.hdrPostView = null;
    this.msaaColorTexture = null;
    this.msaaColorView = null;
    this.depthTexture = null;
    this.depthView = null;
    this.depthPreTexture = null;
    this.depthPreView = null;
    this.aoTexture = null;
    this.aoView = null;
    this.size = { width: 0, height: 0 };
    this.bindGroup = null;
    this.shadowBindGroup = null;
    this.shadowBindGroups = [];
    this.aoBindGroup = null;
    this.compositeBindGroup = null;
    this.shadowInfo = null;
    // 視錐體剔除（每幀由相機 view-projection 更新）
    this.frustum = new Frustum();
    this._cullProj = new Mat4();
    this._cullView = new Mat4();
    this._cullVP = new Mat4();
  }

  async init() {
    const r = this.r;
    const device = r.device;
    const [code, ssaoCode, compositeCode] = await Promise.all([
      loadShader('hybrid'),
      loadShader('ssao'),
      loadShader('composite'),
    ]);
    this.module = await r._createModule('hybrid', code);
    this.ssaoModule = await r._createModule('ssao', ssaoCode);
    this.compositeModule = await r._createModule('composite', compositeCode);

    const vf = () => GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const fs = () => GPUShaderStage.FRAGMENT;
    const cs = () => GPUShaderStage.COMPUTE;
    this.layout = device.createBindGroupLayout({
      label: 'PrismRT:hybridLayout',
      entries: [
        { binding: 0, visibility: vf(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: vf(), buffer: { type: 'uniform' } },
        { binding: 2, visibility: fs(), buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: fs(), buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 5, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 6, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 7, visibility: fs(), texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 8, visibility: fs(), sampler: { type: 'filtering' } },
        { binding: 9, visibility: fs(), texture: { sampleType: 'depth', viewDimension: '2d' } },
        { binding: 10, visibility: fs(), sampler: { type: 'comparison' } },
        { binding: 11, visibility: vf(), buffer: { type: 'uniform' } },
        { binding: 12, visibility: vf(), buffer: { type: 'uniform' } },
        { binding: 13, visibility: fs(), texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        // M12：IBL 環境貼圖（unfilterable-float，shader 內以 textureLoad / textureSampleLevel 讀取）
        { binding: 15, visibility: fs(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 16, visibility: fs(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 17, visibility: fs(), sampler: { type: 'non-filtering' } },
        // M16：HDRI 環境圖（filterable rgba16float）+ filtering sampler
        { binding: 18, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 19, visibility: fs(), sampler: { type: 'filtering' } },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({ label: 'PrismRT:hybridPipelineLayout', bindGroupLayouts: [this.layout] });
    // 陰影 pass 不可綁定 shadowMap 本身（同一 usage scope 不可同時為 attachment 與 texture binding）
    this.shadowLayout = device.createBindGroupLayout({
      label: 'PrismRT:hybridShadowLayout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 11, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 12, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 14, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      ],
    });
    this.shadowPipelineLayout = device.createPipelineLayout({ label: 'PrismRT:hybridShadowPipelineLayout', bindGroupLayouts: [this.shadowLayout] });

    this.aoLayout = device.createBindGroupLayout({
      label: 'PrismRT:aoLayout',
      entries: [
        { binding: 0, visibility: cs(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: cs(), texture: { sampleType: 'depth', viewDimension: '2d' } },
        { binding: 2, visibility: cs(), storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' } },
        { binding: 3, visibility: cs(), buffer: { type: 'uniform' } },
      ],
    });
    this.aoPipelineLayout = device.createPipelineLayout({ label: 'PrismRT:aoPipelineLayout', bindGroupLayouts: [this.aoLayout] });
    this.compositeLayout = device.createBindGroupLayout({
      label: 'PrismRT:compositeLayout',
      entries: [
        { binding: 0, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 1, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: fs(), buffer: { type: 'uniform' } },
      ],
    });
    this.compositePipelineLayout = device.createPipelineLayout({ label: 'PrismRT:compositePipelineLayout', bindGroupLayouts: [this.compositeLayout] });

    const vertexLayout = {
      arrayStride: 64,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 16, format: 'float32x4' },
        { shaderLocation: 2, offset: 32, format: 'float32x4' },
        { shaderLocation: 3, offset: 48, format: 'float32x2' },
      ],
    };
    const instanceLayout = {
      arrayStride: 128,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 4, offset: 0, format: 'float32x4' },
        { shaderLocation: 5, offset: 16, format: 'float32x4' },
        { shaderLocation: 6, offset: 32, format: 'float32x4' },
        { shaderLocation: 7, offset: 48, format: 'float32x4' },
        { shaderLocation: 8, offset: 64, format: 'float32x4' },
        { shaderLocation: 9, offset: 80, format: 'float32x4' },
        { shaderLocation: 10, offset: 96, format: 'uint32x4' },
      ],
    };
    this.vertexLayout = vertexLayout;
    this.instanceLayout = instanceLayout;

    const msaa = r.options.msaa;

    this.shadowPipeline = device.createRenderPipeline({
      label: 'PrismRT:shadowPipeline',
      layout: this.shadowPipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsShadow', buffers: [vertexLayout, instanceLayout] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SHADOW_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 1,
        depthBiasSlopeScale: 1.0,
        depthBiasClamp: 0,
      },
    });

    this.spotShadowPipeline = device.createRenderPipeline({
      label: 'PrismRT:spotShadowPipeline',
      layout: this.shadowPipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsSpotShadow', buffers: [vertexLayout, instanceLayout] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SHADOW_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 1,
        depthBiasSlopeScale: 1.0,
        depthBiasClamp: 0,
      },
    });

    // SSAO 深度預處理：1× depth32float，與主 pass 相同的頂點位移
    this.depthPrePipeline = device.createRenderPipeline({
      label: 'PrismRT:depthPrePipeline',
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsDepth', buffers: [vertexLayout, instanceLayout] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: SHADOW_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.aoPipeline = device.createComputePipeline({
      label: 'PrismRT:aoPipeline',
      layout: this.aoPipelineLayout,
      compute: { module: this.ssaoModule, entryPoint: 'main' },
    });

    this.compositePipeline = device.createRenderPipeline({
      label: 'PrismRT:compositePipeline',
      layout: this.compositePipelineLayout,
      vertex: { module: this.compositeModule, entryPoint: 'vsComposite' },
      fragment: { module: this.compositeModule, entryPoint: 'fsComposite', targets: [{ format: HDR_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    this.skyPipeline = device.createRenderPipeline({
      label: 'PrismRT:skyPipeline',
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsSky' },
      fragment: { module: this.module, entryPoint: 'fsSky', targets: [{ format: HDR_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: msaa },
    });

    this.opaquePipeline = device.createRenderPipeline({
      label: 'PrismRT:hybridOpaquePipeline',
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsMain', buffers: [vertexLayout, instanceLayout] },
      fragment: { module: this.module, entryPoint: 'fsMain', targets: [{ format: HDR_FORMAT }] },
      // 右手系外向逆時針纏繞；WebGPU 預設 frontFace 'ccw' 已與 NDC（y 向上）一致
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: msaa },
    });

    const premultipliedBlend = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    this.transparentPipeline = device.createRenderPipeline({
      label: 'PrismRT:hybridTransparentPipeline',
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsMain', buffers: [vertexLayout, instanceLayout] },
      fragment: { module: this.module, entryPoint: 'fsMain', targets: [{ format: HDR_FORMAT, blend: premultipliedBlend }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' },
      multisample: { count: msaa },
    });

    this.shadowBuffer = device.createBuffer({ label: 'PrismRT:shadowUBO', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.shadowMapSize = r.options.shadowMapSize;
    this.shadowTexture = device.createTexture({
      label: 'PrismRT:shadowMap',
      size: [this.shadowMapSize, this.shadowMapSize],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowMapView = this.shadowTexture.createView();

    this.spotShadowBuffer = device.createBuffer({ label: 'PrismRT:spotShadowUBO', size: SPOT_SHADOW_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.spotLayerBuffers = [];
    for (let k = 0; k < SPOT_SHADOW_COUNT; k++) {
      this.spotLayerBuffers.push(device.createBuffer({
        label: `PrismRT:spotLayerUBO${k}`,
        size: SPOT_LAYER_UBO_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }));
    }
    this.aoParamsBuffer = device.createBuffer({ label: 'PrismRT:aoParamsUBO', size: SSAO_PARAMS_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    this.spotShadowSize = r.options.spotShadowMapSize;
    this.spotShadowTexture = device.createTexture({
      label: 'PrismRT:spotShadowMap',
      size: [this.spotShadowSize, this.spotShadowSize, SPOT_SHADOW_COUNT],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.spotShadowView = this.spotShadowTexture.createView({ dimension: '2d-array' });
    this.spotShadowLayerViews = [];
    for (let k = 0; k < SPOT_SHADOW_COUNT; k++) {
      this.spotShadowLayerViews.push(this.spotShadowTexture.createView({ dimension: '2d', baseArrayLayer: k, arrayLayerCount: 1 }));
    }
  }

  /** M12：bind group 快取 key 含 env view（以物件識別比較），IBL 開關或重建時自動更新 */
  _computeEnvBindKey() {
    const r = this.r;
    return [r.envSpecView || r.envDummyView, r.envIrrView || r.envDummyView, r.envSampler,
      r.envHdrView || r.envDummyView, r.envHdrSampler];
  }

  refreshEnvBindGroup() {
    const key = this._computeEnvBindKey();
    const prev = this._envBindKey;
    if (this.bindGroup && prev && prev.length === key.length && key.every((v, i) => v === prev[i])) return;
    this.createBindGroup();
  }

  createBindGroup() {
    const r = this.r;
    const device = r.device;
    this.bindGroup = device.createBindGroup({
      label: 'PrismRT:hybridBindGroup',
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: r.cameraBuffer } },
        { binding: 1, resource: { buffer: r.paramsBuffer } },
        { binding: 2, resource: { buffer: r.gpuBuffers.get('materials') } },
        { binding: 3, resource: { buffer: r.gpuBuffers.get('lights') } },
        { binding: 4, resource: r.atlasViews.albedo },
        { binding: 5, resource: r.atlasViews.normal },
        { binding: 6, resource: r.atlasViews.orm },
        { binding: 7, resource: r.noiseView },
        { binding: 8, resource: r.noiseSampler },
        { binding: 9, resource: this.shadowMapView },
        { binding: 10, resource: r.shadowSampler },
        { binding: 11, resource: { buffer: this.shadowBuffer } },
        { binding: 12, resource: { buffer: this.spotShadowBuffer } },
        { binding: 13, resource: this.spotShadowView },
        { binding: 15, resource: r.envSpecView || r.envDummyView },
        { binding: 16, resource: r.envIrrView || r.envDummyView },
        { binding: 17, resource: r.envSampler },
        // M16：HDRI 環境圖（未啟用時為 1×1 dummy）
        { binding: 18, resource: r.envHdrView || r.envDummyView },
        { binding: 19, resource: r.envHdrSampler },
      ],
    });
    this._envBindKey = this._computeEnvBindKey();
    this.shadowBindGroups = [];
    for (let k = 0; k < SPOT_SHADOW_COUNT; k++) {
      this.shadowBindGroups.push(device.createBindGroup({
        label: `PrismRT:hybridShadowBindGroup${k}`,
        layout: this.shadowLayout,
        entries: [
          { binding: 0, resource: { buffer: r.cameraBuffer } },
          { binding: 1, resource: { buffer: r.paramsBuffer } },
          { binding: 11, resource: { buffer: this.shadowBuffer } },
          { binding: 12, resource: { buffer: this.spotShadowBuffer } },
          { binding: 14, resource: { buffer: this.spotLayerBuffers[k] } },
        ],
      }));
    }
    this.shadowBindGroup = this.shadowBindGroups[0];
  }

  createSizeDependentResources(width, height) {
    this.destroySizeResources();
    const device = this.r.device;
    const msaa = this.r.options.msaa;
    this.size = { width, height };
    this.hdrTexture = device.createTexture({
      label: 'PrismRT:hdrTarget',
      size: [width, height],
      format: HDR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.hdrView = this.hdrTexture.createView();
    this.hdrPostTexture = device.createTexture({
      label: 'PrismRT:hdrPostTarget',
      size: [width, height],
      format: HDR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.hdrPostView = this.hdrPostTexture.createView();
    this.depthPreTexture = device.createTexture({
      label: 'PrismRT:depthPrepass',
      size: [width, height],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.depthPreView = this.depthPreTexture.createView();
    this.aoTexture = device.createTexture({
      label: 'PrismRT:aoTarget',
      size: [width, height],
      format: HDR_FORMAT,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.aoView = this.aoTexture.createView();
    if (msaa > 1) {
      this.msaaColorTexture = device.createTexture({
        label: 'PrismRT:msaaColor',
        size: [width, height],
        format: HDR_FORMAT,
        sampleCount: msaa,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.msaaColorView = this.msaaColorTexture.createView();
    }
    this.depthTexture = device.createTexture({
      label: 'PrismRT:hybridDepth',
      size: [width, height],
      format: DEPTH_FORMAT,
      sampleCount: msaa,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTexture.createView();

    this.aoBindGroup = device.createBindGroup({
      label: 'PrismRT:aoBindGroup',
      layout: this.aoLayout,
      entries: [
        { binding: 0, resource: { buffer: this.r.cameraBuffer } },
        { binding: 1, resource: this.depthPreView },
        { binding: 2, resource: this.aoView },
        { binding: 3, resource: { buffer: this.aoParamsBuffer } },
      ],
    });
    this.compositeBindGroup = device.createBindGroup({
      label: 'PrismRT:compositeBindGroup',
      layout: this.compositeLayout,
      entries: [
        { binding: 0, resource: this.hdrView },
        { binding: 1, resource: this.aoView },
        { binding: 2, resource: { buffer: this.aoParamsBuffer } },
      ],
    });
  }

  /** 依場景世界 AABB 與太陽方向擬合正交陰影相機（ShadowUBO），並計算各 spot 透視陰影矩陣（SpotShadowUBO） */
  updateShadowUBO() {
    const r = this.r;
    const sun = r.sunLight;
    const bounds = r.sceneBounds;
    if (!bounds || bounds.isEmpty()) throw new Error('PrismRT: scene bounds empty; cannot fit shadow camera');
    const center = bounds.getCenter();
    const size = bounds.getSize();
    const radius = 0.5 * Math.hypot(size.x, size.y, size.z);
    const windMargin = r.options.wind && r.options.wind.enabled ? Math.max(0, r.options.wind.strength) * 1.4 : 0;
    const halfExtent = Math.max(radius + windMargin, 0.05) * 1.02;

    const dir = sun ? sun.getDirection(new Vec3()) : new Vec3(0, -1, 0);
    dir.normalize();
    const upRef = Math.abs(dir.y) > 0.98 ? new Vec3(1, 0, 0) : new Vec3(0, 1, 0);
    const right = new Vec3().crossVectors(upRef, dir).normalize();
    const up = new Vec3().crossVectors(dir, right).normalize();

    let dmin = Infinity, dmax = -Infinity;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const cx = center.x + sx * (size.x * 0.5 + windMargin);
      const cy = center.y + sy * (size.y * 0.5 + windMargin);
      const cz = center.z + sz * (size.z * 0.5 + windMargin);
      const d = (cx - center.x) * dir.x + (cy - center.y) * dir.y + (cz - center.z) * dir.z;
      if (d < dmin) dmin = d;
      if (d > dmax) dmax = d;
    }
    const pad = Math.max(0.05, radius * 0.01);
    const near = dmin - pad;
    const far = dmax + pad;

    const f32 = new Float32Array(this.shadowScratch);
    f32[0] = right.x; f32[1] = right.y; f32[2] = right.z; f32[3] = halfExtent;
    f32[4] = up.x; f32[5] = up.y; f32[6] = up.z; f32[7] = 0;
    f32[8] = dir.x; f32[9] = dir.y; f32[10] = dir.z; f32[11] = near;
    f32[12] = center.x; f32[13] = center.y; f32[14] = center.z; f32[15] = far;
    r.device.queue.writeBuffer(this.shadowBuffer, 0, this.shadowScratch);
    this.shadowInfo = { halfExtent, near, far };

    // Spot 陰影：每層一張透視 view-projection（未使用槽位保持 identity）
    const spotScratch = new Float32Array(SPOT_SHADOW_UBO_SIZE / 4);
    for (let k = 0; k < SPOT_SHADOW_COUNT; k++) {
      spotScratch[k * 16 + 0] = 1;
      spotScratch[k * 16 + 5] = 1;
      spotScratch[k * 16 + 10] = 1;
      spotScratch[k * 16 + 15] = 1;
    }
    const spots = r._spotShadowLights || [];
    for (const { node, layer } of spots) {
      const pos = node.getWorldPosition(new Vec3());
      const ldir = node.getDirection(new Vec3());
      const target = new Vec3().addVectors(pos, ldir);
      let spotFar = 0;
      for (const sx of [bounds.min.x, bounds.max.x]) {
        for (const sy of [bounds.min.y, bounds.max.y]) {
          for (const sz of [bounds.min.z, bounds.max.z]) {
            const d = Math.hypot(sx - pos.x, sy - pos.y, sz - pos.z);
            if (d > spotFar) spotFar = d;
          }
        }
      }
      spotFar += 0.05;
      if (node.range > 0) spotFar = Math.min(spotFar, node.range);
      spotFar = Math.max(spotFar, 0.2);
      const spotNear = Math.max(0.04, spotFar * 0.02);
      const proj = new Mat4().perspective(2 * degToRad(node.angle), 1, spotNear, spotFar);
      const view = new Mat4().lookAt(pos, target, new Vec3(0, 1, 0));
      const vp = new Mat4().multiplyMatrices(proj, view);
      spotScratch.set(vp.elements, layer * 16);
      r.device.queue.writeBuffer(this.spotLayerBuffers[layer], 0, new Uint32Array([layer, 0, 0, 0]));
    }
    r.device.queue.writeBuffer(this.spotShadowBuffer, 0, spotScratch);
    this.spotLights = spots.slice();
  }

  _encodeShadowPass(encoder, frame) {
    const r = this.r;
    const ctx = { device: r.device, encoder, renderer: r, frame };
    r._runHooks('beforeShadow', ctx);
    const drawCasters = (pass) => {
      pass.setVertexBuffer(0, r.gpuBuffers.get('vertices'));
      pass.setVertexBuffer(1, r.gpuBuffers.get('instances'));
      pass.setIndexBuffer(r.gpuBuffers.get('triIndices'), 'uint32');
      for (const d of r.drawList.opaque) {
        if (d.castShadow) pass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
      }
      for (const d of r.drawList.transparent) {
        if (d.castShadow) pass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
      }
    };
    if (r.sunLight && r.sunLight.castShadow !== false) {
      const pass = encoder.beginRenderPass({
        label: 'PrismRT:shadowPass',
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadowMapView,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      pass.setPipeline(this.shadowPipeline);
      pass.setBindGroup(0, this.shadowBindGroup);
      drawCasters(pass);
      pass.end();
    }
    for (const { layer } of this.spotLights || []) {
      const pass = encoder.beginRenderPass({
        label: `PrismRT:spotShadowPass${layer}`,
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.spotShadowLayerViews[layer],
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      pass.setPipeline(this.spotShadowPipeline);
      pass.setBindGroup(0, this.shadowBindGroups[layer]);
      drawCasters(pass);
      pass.end();
    }
  }

  /** 視錐體剔除：停用、無 boundsWorld 或世界 AABB 與視錐體相交時回傳 true */
  _shouldDraw(draw, cullingEnabled) {
    if (!cullingEnabled || !draw.boundsWorld) return true;
    return this.frustum.intersectsAABB(draw.boundsWorld);
  }

  encode(encoder, frame) {
    const r = this.r;
    const { width: W, height: H } = this.size;
    const msaa = r.options.msaa;
    const ctx = { device: r.device, encoder, renderer: r, frame };
    this.refreshEnvBindGroup(); // M12：env view 變化時重建 bind group

    if (r._shadowDirty) {
      this.updateShadowUBO();
      if ((r.sunLight && r.sunLight.castShadow !== false) || (this.spotLights && this.spotLights.length > 0)) {
        this._encodeShadowPass(encoder, frame);
      }
      r._shadowDirty = false;
    }

    r._runHooks('beforeHybrid', ctx);

    // 視錐體剔除：僅作用於主 pass 與 SSAO 深度預處理（陰影 pass 不剔除）
    const cullingEnabled = r.options.frustumCulling !== false;
    if (cullingEnabled) {
      // 與 _packCamera 相同：aspect = 內部渲染寬高比、view = 相機 matrixWorld 反矩陣、clip = P·V·p
      const aspect = W / H;
      const proj = r.camera.getProjectionMatrix(aspect, this._cullProj);
      const view = r.camera.getViewMatrix(this._cullView);
      this._cullVP.multiplyMatrices(proj, view);
      this.frustum.setFromProjectionMatrix(this._cullVP);
    }
    const opaqueDraws = [];
    let culledOpaque = 0;
    for (const d of r.drawList.opaque) {
      if (this._shouldDraw(d, cullingEnabled)) opaqueDraws.push(d);
      else culledOpaque++;
    }
    const transparentDraws = [];
    let culledTransparent = 0;
    for (const d of r.drawList.transparent) {
      if (this._shouldDraw(d, cullingEnabled)) transparentDraws.push(d);
      else culledTransparent++;
    }
    r._culledDraws = culledOpaque + culledTransparent;
    r._drawnDraws = opaqueDraws.length + transparentDraws.length;

    const ssaoOn = !!r.options.ssao && r.options.ssao.enabled !== false;
    if (ssaoOn) {
      const ao = r.options.ssao;
      const aoF32 = new Float32Array(SSAO_PARAMS_UBO_SIZE / 4);
      aoF32[0] = W; aoF32[1] = H; aoF32[2] = 1 / W; aoF32[3] = 1 / H;
      aoF32[4] = ao.radius; aoF32[5] = ao.bias; aoF32[6] = ao.power; aoF32[7] = ao.intensity;
      r.device.queue.writeBuffer(this.aoParamsBuffer, 0, aoF32);

      // 深度預處理（僅 opaque，1× depth32float）
      const depthPass = encoder.beginRenderPass({
        label: 'PrismRT:hybridDepthPrepass',
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.depthPreView,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      depthPass.setPipeline(this.depthPrePipeline);
      depthPass.setBindGroup(0, this.bindGroup);
      depthPass.setVertexBuffer(0, r.gpuBuffers.get('vertices'));
      depthPass.setVertexBuffer(1, r.gpuBuffers.get('instances'));
      depthPass.setIndexBuffer(r.gpuBuffers.get('triIndices'), 'uint32');
      for (const d of opaqueDraws) {
        depthPass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
      }
      depthPass.end();

      // SSAO compute（8×8 workgroup）
      const aoPass = encoder.beginComputePass({ label: 'PrismRT:aoCompute' });
      aoPass.setPipeline(this.aoPipeline);
      aoPass.setBindGroup(0, this.aoBindGroup);
      aoPass.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8), 1);
      aoPass.end();
    }

    const colorAttachment = {
      view: msaa > 1 ? this.msaaColorView : this.hdrView,
      loadOp: 'clear',
      storeOp: msaa > 1 ? 'discard' : 'store',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
    };
    if (msaa > 1) colorAttachment.resolveTarget = this.hdrView;
    const pass = encoder.beginRenderPass({
      label: 'PrismRT:hybridMain',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    pass.setBindGroup(0, this.bindGroup);
    pass.setVertexBuffer(0, r.gpuBuffers.get('vertices'));
    pass.setVertexBuffer(1, r.gpuBuffers.get('instances'));
    pass.setIndexBuffer(r.gpuBuffers.get('triIndices'), 'uint32');

    // 先繪製天空背景（不寫深度），幾何隨後覆蓋
    pass.setPipeline(this.skyPipeline);
    pass.draw(3);

    pass.setPipeline(this.opaquePipeline);
    for (const d of opaqueDraws) {
      pass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
    }

    if (transparentDraws.length > 0) {
      const camPos = r.camera.getWorldPosition(new Vec3());
      transparentDraws.sort((a, b) => {
        const da = (a.centerWorld.x - camPos.x) ** 2 + (a.centerWorld.y - camPos.y) ** 2 + (a.centerWorld.z - camPos.z) ** 2;
        const db = (b.centerWorld.x - camPos.x) ** 2 + (b.centerWorld.y - camPos.y) ** 2 + (b.centerWorld.z - camPos.z) ** 2;
        return db - da;
      });
      pass.setPipeline(this.transparentPipeline);
      for (const d of transparentDraws) {
        pass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
      }
    }
    pass.end();

    if (ssaoOn) {
      const compPass = encoder.beginRenderPass({
        label: 'PrismRT:ssaoComposite',
        colorAttachments: [{
          view: this.hdrPostView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        }],
      });
      compPass.setPipeline(this.compositePipeline);
      compPass.setBindGroup(0, this.compositeBindGroup);
      compPass.draw(3);
      compPass.end();
    }
    r._runHooks('afterHybrid', ctx);

    r._runHooks('beforeBlit', ctx);
    r.blitter.encode(encoder, ssaoOn ? this.hdrPostView : this.hdrView, {
      variant: 'float',
      exposure: r._effectiveExposure(),
      tonemapMode: r._tonemapMode(),
      srcWidth: W,
      srcHeight: H,
    });
    r._runHooks('afterBlit', ctx);
  }

  destroySizeResources() {
    if (this.hdrTexture) this.hdrTexture.destroy();
    if (this.hdrPostTexture) this.hdrPostTexture.destroy();
    if (this.depthPreTexture) this.depthPreTexture.destroy();
    if (this.aoTexture) this.aoTexture.destroy();
    if (this.msaaColorTexture) this.msaaColorTexture.destroy();
    if (this.depthTexture) this.depthTexture.destroy();
    this.hdrTexture = null; this.hdrView = null;
    this.hdrPostTexture = null; this.hdrPostView = null;
    this.depthPreTexture = null; this.depthPreView = null;
    this.aoTexture = null; this.aoView = null;
    this.msaaColorTexture = null; this.msaaColorView = null;
    this.depthTexture = null; this.depthView = null;
    this.aoBindGroup = null;
    this.compositeBindGroup = null;
  }

  destroy() {
    this.destroySizeResources();
    if (this.shadowTexture) this.shadowTexture.destroy();
    if (this.shadowBuffer) this.shadowBuffer.destroy();
    if (this.spotShadowTexture) this.spotShadowTexture.destroy();
    if (this.spotShadowBuffer) this.spotShadowBuffer.destroy();
    for (const b of this.spotLayerBuffers) if (b) b.destroy();
    if (this.aoParamsBuffer) this.aoParamsBuffer.destroy();
    this.shadowTexture = null;
    this.shadowMapView = null;
    this.shadowBuffer = null;
    this.spotShadowTexture = null;
    this.spotShadowView = null;
    this.spotShadowLayerViews = [];
    this.spotShadowBuffer = null;
    this.spotLayerBuffers = [];
    this.aoParamsBuffer = null;
    this.bindGroup = null;
    this.shadowBindGroup = null;
    this.shadowBindGroups = [];
    this.shadowLayout = null;
    this.shadowPipelineLayout = null;
    this.spotLights = [];
  }
}
