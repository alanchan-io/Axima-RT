// Axima-RT 關鍵幀動畫：AnimationClip / AnimationMixer（glTF 相容：translation/rotation/scale/weights，LINEAR/STEP/CUBICSPLINE）

const TRACK_TYPES = new Set(['translation', 'rotation', 'scale', 'weights']);
const INTERPOLATIONS = new Set(['LINEAR', 'STEP', 'CUBICSPLINE']);
const TRANSFORM_COMPONENTS = { translation: 3, rotation: 4, scale: 3 };
const TRANSFORM_PROP = { translation: 'position', rotation: 'quaternion', scale: 'scale' };

function _isNumericArray(x) {
  return Array.isArray(x) || (ArrayBuffer.isView(x) && !(x instanceof DataView));
}

function _normalizeQuat(x, y, z, w, out) {
  const len = Math.hypot(x, y, z, w);
  if (Number.isFinite(len) && len > 1e-12) {
    const inv = 1 / len;
    out[0] = x * inv; out[1] = y * inv; out[2] = z * inv; out[3] = w * inv;
  } else if (Number.isFinite(len)) {
    out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1;
  } else {
    throw new Error('Axima-RT: animation rotation produced a non-finite quaternion');
  }
}

// 最短路徑球面線性插值；輸入先正規化，輸出寫入 out 並正規化
function _slerpQuat(ax, ay, az, aw, bx, by, bz, bw, t, out) {
  let al = Math.hypot(ax, ay, az, aw);
  if (al > 1e-12 && Number.isFinite(al)) { ax /= al; ay /= al; az /= al; aw /= al; } else { ax = 0; ay = 0; az = 0; aw = 1; }
  let bl = Math.hypot(bx, by, bz, bw);
  if (bl > 1e-12 && Number.isFinite(bl)) { bx /= bl; by /= bl; bz /= bl; bw /= bl; } else { bx = 0; by = 0; bz = 0; bw = 1; }
  if (t <= 0) { out[0] = ax; out[1] = ay; out[2] = az; out[3] = aw; return; }
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (cos > 0.999999) {
    out[0] = ax + (bx - ax) * t; out[1] = ay + (by - ay) * t; out[2] = az + (bz - az) * t; out[3] = aw + (bw - aw) * t;
  } else {
    const theta = Math.acos(cos > 1 ? 1 : cos);
    const sinTheta = Math.sin(theta);
    const ra = Math.sin((1 - t) * theta) / sinTheta;
    const rb = Math.sin(t * theta) / sinTheta;
    out[0] = ax * ra + bx * rb; out[1] = ay * ra + by * rb; out[2] = az * ra + bz * rb; out[3] = aw * ra + bw * rb;
  }
  _normalizeQuat(out[0], out[1], out[2], out[3], out);
}

// 回傳 k 使 times[k] <= t < times[k + 1]（t 需位於 times[0] 與 times[last] 嚴格之間）
function _findSegment(times, t) {
  let lo = 0, hi = times.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  return lo;
}

