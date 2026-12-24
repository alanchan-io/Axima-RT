// Axima-RT 視錐體剔除：由 view-projection 矩陣取出 6 個正規化平面（Gribb–Hartmann，WebGPU clip z ∈ [0,1]）

import { Mat4, AABB, Vec3 } from './math.js';

/** 寫入單一平面並以法線長度正規化；退化（長度 0 或非有限）時寫入零平面（保守：不剔除任何物件） */
function _setPlane(planes, o, a, b, c, d) {
  const len = Math.hypot(a, b, c);
  if (Number.isFinite(len) && len > 1e-12) {
    const inv = 1 / len;
    planes[o] = a * inv;
    planes[o + 1] = b * inv;
    planes[o + 2] = c * inv;
    planes[o + 3] = d * inv;
  } else {
    planes[o] = 0;
    planes[o + 1] = 0;
    planes[o + 2] = 0;
    planes[o + 3] = 0;
  }
}

export class Frustum {
  /** @param {Mat4} [matrix] 可選：建構時即設定 view-projection 矩陣 */
  constructor(matrix = null) {
    this.planes = new Float32Array(24);
    if (matrix !== null && matrix !== undefined) this.setFromProjectionMatrix(matrix);
  }

  /**
   * 由 column-major view-projection 矩陣取出 6 個平面 (a,b,c,d)，內側為 a·x+b·y+c·z+d ≥ 0。
   * 平面順序：left、right、bottom、top、near、far。
   */
  setFromProjectionMatrix(m) {
    if (!(m instanceof Mat4)) throw new Error('Axima-RT: Frustum.setFromProjectionMatrix requires a Mat4');
    const e = m.elements;
    if (!e || e.length !== 16) throw new Error('Axima-RT: Frustum.setFromProjectionMatrix matrix elements must have length 16');
    for (let i = 0; i < 16; i++) {
      if (!Number.isFinite(e[i])) throw new Error(`Axima-RT: Frustum.setFromProjectionMatrix matrix element ${i} is not finite`);
    }
    // column-major：row r 的分量為 e[r], e[4+r], e[8+r], e[12+r]
    // clip 內側：−w ≤ x ≤ w、−w ≤ y ≤ w、0 ≤ z ≤ w
    const r3a = e[3], r3b = e[7], r3c = e[11], r3d = e[15];
    const planes = this.planes;
    _setPlane(planes, 0, r3a + e[0], r3b + e[4], r3c + e[8], r3d + e[12]);   // x ≥ −w：w + x
    _setPlane(planes, 4, r3a - e[0], r3b - e[4], r3c - e[8], r3d - e[12]);   // x ≤ w：w − x
    _setPlane(planes, 8, r3a + e[1], r3b + e[5], r3c + e[9], r3d + e[13]);   // y ≥ −w：w + y
    _setPlane(planes, 12, r3a - e[1], r3b - e[5], r3c - e[9], r3d - e[13]);  // y ≤ w：w − y
    _setPlane(planes, 16, e[2], e[6], e[10], e[14]);                         // z ≥ 0：z（近平面）
    _setPlane(planes, 20, r3a - e[2], r3b - e[6], r3c - e[10], r3d - e[14]); // z ≤ w：w − z（遠平面）
    return this;
  }

  /** 保守 AABB 測試：任一平面上 AABB 的正頂點在負側即不相交 */
  intersectsAABB(aabb) {
    if (!(aabb instanceof AABB)) throw new Error('Axima-RT: Frustum.intersectsAABB requires an AABB');
    if (aabb.isEmpty()) return false;
    const { min, max } = aabb;
    if (!Number.isFinite(min.x) || !Number.isFinite(min.y) || !Number.isFinite(min.z) ||
        !Number.isFinite(max.x) || !Number.isFinite(max.y) || !Number.isFinite(max.z)) {
      throw new Error('Axima-RT: Frustum.intersectsAABB requires finite AABB bounds');
    }
    const p = this.planes;
    for (let o = 0; o < 24; o += 4) {
      const a = p[o], b = p[o + 1], c = p[o + 2], d = p[o + 3];
      const px = a >= 0 ? max.x : min.x;
      const py = b >= 0 ? max.y : min.y;
      const pz = c >= 0 ? max.z : min.z;
      if (a * px + b * py + c * pz + d < 0) return false;
    }
    return true;
  }

  /** 球體測試：任一平面到球心的距離小於 −radius 即不相交 */
  intersectsSphere(center, radius) {
    if (!(center instanceof Vec3)) throw new Error('Axima-RT: Frustum.intersectsSphere requires a Vec3 center');
    if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z)) {
      throw new Error('Axima-RT: Frustum.intersectsSphere center must have finite components');
    }
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius < 0) {
      throw new Error(`Axima-RT: Frustum.intersectsSphere radius must be a finite number >= 0 (got ${radius})`);
    }
    const p = this.planes;
    for (let o = 0; o < 24; o += 4) {
      if (p[o] * center.x + p[o + 1] * center.y + p[o + 2] * center.z + p[o + 3] < -radius) return false;
    }
    return true;
  }
}
