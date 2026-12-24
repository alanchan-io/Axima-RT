// CPU BVH（binned SAH）與 TLAS；節點格式與 GPU 相同（AGENTS.md §4.2、§7）

import { AABB, Vec3 } from './math.js';
import { BVH_NODE_STRIDE, BVH_NODE_OFFSETS } from './gpu_buffer.js';

const NODE_WORDS = BVH_NODE_STRIDE / 4; // 32 bytes = 8 words
const W_BMIN = BVH_NODE_OFFSETS.bmin / 4; // 0
const W_LF = BVH_NODE_OFFSETS.leftFirst / 4; // 3
const W_BMAX = BVH_NODE_OFFSETS.bmax / 4; // 4
const W_COUNT = BVH_NODE_OFFSETS.count / 4; // 7

const TRAVERSAL_COST = 1;
const PARALLEL_EPS = 1e-12;
const TRI_EPS = 1e-9;
const TLAS_BINS = 12;

/**
 * GPU 走訪堆疊為 `array<u32, 64>`（bvh.wgsl）：最多同時存放 63 個節點。
 * 走訪最壞情況（一路向右）於深度 d 的內部節點彈出後 sp = d，`if (sp < 62)` 才推入子節點，
 * 因此葉節點深度上限為 62。CPU 建樹後回報 maxDepth，renderer 上傳前檢查，超限即大聲 throw。
 */
export const GPU_BVH_MAX_DEPTH = 62;

/**
 * 建立節點樹（depth-first 明確堆疊，節點索引先配發左右子再遞迴）。
 * order 會被原地重排成葉節點連續的順序。
 * directLeaf=true 時葉節點改存原始圖元索引（僅當該段原始索引連續，否則繼續切分）。
 */