function _normalizeTrack(track, index) {
  if (!track || typeof track !== 'object' || Array.isArray(track)) {
    throw new Error(`Axima-RT: animation track ${index} must be an object`);
  }
  const type = track.type;
  if (!TRACK_TYPES.has(type)) {
    throw new Error(`Axima-RT: animation track ${index} has invalid type "${type}" (expected translation, rotation, scale or weights)`);
  }
  const target = track.target;
  const targetOk = (target !== null && typeof target === 'object' && !Array.isArray(target)) ||
    (typeof target === 'function') || (typeof target === 'string' && target.length > 0);
  if (!targetOk) {
    throw new Error(`Axima-RT: animation track ${index} target must be an object or non-empty string`);
  }
  const interpolation = track.interpolation === undefined ? 'LINEAR' : track.interpolation;
  if (!INTERPOLATIONS.has(interpolation)) {
    throw new Error(`Axima-RT: animation track ${index} has invalid interpolation "${interpolation}" (expected LINEAR, STEP or CUBICSPLINE)`);
  }
  const times = track.times;
  const values = track.values;
  if (!_isNumericArray(times)) throw new Error(`Axima-RT: animation track ${index} times must be a Float32Array or number[]`);
  if (times.length === 0) throw new Error(`Axima-RT: animation track ${index} times must not be empty`);
  if (!_isNumericArray(values)) throw new Error(`Axima-RT: animation track ${index} values must be a Float32Array or number[]`);
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new Error(`Axima-RT: animation track ${index} times[${i}] must be a finite number`);
    }
    if (i > 0 && !(t > times[i - 1])) {
      throw new Error(`Axima-RT: animation track ${index} times must be strictly ascending (times[${i}] = ${t} <= times[${i - 1}] = ${times[i - 1]})`);
    }
  }
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`Axima-RT: animation track ${index} values[${i}] must be a finite number`);
    }
  }
  const keyMul = interpolation === 'CUBICSPLINE' ? 3 : 1;
  const normalized = { type, target, times, values, interpolation };
  if (type === 'weights') {
    const perKey = values.length / times.length;
    if (!Number.isInteger(perKey) || perKey <= 0) {
      throw new Error(`Axima-RT: animation weights track ${index} values length ${values.length} must equal times.length (${times.length}) × ${keyMul === 3 ? '3 × ' : ''}weightCount`);
    }
    const weightCount = perKey / keyMul;
    if (!Number.isInteger(weightCount) || weightCount <= 0) {
      throw new Error(`Axima-RT: animation weights track ${index} values length ${values.length} must equal times.length (${times.length}) × ${keyMul === 3 ? '3 × ' : ''}weightCount`);
    }
    if (track.weightCount !== undefined) {
      if (!Number.isInteger(track.weightCount) || track.weightCount !== weightCount) {
        throw new Error(`Axima-RT: animation weights track ${index} weightCount ${track.weightCount} does not match values length ${values.length} (computed ${weightCount})`);
      }
    }
    normalized.weightCount = weightCount;
  } else {
    const components = TRANSFORM_COMPONENTS[type];
    const expected = times.length * components * keyMul;
    if (values.length !== expected) {
      throw new Error(`Axima-RT: animation ${type} track ${index} values length ${values.length} must equal times.length (${times.length}) × ${components}${keyMul === 3 ? ' × 3 (CUBICSPLINE)' : ''} = ${expected}`);
    }
    if (type === 'rotation') {
      const stride = components * keyMul;
      const valueOffset = interpolation === 'CUBICSPLINE' ? components : 0;
      for (let k = 0; k < times.length; k++) {
        const o = k * stride + valueOffset;
        if (Math.hypot(values[o], values[o + 1], values[o + 2], values[o + 3]) < 1e-12) {
          throw new Error(`Axima-RT: animation rotation track ${index} key ${k} must be a non-zero quaternion`);
        }
      }
    }
  }
  return normalized;
}

export class AnimationClip {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error('Axima-RT: AnimationClip options must be an object');
    }
    const { name = 'clip', duration = 0, tracks = [] } = options;
    if (typeof name !== 'string') throw new Error('Axima-RT: AnimationClip name must be a string');
    if (typeof duration !== 'number' || !Number.isFinite(duration)) {
      throw new Error('Axima-RT: AnimationClip duration must be a finite number');
    }
    if (!Array.isArray(tracks)) throw new Error('Axima-RT: AnimationClip tracks must be an array');
    const normalizedTracks = tracks.map((track, i) => _normalizeTrack(track, i));
    let maxTime = 0;
    for (let i = 0; i < normalizedTracks.length; i++) {
      const ts = normalizedTracks[i].times;
      const last = ts[ts.length - 1];
      if (last > maxTime) maxTime = last;
    }
    this.name = name;
    this.duration = duration > 0 ? duration : maxTime;
    this.tracks = normalizedTracks;
  }
}

const _SAMPLE = new Float64Array(4);

