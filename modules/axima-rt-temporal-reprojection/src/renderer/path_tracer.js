// Axima-RT path_tracer.js — 路徑追蹤 Compute Pass、Ping-Pong 累積、À-Trous 降噪鏈、共用 Blit 輸出 Pass

import { loadShader } from './shader_loader.js';

const computeVisibility = () => GPUShaderStage.COMPUTE;
const fragVisibility = () => GPUShaderStage.FRAGMENT;

// ---------------- 共用輸出 Pass（色調映射 + 縮放） ----------------

export class BlitPass {
  constructor(renderer) {
    this.r = renderer;
    this.module = null;
    this.layouts = {};
    this.pipelines = {};
    this.paramsBuffer = null;
    this._bindGroups = new Map(); // key -> GPUBindGroup
    this._paramsScratch = new ArrayBuffer(64);
    this._paramsF32 = new Float32Array(this._paramsScratch); // 重用，避免每幀新建視圖
    this.bloomModule = null;
    this.bloomPipeline = null;
    this.bloomLayout = null;
    this.bloomBuffers = [];
    this.bloomA = null;
    this.bloomB = null;
    this._bloomBlurGroups = [];
    this._bloomExtractGroups = new Map();
    this._bloomScratch = new Float32Array(16);
    this.flareModule = null;
    this.flarePipeline = null;
    this.flareLayout = null;
    this.flareBuffers = [];
    this.flareA = null;
    this._flareGroups = new Map();
    this._flareScratch = new Float32Array(16);
  }