function buildNodes(primCount, centroids, bounds, order, maxLeafSize, bins, directLeaf) {
  const maxNodes = primCount * 2 - 1;
  let capacity = Math.min(maxNodes, 64);
  let buffer = new ArrayBuffer(capacity * BVH_NODE_STRIDE);
  let f32 = new Float32Array(buffer);
  let u32 = new Uint32Array(buffer);
  let nodeCount = 1; // 根節點固定為 0

  const grow = () => {
    const nextCap = Math.min(maxNodes, capacity * 2);
    if (nextCap <= capacity) throw new Error('Axima-RT: BVH node capacity exceeded');
    const next = new ArrayBuffer(nextCap * BVH_NODE_STRIDE);
    new Uint8Array(next).set(new Uint8Array(buffer, 0, nodeCount * BVH_NODE_STRIDE));
    buffer = next;
    f32 = new Float32Array(next);
    u32 = new Uint32Array(next);
    capacity = nextCap;
  };

  // SAH 暫存，整個建置重用
  const binCount = new Int32Array(bins);
  const binMinX = new Float32Array(bins), binMinY = new Float32Array(bins), binMinZ = new Float32Array(bins);
  const binMaxX = new Float32Array(bins), binMaxY = new Float32Array(bins), binMaxZ = new Float32Array(bins);
  const leftArea = new Float32Array(bins), rightArea = new Float32Array(bins);
  const leftCount = new Int32Array(bins), rightCount = new Int32Array(bins);

  const stack = [0, 0, primCount]; // 每組三個：node, start, end

  while (stack.length > 0) {
    const end = stack.pop();
    const start = stack.pop();
    const node = stack.pop();
    const count = end - start;

    // 節點 AABB 與質心 AABB
    let nminX = Infinity, nminY = Infinity, nminZ = Infinity;
    let nmaxX = -Infinity, nmaxY = -Infinity, nmaxZ = -Infinity;
    let cminX = Infinity, cminY = Infinity, cminZ = Infinity;
    let cmaxX = -Infinity, cmaxY = -Infinity, cmaxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const p = order[i];
      const b = p * 6;
      const x0 = bounds[b], y0 = bounds[b + 1], z0 = bounds[b + 2];
      const x1 = bounds[b + 3], y1 = bounds[b + 4], z1 = bounds[b + 5];
      if (x0 < nminX) nminX = x0;
      if (y0 < nminY) nminY = y0;
      if (z0 < nminZ) nminZ = z0;
      if (x1 > nmaxX) nmaxX = x1;
      if (y1 > nmaxY) nmaxY = y1;
      if (z1 > nmaxZ) nmaxZ = z1;
      const c = p * 3;
      const cx = centroids[c], cy = centroids[c + 1], cz = centroids[c + 2];
      if (cx < cminX) cminX = cx;
      if (cx > cmaxX) cmaxX = cx;
      if (cy < cminY) cminY = cy;
      if (cy > cmaxY) cmaxY = cy;
      if (cz < cminZ) cminZ = cz;
      if (cz > cmaxZ) cmaxZ = cz;
    }

    const w = node * NODE_WORDS;
    f32[w + W_BMIN] = nminX;
    f32[w + W_BMIN + 1] = nminY;
    f32[w + W_BMIN + 2] = nminZ;
    f32[w + W_BMAX] = nmaxX;
    f32[w + W_BMAX + 1] = nmaxY;
    f32[w + W_BMAX + 2] = nmaxZ;

    // 葉節點：嚴格遵守 count <= maxLeafSize（AGENTS §7）
    let leaf = count <= maxLeafSize;
    let leafFirst = start;
    if (leaf && directLeaf) {
      if (count === 1) {
        leafFirst = order[start];
      } else {
        let lo = order[start], hi = lo;
        for (let i = start + 1; i < end; i++) {
          const v = order[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        // 只有原始索引連續時 leftFirst..+count 才能直接對應輸入陣列
        if (hi - lo + 1 === count) leafFirst = lo;
        else leaf = false;
      }
    }
    if (leaf) {
      u32[w + W_LF] = leafFirst;
      u32[w + W_COUNT] = count;
      continue;
    }

    // 最佳 SAH 切分：成本 = traversalCost + (LA·NL + RA·NR) / 父表面積
    const sx = nmaxX - nminX, sy = nmaxY - nminY, sz = nmaxZ - nminZ;
    const parentArea = 2 * (sx * sy + sy * sz + sz * sx);
    const invParentArea = parentArea > 0 ? 1 / parentArea : 0;
    let bestCost = Infinity, bestAxis = -1, bestBin = -1;

    for (let axis = 0; axis < 3; axis++) {
      const cMin = axis === 0 ? cminX : axis === 1 ? cminY : cminZ;
      const cMax = axis === 0 ? cmaxX : axis === 1 ? cmaxY : cmaxZ;
      const extent = cMax - cMin;
      if (!(extent > 0)) continue;

      for (let b = 0; b < bins; b++) {
        binCount[b] = 0;
        binMinX[b] = Infinity; binMinY[b] = Infinity; binMinZ[b] = Infinity;
        binMaxX[b] = -Infinity; binMaxY[b] = -Infinity; binMaxZ[b] = -Infinity;
      }
      const scale = bins / extent;
      for (let i = start; i < end; i++) {
        const p = order[i];
        const raw = (centroids[p * 3 + axis] - cMin) * scale;
        const b = raw >= bins ? bins - 1 : raw > 0 ? raw | 0 : 0;
        binCount[b]++;
        const pb = p * 6;
        const x0 = bounds[pb], y0 = bounds[pb + 1], z0 = bounds[pb + 2];
        const x1 = bounds[pb + 3], y1 = bounds[pb + 4], z1 = bounds[pb + 5];
        if (x0 < binMinX[b]) binMinX[b] = x0;
        if (y0 < binMinY[b]) binMinY[b] = y0;
        if (z0 < binMinZ[b]) binMinZ[b] = z0;
        if (x1 > binMaxX[b]) binMaxX[b] = x1;
        if (y1 > binMaxY[b]) binMaxY[b] = y1;
        if (z1 > binMaxZ[b]) binMaxZ[b] = z1;
      }

      // 前綴 bin AABB 聯集
      let lminX = Infinity, lminY = Infinity, lminZ = Infinity;
      let lmaxX = -Infinity, lmaxY = -Infinity, lmaxZ = -Infinity;
      let acc = 0;
      for (let b = 0; b < bins; b++) {
        const bc = binCount[b];
        acc += bc;
        if (bc > 0) {
          if (binMinX[b] < lminX) lminX = binMinX[b];
          if (binMinY[b] < lminY) lminY = binMinY[b];
          if (binMinZ[b] < lminZ) lminZ = binMinZ[b];
          if (binMaxX[b] > lmaxX) lmaxX = binMaxX[b];
          if (binMaxY[b] > lmaxY) lmaxY = binMaxY[b];
          if (binMaxZ[b] > lmaxZ) lmaxZ = binMaxZ[b];
        }
        leftCount[b] = acc;
        if (acc > 0) {
          const ax = lmaxX - lminX, ay = lmaxY - lminY, az = lmaxZ - lminZ;
          leftArea[b] = 2 * (ax * ay + ay * az + az * ax);
        } else {
          leftArea[b] = 0;
        }
      }
      // 後綴 bin AABB 聯集
      let rminX = Infinity, rminY = Infinity, rminZ = Infinity;
      let rmaxX = -Infinity, rmaxY = -Infinity, rmaxZ = -Infinity;
      acc = 0;
      for (let b = bins - 1; b >= 0; b--) {
        const bc = binCount[b];
        acc += bc;
        if (bc > 0) {
          if (binMinX[b] < rminX) rminX = binMinX[b];
          if (binMinY[b] < rminY) rminY = binMinY[b];
          if (binMinZ[b] < rminZ) rminZ = binMinZ[b];
          if (binMaxX[b] > rmaxX) rmaxX = binMaxX[b];
          if (binMaxY[b] > rmaxY) rmaxY = binMaxY[b];
          if (binMaxZ[b] > rmaxZ) rmaxZ = binMaxZ[b];
        }
        rightCount[b] = acc;
        if (acc > 0) {
          const ax = rmaxX - rminX, ay = rmaxY - rminY, az = rmaxZ - rminZ;
          rightArea[b] = 2 * (ax * ay + ay * az + az * ax);
        } else {
          rightArea[b] = 0;
        }
      }
      for (let b = 0; b < bins - 1; b++) {
        const lc = leftCount[b], rc = rightCount[b + 1];
        if (lc === 0 || rc === 0) continue;
        const cost = TRAVERSAL_COST + (leftArea[b] * lc + rightArea[b + 1] * rc) * invParentArea;
        if (cost < bestCost) {
          bestCost = cost;
          bestAxis = axis;
          bestBin = b;
        }
      }
    }

    let mid;
    if (bestAxis < 0) {
      // 退化（質心全同或無有效 bin 切分）：以索引平分
      mid = (start + end) >> 1;
    } else {
      // 依最佳 bin 原地分割 order
      const cMin = bestAxis === 0 ? cminX : bestAxis === 1 ? cminY : cminZ;
      const cMax = bestAxis === 0 ? cmaxX : bestAxis === 1 ? cmaxY : cmaxZ;
      const scale = bins / (cMax - cMin);
      let i = start, j = end - 1;
      while (i <= j) {
        const p = order[i];
        const raw = (centroids[p * 3 + bestAxis] - cMin) * scale;
        const b = raw >= bins ? bins - 1 : raw > 0 ? raw | 0 : 0;
        if (b <= bestBin) {
          i++;
        } else {
          order[i] = order[j];
          order[j] = p;
          j--;
        }
      }
      mid = i;
      if (mid === start || mid === end) mid = (start + end) >> 1;
    }

    if (nodeCount + 2 > capacity) grow();
    const left = nodeCount;
    const right = left + 1;
    nodeCount += 2;
    u32[w + W_LF] = left;
    u32[w + W_COUNT] = 0;
    stack.push(right, mid, end, left, start, mid);
  }

  // 樹深（葉節點深度上限檢查用）：內部節點 leftFirst 為左子、left+1 為右子（見上方配發）
  let maxDepth = 0;
  {
    const stNode = [0];
    const stDepth = [0];
    while (stNode.length > 0) {
      const nd = stNode.pop();
      const dp = stDepth.pop();
      if (dp > maxDepth) maxDepth = dp;
      const wn = nd * NODE_WORDS;
      if (u32[wn + W_COUNT] === 0) {
        const lf = u32[wn + W_LF];
        stNode.push(lf, lf + 1);
        stDepth.push(dp + 1, dp + 1);
      }
    }
  }

  const used = nodeCount * BVH_NODE_STRIDE;
  const out = used === buffer.byteLength ? buffer : buffer.slice(0, used);
  return { buffer: out, nodeCount, maxDepth };
}

function assertArrayLike(value, label) {
  if (!value || typeof value !== 'object' || typeof value.length !== 'number') {
    throw new Error(`Axima-RT: BVH.build ${label} must be an array or typed array`);
  }
}

export class BVH {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object') throw new Error('Axima-RT: BVH options must be an object');
    const { maxLeafSize = 4, bins = 12 } = options;
    if (!Number.isInteger(maxLeafSize) || maxLeafSize < 1) {
      throw new Error(`Axima-RT: BVH maxLeafSize must be a positive integer (got ${maxLeafSize})`);
    }
    if (!Number.isInteger(bins) || bins < 2) {
      throw new Error(`Axima-RT: BVH bins must be an integer >= 2 (got ${bins})`);
    }
    this.maxLeafSize = maxLeafSize;
    this.bins = bins;
    const empty = new ArrayBuffer(0);
    this.nodes = { u32: new Uint32Array(empty), f32: new Float32Array(empty), count: 0 };
    this.nodeCount = 0;
    this.maxDepth = 0;
    this.triOrder = new Uint32Array(0);
    this.bounds = new AABB();
    this._built = false;
    this._v0 = null;
    this._v1 = null;
    this._v2 = null;
    this._stack = new Uint32Array(64);
  }

  build(positions, indices) {
    assertArrayLike(positions, 'positions');
    assertArrayLike(indices, 'indices');
    if (positions.length % 3 !== 0) {
      throw new Error(`Axima-RT: BVH.build positions length ${positions.length} is not a multiple of 3`);
    }
    if (indices.length % 3 !== 0) {
      throw new Error(`Axima-RT: BVH.build indices length ${indices.length} is not a multiple of 3`);
    }
    const triCount = indices.length / 3;
    if (triCount === 0) throw new Error('Axima-RT: BVH.build requires at least one triangle');
    const vertexCount = positions.length / 3;

    for (let i = 0; i < positions.length; i++) {
      if (!Number.isFinite(positions[i])) {
        throw new Error(`Axima-RT: BVH.build positions contains non-finite value at index ${i}`);
      }
    }
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
        throw new Error(`Axima-RT: BVH.build triangle index ${idx} out of range [0, ${vertexCount})`);
      }
    }

    // SoA：頂點座標、質心、AABB（皆以 float32 儲存，與 GPU 精度一致）
    const v0 = new Float32Array(triCount * 3);
    const v1 = new Float32Array(triCount * 3);
    const v2 = new Float32Array(triCount * 3);
    const centroids = new Float32Array(triCount * 3);
    const primBounds = new Float32Array(triCount * 6);
    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3] * 3, i1 = indices[t * 3 + 1] * 3, i2 = indices[t * 3 + 2] * 3;
      const t3 = t * 3;
      v0[t3] = positions[i0]; v0[t3 + 1] = positions[i0 + 1]; v0[t3 + 2] = positions[i0 + 2];
      v1[t3] = positions[i1]; v1[t3 + 1] = positions[i1 + 1]; v1[t3 + 2] = positions[i1 + 2];
      v2[t3] = positions[i2]; v2[t3 + 1] = positions[i2 + 1]; v2[t3 + 2] = positions[i2 + 2];
      const x0 = v0[t3], y0 = v0[t3 + 1], z0 = v0[t3 + 2];
      const x1 = v1[t3], y1 = v1[t3 + 1], z1 = v1[t3 + 2];
      const x2 = v2[t3], y2 = v2[t3 + 1], z2 = v2[t3 + 2];
      centroids[t3] = (x0 + x1 + x2) / 3;
      centroids[t3 + 1] = (y0 + y1 + y2) / 3;
      centroids[t3 + 2] = (z0 + z1 + z2) / 3;
      const b = t * 6;
      primBounds[b] = Math.min(x0, x1, x2);
      primBounds[b + 1] = Math.min(y0, y1, y2);
      primBounds[b + 2] = Math.min(z0, z1, z2);
      primBounds[b + 3] = Math.max(x0, x1, x2);
      primBounds[b + 4] = Math.max(y0, y1, y2);
      primBounds[b + 5] = Math.max(z0, z1, z2);
    }

    const order = new Uint32Array(triCount);
    for (let i = 0; i < triCount; i++) order[i] = i;

    const { buffer, nodeCount, maxDepth } = buildNodes(triCount, centroids, primBounds, order, this.maxLeafSize, this.bins, false);

    this._v0 = v0;
    this._v1 = v1;
    this._v2 = v2;
    this.triOrder = order;
    this.nodeCount = nodeCount;
    this.maxDepth = maxDepth;
    this.nodes = { u32: new Uint32Array(buffer), f32: new Float32Array(buffer), count: nodeCount };
    this.bounds = new AABB(
      new Vec3(this.nodes.f32[0], this.nodes.f32[1], this.nodes.f32[2]),
      new Vec3(this.nodes.f32[4], this.nodes.f32[5], this.nodes.f32[6]),
    );
    this._built = true;
    return this;
  }

  intersect(ray, tMin = 0, tMax = Infinity) {
    if (!this._built) throw new Error('Axima-RT: BVH.intersect called before build()');
    if (!ray || typeof ray !== 'object' || !ray.origin || !ray.direction) {
      throw new Error('Axima-RT: BVH.intersect requires ray { origin, direction }');
    }
    const o = ray.origin, d = ray.direction;
    const ox = o.x, oy = o.y, oz = o.z;
    const dx = d.x, dy = d.y, dz = d.z;
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz) ||
        !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
      throw new Error('Axima-RT: BVH.intersect ray origin/direction must have finite components');
    }
    if (typeof tMin !== 'number' || Number.isNaN(tMin)) throw new Error('Axima-RT: BVH.intersect tMin must be a number');
    if (typeof tMax !== 'number' || Number.isNaN(tMax)) throw new Error('Axima-RT: BVH.intersect tMax must be a number');
    if (tMax < tMin) return null;

    const px0 = Math.abs(dx) < PARALLEL_EPS;
    const py0 = Math.abs(dy) < PARALLEL_EPS;
    const pz0 = Math.abs(dz) < PARALLEL_EPS;
    const invX = px0 ? 0 : 1 / dx;
    const invY = py0 ? 0 : 1 / dy;
    const invZ = pz0 ? 0 : 1 / dz;

    const u32 = this.nodes.u32, f32 = this.nodes.f32;
    const v0 = this._v0, v1 = this._v1, v2 = this._v2;
    const triOrder = this.triOrder;

    let stack = this._stack;
    let sp = 0;
    stack[sp++] = 0;
    let bestT = tMax, bestTri = -1, bestU = 0, bestV = 0;

    while (sp > 0) {
      const node = stack[--sp];
      const w = node * NODE_WORDS;

      // AABB slab：|d| < 1e-12 的軸單獨檢查原點是否落在區間內
      let t0 = tMin, t1 = bestT;
      {
        const mn = f32[w + W_BMIN], mx = f32[w + W_BMAX];
        if (px0) {
          if (ox < mn || ox > mx) continue;
        } else {
          let ta = (mn - ox) * invX, tb = (mx - ox) * invX;
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
          if (ta > t0) t0 = ta;
          if (tb < t1) t1 = tb;
          if (t0 > t1) continue;
        }
      }
      {
        const mn = f32[w + W_BMIN + 1], mx = f32[w + W_BMAX + 1];
        if (py0) {
          if (oy < mn || oy > mx) continue;
        } else {
          let ta = (mn - oy) * invY, tb = (mx - oy) * invY;
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
          if (ta > t0) t0 = ta;
          if (tb < t1) t1 = tb;
          if (t0 > t1) continue;
        }
      }
      {
        const mn = f32[w + W_BMIN + 2], mx = f32[w + W_BMAX + 2];
        if (pz0) {
          if (oz < mn || oz > mx) continue;
        } else {
          let ta = (mn - oz) * invZ, tb = (mx - oz) * invZ;
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
          if (ta > t0) t0 = ta;
          if (tb < t1) t1 = tb;
          if (t0 > t1) continue;
        }
      }

      const lf = u32[w + W_LF];
      const cnt = u32[w + W_COUNT];
      if (cnt > 0) {
        // 葉節點：Möller–Trumbore（雙面、cull 關閉）
        for (let k = lf, ke = lf + cnt; k < ke; k++) {
          const p = triOrder[k];
          const p3 = p * 3;
          const ax = v0[p3], ay = v0[p3 + 1], az = v0[p3 + 2];
          const e1x = v1[p3] - ax, e1y = v1[p3 + 1] - ay, e1z = v1[p3 + 2] - az;
          const e2x = v2[p3] - ax, e2y = v2[p3 + 1] - ay, e2z = v2[p3 + 2] - az;
          const pvx = dy * e2z - dz * e2y;
          const pvy = dz * e2x - dx * e2z;
          const pvz = dx * e2y - dy * e2x;
          const det = e1x * pvx + e1y * pvy + e1z * pvz;
          if (det > -TRI_EPS && det < TRI_EPS) continue;
          const invDet = 1 / det;
          const tx = ox - ax, ty = oy - ay, tz = oz - az;
          const u = (tx * pvx + ty * pvy + tz * pvz) * invDet;
          if (u < 0 || u > 1) continue;
          const qvx = ty * e1z - tz * e1y;
          const qvy = tz * e1x - tx * e1z;
          const qvz = tx * e1y - ty * e1x;
          const v = (dx * qvx + dy * qvy + dz * qvz) * invDet;
          if (v < 0 || u + v > 1) continue;
          const t = (e2x * qvx + e2y * qvy + e2z * qvz) * invDet;
          if (t < tMin || t > bestT) continue;
          // 同 t 時取較小原始三角形索引，與暴力法（依索引順序、嚴格小於）一致
          if (t < bestT || bestTri < 0 || p < bestTri) {
            bestT = t;
            bestTri = p;
            bestU = u;
            bestV = v;
          }
        }
      } else {
        if (sp + 2 > stack.length) {
          const next = new Uint32Array(stack.length * 2);
          next.set(stack);
          stack = next;
          this._stack = next;
        }
        stack[sp++] = lf;
        stack[sp++] = lf + 1;
      }
    }

    if (bestTri < 0) return null;
    return { t: bestT, tri: bestTri, u: bestU, v: bestV };
  }
}