function _sampleTransform(binding, t) {
  const track = binding.track;
  const target = binding.target;
  const type = binding.type;
  const components = binding.components;
  const interpolation = binding.interpolation;
  const times = track.times;
  const values = track.values;
  const n = times.length;
  const out = _SAMPLE;
  if (interpolation === 'CUBICSPLINE') {
    if (t <= times[0]) {
      for (let c = 0; c < components; c++) out[c] = values[components + c];
    } else if (t >= times[n - 1]) {
      for (let c = 0; c < components; c++) out[c] = values[(n - 1) * components * 3 + components + c];
    } else {
      const k = _findSegment(times, t);
      const stride = components * 3;
      const dt = times[k + 1] - times[k];
      const s = (t - times[k]) / dt;
      const s2 = s * s, s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1;
      const h10 = s3 - 2 * s2 + s;
      const h01 = -2 * s3 + 3 * s2;
      const h11 = s3 - s2;
      const o0 = k * stride, o1 = (k + 1) * stride;
      const vt0 = o0 + components, ot0 = o0 + components * 2, it1 = o1, vt1 = o1 + components;
      for (let c = 0; c < components; c++) {
        out[c] = h00 * values[vt0 + c] + h10 * dt * values[ot0 + c] + h01 * values[vt1 + c] + h11 * dt * values[it1 + c];
      }
    }
  } else if (t <= times[0]) {
    for (let c = 0; c < components; c++) out[c] = values[c];
  } else if (t >= times[n - 1]) {
    const o = (n - 1) * components;
    for (let c = 0; c < components; c++) out[c] = values[o + c];
  } else {
    const k = _findSegment(times, t);
    const o0 = k * components;
    if (interpolation === 'STEP') {
      for (let c = 0; c < components; c++) out[c] = values[o0 + c];
    } else {
      const alpha = (t - times[k]) / (times[k + 1] - times[k]);
      if (type === 'rotation') {
        _slerpQuat(values[o0], values[o0 + 1], values[o0 + 2], values[o0 + 3], values[o0 + 4], values[o0 + 5], values[o0 + 6], values[o0 + 7], alpha, out);
      } else {
        const o1 = o0 + components;
        for (let c = 0; c < components; c++) {
          const a = values[o0 + c], b = values[o1 + c];
          out[c] = a + (b - a) * alpha;
        }
      }
    }
  }
  if (type === 'translation') {
    target.position.set(out[0], out[1], out[2]);
  } else if (type === 'scale') {
    target.scale.set(out[0], out[1], out[2]);
  } else {
    _normalizeQuat(out[0], out[1], out[2], out[3], out);
    target.quaternion.set(out[0], out[1], out[2], out[3]);
  }
}

function _sampleWeights(binding, t) {
  const track = binding.track;
  const target = binding.target;
  const interpolation = binding.interpolation;
  const times = track.times;
  const values = track.values;
  const n = times.length;
  const wc = track.weightCount;
  let mw = target.morphWeights;
  if (mw === undefined || mw === null) {
    mw = new Float32Array(wc);
    target.morphWeights = mw;
  }
  if (typeof mw.length !== 'number' || mw.length < wc) {
    const got = mw && typeof mw.length === 'number' ? mw.length : typeof mw;
    throw new Error(`Axima-RT: animation weights track requires target.morphWeights length >= ${wc} (got ${got})`);
  }
  if (interpolation === 'CUBICSPLINE') {
    const stride = wc * 3;
    if (t <= times[0]) {
      for (let c = 0; c < wc; c++) mw[c] = values[wc + c];
    } else if (t >= times[n - 1]) {
      const o = (n - 1) * stride + wc;
      for (let c = 0; c < wc; c++) mw[c] = values[o + c];
    } else {
      const k = _findSegment(times, t);
      const dt = times[k + 1] - times[k];
      const s = (t - times[k]) / dt;
      const s2 = s * s, s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1;
      const h10 = s3 - 2 * s2 + s;
      const h01 = -2 * s3 + 3 * s2;
      const h11 = s3 - s2;
      const o0 = k * stride, o1 = (k + 1) * stride;
      const vt0 = o0 + wc, ot0 = o0 + wc * 2, it1 = o1, vt1 = o1 + wc;
      for (let c = 0; c < wc; c++) {
        mw[c] = h00 * values[vt0 + c] + h10 * dt * values[ot0 + c] + h01 * values[vt1 + c] + h11 * dt * values[it1 + c];
      }
    }
    return;
  }
  if (t <= times[0]) {
    for (let c = 0; c < wc; c++) mw[c] = values[c];
  } else if (t >= times[n - 1]) {
    const o = (n - 1) * wc;
    for (let c = 0; c < wc; c++) mw[c] = values[o + c];
  } else {
    const k = _findSegment(times, t);
    const o0 = k * wc;
    if (interpolation === 'STEP') {
      for (let c = 0; c < wc; c++) mw[c] = values[o0 + c];
    } else {
      const alpha = (t - times[k]) / (times[k + 1] - times[k]);
      const o1 = o0 + wc;
      for (let c = 0; c < wc; c++) {
        const a = values[o0 + c], b = values[o1 + c];
        mw[c] = a + (b - a) * alpha;
      }
    }
  }
}