  async init() {
    const r = this.r;
    const device = r.device;
    const [code, bloomCode, flareCode] = await Promise.all([loadShader('blit'), loadShader('bloom'), loadShader('flare')]);
    this.module = await r._createModule('blit', code);
    this.bloomModule = await r._createModule('bloom', bloomCode);
    this.flareModule = await r._createModule('flare', flareCode);

    const makeLayout = (sampleType) => device.createBindGroupLayout({
      label: `Axima-RT:blitLayout:${sampleType}`,
      entries: [
        { binding: 0, visibility: fragVisibility(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: fragVisibility(), texture: { sampleType, viewDimension: '2d' } },
        { binding: 2, visibility: fragVisibility(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 3, visibility: fragVisibility(), texture: { sampleType, viewDimension: '2d' } },
      ],
    });
    this.layouts.unfilterable = makeLayout('unfilterable-float');
    this.layouts.float = makeLayout('float');
    this.paramsBuffer = device.createBuffer({ label: 'Axima-RT:blitParams', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    for (const variant of ['unfilterable', 'float']) {
      const layout = device.createPipelineLayout({ label: `Axima-RT:blitPipelineLayout:${variant}`, bindGroupLayouts: [this.layouts[variant]] });
      this.pipelines[variant] = device.createRenderPipeline({
        label: `Axima-RT:blitPipeline:${variant}`,
        layout,
        vertex: { module: this.module, entryPoint: 'vsMain' },
        fragment: { module: this.module, entryPoint: 'fsMain', targets: [{ format: r.format }] },
        primitive: { topology: 'triangle-list' },
      });
    }

    this.bloomLayout = device.createBindGroupLayout({
      label: 'Axima-RT:bloomLayout',
      entries: [
        { binding: 0, visibility: computeVisibility(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: computeVisibility(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 2, visibility: computeVisibility(), storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' } },
      ],
    });
    this.bloomPipeline = device.createComputePipeline({
      label: 'Axima-RT:bloomPipeline',
      layout: device.createPipelineLayout({ label: 'Axima-RT:bloomPipelineLayout', bindGroupLayouts: [this.bloomLayout] }),
      compute: { module: this.bloomModule, entryPoint: 'main' },
    });
    for (let i = 0; i < 7; i++) {
      this.bloomBuffers.push(device.createBuffer({ label: `Axima-RT:bloomParams${i}`, size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    }

    this.flareLayout = device.createBindGroupLayout({
      label: 'Axima-RT:flareLayout',
      entries: [
        { binding: 0, visibility: computeVisibility(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: computeVisibility(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 2, visibility: computeVisibility(), storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' } },
      ],
    });
    this.flarePipeline = device.createComputePipeline({
      label: 'Axima-RT:flarePipeline',
      layout: device.createPipelineLayout({ label: 'Axima-RT:flarePipelineLayout', bindGroupLayouts: [this.flareLayout] }),
      compute: { module: this.flareModule, entryPoint: 'main' },
    });
    this.flareBuffers.push(device.createBuffer({ label: 'Axima-RT:flareParams', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));

    // 半解析度 flare 目標（encode 時依來源尺寸重建）
    const flareTex = device.createTexture({
      label: 'Axima-RT:flareA',
      size: [1, 1, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.flareA = { texture: flareTex, view: flareTex.createView(), width: 1, height: 1 };
  }

  clearCache() {
    this._bindGroups.clear();
    this._bloomExtractGroups.clear();
    this._flareGroups.clear();
  }

  _getBindGroup(view, variant, bloomView = view, flareView = view) {
    let m = this._bindGroups.get(view);
    if (!m) {
      m = {};
      this._bindGroups.set(view, m);
    }
    const entry = m[variant];
    if (entry && entry.bloomView === bloomView && entry.flareView === flareView) return entry.bg;
    const bg = this.r.device.createBindGroup({
      label: `Axima-RT:blitBindGroup:${variant}`,
      layout: this.layouts[variant],
      entries: [
        { binding: 0, resource: { buffer: this.paramsBuffer } },
        { binding: 1, resource: view },
        { binding: 2, resource: bloomView },
        { binding: 3, resource: flareView },
      ],
    });
    m[variant] = { bg, bloomView, flareView };
    return bg;
  }

  _destroyBloomTextures() {
    if (this.bloomA) this.bloomA.texture.destroy();
    if (this.bloomB) this.bloomB.texture.destroy();
    if (this.flareA) this.flareA.texture.destroy();
    this.bloomA = null;
    this.bloomB = null;
    this.flareA = null;
    this._bloomBlurGroups = [];
    this._bloomExtractGroups.clear();
    this._flareGroups.clear();
    this._bindGroups.clear();
  }

  _ensureBloomTextures(srcWidth, srcHeight) {
    const device = this.r.device;
    const bw = Math.max(1, Math.floor(srcWidth / 2));
    const bh = Math.max(1, Math.floor(srcHeight / 2));
    if (this.bloomA && this.bloomA.width === bw && this.bloomA.height === bh) return;
    this._destroyBloomTextures();
    const make = (label) => {
      const texture = device.createTexture({
        label,
        size: [bw, bh, 1],
        format: 'rgba16float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      return { texture, view: texture.createView(), width: bw, height: bh };
    };
    this.bloomA = make('Axima-RT:bloomA');
    this.bloomB = make('Axima-RT:bloomB');
    this.flareA = make('Axima-RT:flareA');
    const mk = (label, srcView, dstView, bufferIndex) => device.createBindGroup({
      label,
      layout: this.bloomLayout,
      entries: [
        { binding: 0, resource: { buffer: this.bloomBuffers[bufferIndex] } },
        { binding: 1, resource: srcView },
        { binding: 2, resource: dstView },
      ],
    });
    this._bloomBlurGroups = [];
    for (let i = 0; i < 3; i++) {
      this._bloomBlurGroups.push({
        h: mk(`Axima-RT:bloomBlurH${i}`, this.bloomA.view, this.bloomB.view, 1 + i * 2),
        v: mk(`Axima-RT:bloomBlurV${i}`, this.bloomB.view, this.bloomA.view, 2 + i * 2),
      });
    }
  }

  _writeBloomParams(index, srcW, srcH, dstW, dstH, mode, threshold, spread) {
    const f = this._bloomScratch;
    f[0] = srcW; f[1] = srcH; f[2] = dstW; f[3] = dstH;
    f[4] = mode; f[5] = threshold; f[6] = spread; f[7] = 0;
    for (let i = 8; i < 16; i++) f[i] = 0;
    this.r.device.queue.writeBuffer(this.bloomBuffers[index], 0, this._bloomScratch);
  }

  /**
   * 編碼全螢幕 blit 到 canvas 當前紋理。
   * variant: 'unfilterable'（來源 rgba32float）或 'float'（來源 rgba16float）
   */
  encode(encoder, srcView, { variant = 'unfilterable', exposure = 1, tonemapMode = 0, srcWidth, srcHeight, dstView = null }) {
    const r = this.r;
    const bloomOpt = r.options ? r.options.bloom : null;
    const bloomOn = !!bloomOpt && bloomOpt.enabled !== false && bloomOpt.strength > 0 && srcWidth > 0 && srcHeight > 0;
    const flareOpt = r.options ? r.options.flare : null;
    const flareOn = !!flareOpt && flareOpt.enabled !== false && flareOpt.strength > 0 && srcWidth > 0 && srcHeight > 0;
    let bloomView = srcView;
    let bloomStrength = 0;
    if (bloomOn || flareOn) {
      this._ensureBloomTextures(srcWidth, srcHeight);
    }
    if (bloomOn) {
      const bw = this.bloomA.width, bh = this.bloomA.height;
      this._writeBloomParams(0, srcWidth, srcHeight, bw, bh, 0, bloomOpt.threshold, 1);
      let bg = this._bloomExtractGroups.get(srcView);
      if (!bg) {
        bg = r.device.createBindGroup({
          label: 'Axima-RT:bloomExtract',
          layout: this.bloomLayout,
          entries: [
            { binding: 0, resource: { buffer: this.bloomBuffers[0] } },
            { binding: 1, resource: srcView },
            { binding: 2, resource: this.bloomA.view },
          ],
        });
        this._bloomExtractGroups.set(srcView, bg);
      }
      const spreads = [1, 2, 3];
      for (let i = 0; i < 3; i++) {
        this._writeBloomParams(1 + i * 2, bw, bh, bw, bh, 1, 0, spreads[i]);
        this._writeBloomParams(2 + i * 2, bw, bh, bw, bh, 2, 0, spreads[i]);
      }
      const cp = encoder.beginComputePass({ label: 'Axima-RT:bloom' });
      cp.setPipeline(this.bloomPipeline);
      cp.setBindGroup(0, bg);
      cp.dispatchWorkgroups(Math.ceil(bw / 8), Math.ceil(bh / 8), 1);
      for (let i = 0; i < 3; i++) {
        cp.setBindGroup(0, this._bloomBlurGroups[i].h);
        cp.dispatchWorkgroups(Math.ceil(bw / 8), Math.ceil(bh / 8), 1);
        cp.setBindGroup(0, this._bloomBlurGroups[i].v);
        cp.dispatchWorkgroups(Math.ceil(bw / 8), Math.ceil(bh / 8), 1);
      }
      cp.end();
      bloomView = this.bloomA.view;
      bloomStrength = bloomOpt.strength;
    }

    // flare：於 bloom 後、blit 前編碼半解析度星芒 compute
    let flareView = srcView;
    let flareStrength = 0;
    const flareW = flareOn ? this.flareA.width : 0;
    const flareH = flareOn ? this.flareA.height : 0;
    if (flareOn) {
      const f = this._flareScratch;
      f[0] = srcWidth; f[1] = srcHeight; f[2] = flareW; f[3] = flareH;
      f[4] = flareOpt.threshold; f[5] = flareOpt.length; f[6] = flareOpt.sharpness; f[7] = flareOpt.halo;
      f[8] = flareOpt.rotation; f[9] = flareOpt.arms; f[10] = 0; f[11] = 0;
      f[12] = flareOpt.tint[0]; f[13] = flareOpt.tint[1]; f[14] = flareOpt.tint[2]; f[15] = 0;
      r.device.queue.writeBuffer(this.flareBuffers[0], 0, this._flareScratch);
      let fg = this._flareGroups.get(srcView);
      if (!fg) {
        fg = r.device.createBindGroup({
          label: 'Axima-RT:flare',
          layout: this.flareLayout,
          entries: [
            { binding: 0, resource: { buffer: this.flareBuffers[0] } },
            { binding: 1, resource: srcView },
            { binding: 2, resource: this.flareA.view },
          ],
        });
        this._flareGroups.set(srcView, fg);
      }
      const fp = encoder.beginComputePass({ label: 'Axima-RT:flare' });
      fp.setPipeline(this.flarePipeline);
      fp.setBindGroup(0, fg);
      fp.dispatchWorkgroups(Math.ceil(flareW / 8), Math.ceil(flareH / 8), 1);
      fp.end();
      flareView = this.flareA.view;
      flareStrength = flareOpt.strength;
    }

    const canvasTex = r.context.getCurrentTexture();
    const target = dstView ?? canvasTex.createView();
    const dstW = canvasTex.width;
    const dstH = canvasTex.height;
    const f32 = this._paramsF32;
    f32[0] = srcWidth; f32[1] = srcHeight; f32[2] = dstW; f32[3] = dstH;
    f32[4] = exposure; f32[5] = tonemapMode; f32[6] = bloomStrength; f32[7] = 0;
    f32[8] = flareStrength; f32[9] = flareW; f32[10] = flareH; f32[11] = 0;
    for (let i = 12; i < 16; i++) f32[i] = 0;
    r.device.queue.writeBuffer(this.paramsBuffer, 0, this._paramsScratch);
    const pass = encoder.beginRenderPass({
      label: 'Axima-RT:blit',
      colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    pass.setPipeline(this.pipelines[variant]);
    pass.setBindGroup(0, this._getBindGroup(srcView, variant, bloomView, flareView));
    pass.draw(3, 1, 0, 0);
    pass.end();
  }

  destroy() {
    if (this.paramsBuffer) this.paramsBuffer.destroy();
    this.paramsBuffer = null;
    for (const b of this.bloomBuffers) b.destroy();
    this.bloomBuffers = [];
    for (const b of this.flareBuffers) b.destroy();
    this.flareBuffers = [];
    this._destroyBloomTextures();
  }
}

// ---------------- 路徑追蹤與降噪 ----------------

const MAX_DENOISE_PASSES = 5;

export class PathTracerPass {
  constructor(renderer) {
    this.r = renderer;
    this.ptLayout = null;
    this.denoiseLayout = null;
    this.ptPipeline = null;
    this.denoisePipeline = null;
    this.textures = {}; // key -> { texture, view }
    this.size = { width: 0, height: 0 };
    this.ptBindGroupToA = null;
    this.ptBindGroupToB = null;
    this.dnBuffers = [];
    this.dnScratch = [];
    this.dnBindGroups = new Map(); // `${k}:${srcKey}` -> GPUBindGroup
  }

  async init() {
    const r = this.r;
    const device = r.device;
    const [ptCode, dnCode] = await Promise.all([loadShader('pathtrace'), loadShader('denoise')]);
    this.ptModule = await r._createModule('pathtrace', ptCode);
    this.denoiseModule = await r._createModule('denoise', dnCode);

    const vis = computeVisibility();
    this.ptLayout = device.createBindGroupLayout({
      label: 'Axima-RT:ptLayout',
      entries: [
        { binding: 0, visibility: vis, buffer: { type: 'uniform' } },
        { binding: 1, visibility: vis, buffer: { type: 'uniform' } },
        ...[2, 3, 4, 5, 6, 7, 8, 9].map((b) => ({ binding: b, visibility: vis, buffer: { type: 'read-only-storage' } })),
        { binding: 10, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 11, visibility: vis, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 12, visibility: vis, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 13, visibility: vis, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 14, visibility: vis, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 15, visibility: vis, sampler: { type: 'filtering' } },
        { binding: 16, visibility: vis, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
        { binding: 17, visibility: vis, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
        { binding: 18, visibility: vis, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
        // M16：HDRI 環境圖（equirect rgba16float）+ 線性取樣器（未啟用時綁 1×1 dummy，flag bit7=0）
        { binding: 19, visibility: vis, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 20, visibility: vis, sampler: { type: 'filtering' } },
        // M18：temporal reprojection history（prevViewProj mat4 + info vec4，128B）
        { binding: 21, visibility: vis, buffer: { type: 'uniform' } },
      ],
    });
    this.denoiseLayout = device.createBindGroupLayout({
      label: 'Axima-RT:denoiseLayout',
      entries: [
        { binding: 0, visibility: vis, buffer: { type: 'uniform' } },
        { binding: 1, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 2, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 3, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 4, visibility: vis, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
        { binding: 5, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      ],
    });

    this.ptPipeline = device.createComputePipeline({
      label: 'Axima-RT:pathtrace',
      layout: device.createPipelineLayout({ label: 'Axima-RT:ptPipelineLayout', bindGroupLayouts: [this.ptLayout] }),
      compute: { module: this.ptModule, entryPoint: 'main' },
    });
    this.denoisePipeline = device.createComputePipeline({
      label: 'Axima-RT:denoise',
      layout: device.createPipelineLayout({ label: 'Axima-RT:denoisePipelineLayout', bindGroupLayouts: [this.denoiseLayout] }),
      compute: { module: this.denoiseModule, entryPoint: 'main' },
    });

    for (let k = 0; k < MAX_DENOISE_PASSES; k++) {
      this.dnBuffers.push(device.createBuffer({ label: `Axima-RT:denoiseParams${k}`, size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
      this.dnScratch.push(new ArrayBuffer(64));
    }
  }

  _createTexture(label, width, height) {
    return this.r.device.createTexture({
      label,
      size: [width, height],
      format: 'rgba32float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
  }

  /** 依內部解析度建立 Accum / Denoise / G-Buffer 紋理與 PT bind groups */
  createSizeDependentResources(width, height) {
    this.destroyTextures();
    this.size = { width, height };
    const device = this.r.device;
    for (const key of ['accumA', 'accumB', 'denoiseA', 'denoiseB', 'gbufNormalDepth', 'gbufAlbedo']) {
      const texture = this._createTexture(`Axima-RT:${key}`, width, height);
      this.textures[key] = { texture, view: texture.createView() };
    }
    this.dnBindGroups.clear();
    this.createBindGroups();
  }

  /** 建立 PT bind groups（場景緩衝或 Atlas 變更後需重建） */
  createBindGroups() {
    if (!this.textures.accumA) return;
    const r = this.r;
    const device = r.device;
    const buf = r.gpuBuffers;
    const common = [
      { binding: 0, resource: { buffer: r.cameraBuffer } },
      { binding: 1, resource: { buffer: r.paramsBuffer } },
      { binding: 2, resource: { buffer: buf.get('vertices') } },
      { binding: 3, resource: { buffer: buf.get('triIndices') } },
      { binding: 4, resource: { buffer: buf.get('blasNodes') } },
      { binding: 5, resource: { buffer: buf.get('tlasNodes') } },
      { binding: 6, resource: { buffer: buf.get('instances') } },
      { binding: 7, resource: { buffer: buf.get('materials') } },
      { binding: 8, resource: { buffer: buf.get('lights') } },
      { binding: 9, resource: { buffer: buf.get('emissiveTris') } },
      { binding: 11, resource: r.atlasViews.albedo },
      { binding: 12, resource: r.atlasViews.normal },
      { binding: 13, resource: r.atlasViews.orm },
      { binding: 14, resource: r.noiseView },
      { binding: 15, resource: r.noiseSampler },
      // M16：HDRI 環境圖（未啟用時為 1×1 dummy；flags bit7 控制是否取樣）
      { binding: 19, resource: r.envHdrView },
      { binding: 20, resource: r.envHdrSampler },
      // M18：temporal reprojection history UBO
      { binding: 21, resource: { buffer: r._historyBuffer } },
    ];
    const make = (label, readView, writeView) => device.createBindGroup({
      label,
      layout: this.ptLayout,
      entries: [
        ...common,
        { binding: 10, resource: readView },
        { binding: 16, resource: writeView },
        { binding: 17, resource: this.textures.gbufNormalDepth.view },
        { binding: 18, resource: this.textures.gbufAlbedo.view },
      ],
    });
    // toA: 讀 accumB、寫 accumA（sampleIndex 偶數時使用）
    this.ptBindGroupToA = make('Axima-RT:ptBindGroup:toA', this.textures.accumB.view, this.textures.accumA.view);
    // toB: 讀 accumA、寫 accumB（sampleIndex 奇數時使用）
    this.ptBindGroupToB = make('Axima-RT:ptBindGroup:toB', this.textures.accumA.view, this.textures.accumB.view);
    this.dnBindGroups.clear();
  }

  _getDenoiseBindGroup(k, srcKey, srcView, dstView, rawKey) {
    const key = `${k}:${srcKey}:${rawKey}`;
    let bg = this.dnBindGroups.get(key);
    if (!bg) {
      bg = this.r.device.createBindGroup({
        label: `Axima-RT:denoiseBindGroup:${key}`,
        layout: this.denoiseLayout,
        entries: [
          { binding: 0, resource: { buffer: this.dnBuffers[k] } },
          { binding: 1, resource: srcView },
          { binding: 2, resource: this.textures.gbufNormalDepth.view },
          { binding: 3, resource: this.textures.gbufAlbedo.view },
          { binding: 4, resource: dstView },
          { binding: 5, resource: this.textures[rawKey].view },
        ],
      });
      // binding 5 = rawAccum（原始累積，供最終 pass 依 finalMix 混合）；中間 pass 時 mix=0 不讀取
      this.dnBindGroups.set(key, bg);
    }
    return bg;
  }

  _writeDenoiseParams(k, iterations, width, height, sigmaNormal, sigmaDepth, sigmaAlbedo, mix) {
    const buf = this.dnScratch[k];
    const u32 = new Uint32Array(buf);
    const f32 = new Float32Array(buf);
    u32[0] = k;
    u32[1] = iterations;
    u32[2] = 1 << k;
    u32[3] = 0;
    f32[4] = width; f32[5] = height; f32[6] = 1 / width; f32[7] = 1 / height;
    f32[8] = sigmaNormal; f32[9] = sigmaDepth; f32[10] = sigmaAlbedo; f32[11] = 0;
    f32[12] = mix; f32[13] = 0; f32[14] = 0; f32[15] = 0;
    this.r.device.queue.writeBuffer(this.dnBuffers[k], 0, buf);
  }

  /**
   * frame: { sampleIndex, denoiseMix }
   * 編碼順序：PT compute →（可選）À-Trous 降噪鏈 → blit 至 canvas
   */
  encode(encoder, frame) {
    const r = this.r;
    const { width: W, height: H } = this.size;
    const sampleIndex = frame.sampleIndex;
    const toA = (sampleIndex % 2) === 0;
    const ctx = { device: r.device, encoder, renderer: r, frame };

    r._runHooks('beforePathtrace', ctx);
    {
      const pass = encoder.beginComputePass({ label: 'Axima-RT:pathtrace' });
      pass.setPipeline(this.ptPipeline);
      pass.setBindGroup(0, toA ? this.ptBindGroupToA : this.ptBindGroupToB);
      pass.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8), 1);
      pass.end();
    }
    r._runHooks('afterPathtrace', ctx);

    const curAccumView = toA ? this.textures.accumA.view : this.textures.accumB.view;
    const curAccumKey = toA ? 'accumA' : 'accumB';
    let finalView = curAccumView;

    const dn = r.options.denoise;
    const iterations = dn && dn.enabled ? Math.min(dn.iterations | 0, MAX_DENOISE_PASSES) : 0;
    if (iterations > 0 && frame.denoiseMix < 1) {
      r._runHooks('beforeDenoise', ctx);
      for (let k = 0; k < iterations; k++) {
        const srcView = k === 0 ? curAccumView : ((k % 2) === 1 ? this.textures.denoiseA.view : this.textures.denoiseB.view);
        const srcKey = k === 0 ? curAccumKey : ((k % 2) === 1 ? 'denoiseA' : 'denoiseB');
        const dstView = (k % 2) === 0 ? this.textures.denoiseA.view : this.textures.denoiseB.view;
        const isLast = k === iterations - 1;
        this._writeDenoiseParams(k, iterations, W, H, dn.sigmaNormal, dn.sigmaDepth, dn.sigmaAlbedo, isLast ? frame.denoiseMix : 0);
        const bg = this._getDenoiseBindGroup(k, srcKey, srcView, dstView, curAccumKey);
        const pass = encoder.beginComputePass({ label: `Axima-RT:denoise:${k}` });
        pass.setPipeline(this.denoisePipeline);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8), 1);
        pass.end();
        finalView = dstView;
      }
      r._runHooks('afterDenoise', ctx);
    }

    r._runHooks('beforeBlit', ctx);
    r.blitter.encode(encoder, finalView, {
      variant: 'unfilterable',
      exposure: r._effectiveExposure(),
      tonemapMode: r._tonemapMode(),
      srcWidth: W,
      srcHeight: H,
    });
    r._runHooks('afterBlit', ctx);
  }

  destroyTextures() {
    for (const key of Object.keys(this.textures)) {
      this.textures[key].texture.destroy();
    }
    this.textures = {};
    this.dnBindGroups.clear();
  }

  destroy() {
    this.destroyTextures();
    for (const b of this.dnBuffers) b.destroy();
    this.dnBuffers = [];
  }
}