export class TLAS {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object') throw new Error('Axima-RT: TLAS options must be an object');
    const { maxLeafSize = 1 } = options;
    if (!Number.isInteger(maxLeafSize) || maxLeafSize < 1) {
      throw new Error(`Axima-RT: TLAS maxLeafSize must be a positive integer (got ${maxLeafSize})`);
    }
    this.maxLeafSize = maxLeafSize;
    const empty = new ArrayBuffer(0);
    this.nodes = { u32: new Uint32Array(empty), f32: new Float32Array(empty), count: 0 };
    this.nodeCount = 0;
    this.maxDepth = 0;
    this.bounds = new AABB();
  }

  build(boxes) {
    if (!Array.isArray(boxes)) throw new Error('Axima-RT: TLAS.build boxes must be an array of { min, max }');
    const count = boxes.length;
    if (count === 0) throw new Error('Axima-RT: TLAS.build requires at least one box');

    const centroids = new Float32Array(count * 3);
    const primBounds = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const box = boxes[i];
      if (!box || typeof box !== 'object' || !box.min || !box.max) {
        throw new Error(`Axima-RT: TLAS.build box ${i} must have { min:[x,y,z], max:[x,y,z] }`);
      }
      const mn = box.min, mx = box.max;
      if (typeof mn.length !== 'number' || mn.length < 3 || typeof mx.length !== 'number' || mx.length < 3) {
        throw new Error(`Axima-RT: TLAS.build box ${i} min/max must have 3 components`);
      }
      const x0 = mn[0], y0 = mn[1], z0 = mn[2];
      const x1 = mx[0], y1 = mx[1], z1 = mx[2];
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0) ||
          !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1)) {
        throw new Error(`Axima-RT: TLAS.build box ${i} contains non-finite value`);
      }
      if (x0 > x1 || y0 > y1 || z0 > z1) {
        throw new Error(`Axima-RT: TLAS.build box ${i} has min > max`);
      }
      const b = i * 6;
      primBounds[b] = x0; primBounds[b + 1] = y0; primBounds[b + 2] = z0;
      primBounds[b + 3] = x1; primBounds[b + 4] = y1; primBounds[b + 5] = z1;
      const c = i * 3;
      centroids[c] = (primBounds[b] + primBounds[b + 3]) * 0.5;
      centroids[c + 1] = (primBounds[b + 1] + primBounds[b + 4]) * 0.5;
      centroids[c + 2] = (primBounds[b + 2] + primBounds[b + 5]) * 0.5;
    }

    const order = new Uint32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;

    // 葉節點 leftFirst 必須指向輸入 boxes 的原始索引，因此 directLeaf=true
    const { buffer, nodeCount, maxDepth } = buildNodes(count, centroids, primBounds, order, this.maxLeafSize, TLAS_BINS, true);

    this.nodeCount = nodeCount;
    this.maxDepth = maxDepth;
    this.nodes = { u32: new Uint32Array(buffer), f32: new Float32Array(buffer), count: nodeCount };
    this.bounds = new AABB(
      new Vec3(this.nodes.f32[0], this.nodes.f32[1], this.nodes.f32[2]),
      new Vec3(this.nodes.f32[4], this.nodes.f32[5], this.nodes.f32[6]),
    );
    return this;
  }
}