export class AnimationMixer {
  constructor(root) {
    if (root === null || root === undefined || (typeof root !== 'object' && typeof root !== 'function')) {
      throw new Error('Axima-RT: AnimationMixer requires a root object');
    }
    this.root = root;
    this._actions = new Map();
    this._bindings = new Map();
  }

  clipAction(clip) {
    if (!(clip instanceof AnimationClip)) {
      throw new Error('Axima-RT: AnimationMixer.clipAction() expects an AnimationClip');
    }
    const cached = this._actions.get(clip);
    if (cached) return cached;
    const bindings = [];
    for (let i = 0; i < clip.tracks.length; i++) {
      const track = clip.tracks[i];
      let target = track.target;
      if (typeof target === 'string') {
        const name = target;
        if (typeof this.root.getObjectByName !== 'function') {
          throw new Error(`Axima-RT: animation target not found "${name}" (root.getObjectByName is not a function)`);
        }
        target = this.root.getObjectByName(name);
        if (!target) throw new Error(`Axima-RT: animation target not found "${name}"`);
      }
      if (track.type === 'weights') {
        if (target === null || (typeof target !== 'object' && typeof target !== 'function')) {
          throw new Error(`Axima-RT: animation weights track ${i} target must be an object with morphWeights`);
        }
      } else {
        const prop = TRANSFORM_PROP[track.type];
        const holder = target[prop];
        if (!holder || typeof holder.set !== 'function') {
          throw new Error(`Axima-RT: animation ${track.type} track ${i} target is missing ${prop}.set()`);
        }
      }
      bindings.push({
        track,
        target,
        type: track.type,
        interpolation: track.interpolation,
        components: track.type === 'weights' ? track.weightCount : TRANSFORM_COMPONENTS[track.type],
      });
    }
    const action = {
      clip,
      time: 0,
      timeScale: 1,
      paused: false,
      loop: true,
      enabled: true,
      weight: 1,
      play() { action.enabled = true; action.time = 0; return action; },
      stop() { action.enabled = false; action.time = 0; return action; },
    };
    this._actions.set(clip, action);
    this._bindings.set(action, bindings);
    return action;
  }

  update(dt) {
    if (typeof dt !== 'number' || !Number.isFinite(dt)) {
      throw new Error('Axima-RT: AnimationMixer.update() requires a finite number dt');
    }
    let applied = false;
    for (const action of this._actions.values()) {
      if (!action.enabled || action.paused) continue;
      if (typeof action.time !== 'number' || !Number.isFinite(action.time) ||
        typeof action.timeScale !== 'number' || !Number.isFinite(action.timeScale)) {
        throw new Error('Axima-RT: animation action time and timeScale must be finite numbers');
      }
      const duration = action.clip.duration;
      action.time += dt * action.timeScale;
      if (!Number.isFinite(action.time)) {
        throw new Error('Axima-RT: animation action time must remain finite');
      }
      let t;
      if (duration > 0) {
        if (action.loop) action.time = ((action.time % duration) + duration) % duration;
        else action.time = action.time < 0 ? 0 : action.time > duration ? duration : action.time;
        t = action.time;
      } else {
        // duration <= 0：固定在 t = 0 取樣，避免對 0 取模
        action.time = 0;
        t = 0;
      }
      const bindings = this._bindings.get(action);
      for (let i = 0; i < bindings.length; i++) {
        const binding = bindings[i];
        if (binding.type === 'weights') _sampleWeights(binding, t);
        else _sampleTransform(binding, t);
        applied = true;
      }
    }
    return applied;
  }

  stopAllAction() {
    for (const action of this._actions.values()) action.stop();
    return this;
  }
}
