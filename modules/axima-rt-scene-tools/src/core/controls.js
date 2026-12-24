// Axima-RT 軌道控制：只監聽傳入的 canvas 與 keyTarget，不建立任何 DOM

import { Vec3, clamp, degToRad, PI, TWO_PI } from './math.js';

const PHI_MIN = 0.001;
const PHI_MAX = PI - 0.001;
const CHANGE_EPS = 1e-9;
const SNAP_EPS = 1e-10;
const TRACKED_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const WHEEL_LISTENER_OPTIONS = Object.freeze({ passive: false });
const ALLOWED_OPTIONS = new Set([
  'target', 'minDistance', 'maxDistance', 'enableDamping', 'dampingFactor',
  'rotateSpeed', 'panSpeed', 'zoomSpeed', 'keySpeed', 'autoNear', 'keyTarget', 'onMacroChange',
]);

const _vRight = new Vec3();
const _vUp = new Vec3();
const _vForward = new Vec3();

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function readOptionNumber(options, key, fallback, check, desc) {
  const v = options[key] === undefined ? fallback : options[key];
  if (!isFiniteNumber(v) || !check(v)) throw new Error(`Axima-RT: OrbitControls option "${key}" ${desc}`);
  return v;
}

function readOptionBoolean(options, key, fallback) {
  const v = options[key] === undefined ? fallback : options[key];
  if (typeof v !== 'boolean') throw new Error(`Axima-RT: OrbitControls option "${key}" must be a boolean`);
  return v;
}

function toTargetVec3(value) {
  if (value instanceof Vec3) {
    if (isFiniteNumber(value.x) && isFiniteNumber(value.y) && isFiniteNumber(value.z)) return value.clone();
    throw new Error('Axima-RT: OrbitControls option "target" must contain finite numbers');
  }
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    if (value.length >= 3 && isFiniteNumber(value[0]) && isFiniteNumber(value[1]) && isFiniteNumber(value[2])) {
      return new Vec3(value[0], value[1], value[2]);
    }
    throw new Error('Axima-RT: OrbitControls option "target" array must contain 3 finite numbers');
  }
  if (value && typeof value === 'object' && isFiniteNumber(value.x) && isFiniteNumber(value.y) && isFiniteNumber(value.z)) {
    return new Vec3(value.x, value.y, value.z);
  }
  throw new Error('Axima-RT: OrbitControls option "target" must be a Vec3, [x,y,z], or {x,y,z}');
}

export class OrbitControls {
  constructor(camera, canvas, options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error('Axima-RT: OrbitControls options must be an object');
    }
    for (const key of Object.keys(options)) {
      if (!ALLOWED_OPTIONS.has(key)) throw new Error(`Axima-RT: OrbitControls unknown option "${key}"`);
    }

    const minDistance = readOptionNumber(options, 'minDistance', 0.01, (v) => v > 0, 'must be > 0');
    const maxDistance = readOptionNumber(options, 'maxDistance', 500, (v) => v > 0, 'must be > 0');
    if (maxDistance < minDistance) throw new Error('Axima-RT: OrbitControls maxDistance must be >= minDistance');
    const enableDamping = readOptionBoolean(options, 'enableDamping', true);
    const dampingFactor = readOptionNumber(options, 'dampingFactor', 0.08, (v) => v >= 0.01 && v <= 1, 'must be in [0.01, 1]');
    const rotateSpeed = readOptionNumber(options, 'rotateSpeed', 1, (v) => v >= 0, 'must be >= 0');
    const panSpeed = readOptionNumber(options, 'panSpeed', 1, (v) => v >= 0, 'must be >= 0');
    const zoomSpeed = readOptionNumber(options, 'zoomSpeed', 1, (v) => v >= 0, 'must be >= 0');
    const keySpeed = readOptionNumber(options, 'keySpeed', 1, (v) => v >= 0, 'must be >= 0');
    const autoNear = readOptionBoolean(options, 'autoNear', true);
    const target = options.target === undefined ? new Vec3() : toTargetVec3(options.target);

    const onMacroChange = options.onMacroChange ?? null;
    if (onMacroChange !== null && typeof onMacroChange !== 'function') {
      throw new Error('Axima-RT: OrbitControls option "onMacroChange" must be a function');
    }

    let keyTarget;
    if (options.keyTarget === undefined) keyTarget = typeof window !== 'undefined' ? window : null;
    else keyTarget = options.keyTarget;
    if (keyTarget !== null) {
      const isObjectLike = (typeof keyTarget === 'object' && keyTarget !== null) || typeof keyTarget === 'function';
      if (!isObjectLike || typeof keyTarget.addEventListener !== 'function' || typeof keyTarget.removeEventListener !== 'function') {
        throw new Error('Axima-RT: OrbitControls keyTarget must be null or provide addEventListener/removeEventListener');
      }
    }

    if (!camera || typeof camera !== 'object') throw new Error('Axima-RT: OrbitControls requires a camera object');
    const cp = camera.position;
    if (!cp || !isFiniteNumber(cp.x) || !isFiniteNumber(cp.y) || !isFiniteNumber(cp.z)) {
      throw new Error('Axima-RT: OrbitControls camera.position must have finite x/y/z');
    }
    const cq = camera.quaternion;
    if (!cq || !isFiniteNumber(cq.x) || !isFiniteNumber(cq.y) || !isFiniteNumber(cq.z) || !isFiniteNumber(cq.w)) {
      throw new Error('Axima-RT: OrbitControls camera.quaternion must have finite x/y/z/w');
    }
    if (typeof camera.lookAt !== 'function') throw new Error('Axima-RT: OrbitControls camera.lookAt must be a function');
    if (!isFiniteNumber(camera.fov) || camera.fov <= 0 || camera.fov >= 180) {
      throw new Error('Axima-RT: OrbitControls camera.fov must be in (0, 180) degrees');
    }
    if (!canvas || typeof canvas !== 'object') throw new Error('Axima-RT: OrbitControls requires a canvas object');
    if (typeof canvas.addEventListener !== 'function' || typeof canvas.removeEventListener !== 'function') {
      throw new Error('Axima-RT: OrbitControls canvas must provide addEventListener/removeEventListener');
    }

    // 初始球面座標：position = target + r*(sinφ sinθ, cosφ, sinφ cosθ)
    const dx = cp.x - target.x, dy = cp.y - target.y, dz = cp.z - target.z;
    const rawRadius = Math.hypot(dx, dy, dz);
    if (!(rawRadius > 0)) throw new Error('Axima-RT: OrbitControls camera.position must differ from target');
    const initialRadius = clamp(rawRadius, minDistance, maxDistance);
    const initialPhi = clamp(Math.acos(clamp(dy / rawRadius, -1, 1)), PHI_MIN, PHI_MAX);
    const initialTheta = Math.atan2(dx, dz);

    this.camera = camera;
    this.canvas = canvas;
    this.keyTarget = keyTarget;
    this.enabled = true;

    this.minDistance = minDistance;
    this.maxDistance = maxDistance;
    this.enableDamping = enableDamping;
    this.dampingFactor = dampingFactor;
    this.rotateSpeed = rotateSpeed;
    this.panSpeed = panSpeed;
    this.zoomSpeed = zoomSpeed;
    this.keySpeed = keySpeed;
    this.autoNear = autoNear;
    this.onMacroChange = onMacroChange;

    this.target = target.clone();
    this._desiredTarget = target.clone();
    this._initialTarget = target.clone();
    this._theta = initialTheta;
    this._phi = initialPhi;
    this._radius = initialRadius;
    this._desiredTheta = initialTheta;
    this._desiredPhi = initialPhi;
    this._desiredRadius = initialRadius;
    this._initialTheta = initialTheta;
    this._initialPhi = initialPhi;
    this._initialRadius = initialRadius;

    this._baseNear = isFiniteNumber(camera.near) && camera.near > 0 ? camera.near : 0.05;
    this._lastNear = NaN;
    this._lastMacro = null;

    this._keys = new Set();
    this._pointers = new Map();
    this._pinch = null;
    this._disposed = false;
    this._touchActionSaved = false;
    this._hadTouchAction = false;
    this._prevTouchAction = undefined;

    for (const name of ['_onPointerDown', '_onPointerMove', '_onPointerUp', '_onWheel', '_onContextMenu', '_onKeyDown', '_onKeyUp', '_onBlur']) {
      this[name] = this[name].bind(this);
    }

    if (canvas.style && typeof canvas.style === 'object') {
      this._hadTouchAction = 'touchAction' in canvas.style;
      this._prevTouchAction = canvas.style.touchAction;
      canvas.style.touchAction = 'none';
      this._touchActionSaved = true;
    }

    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointermove', this._onPointerMove);
    canvas.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('pointercancel', this._onPointerUp);
    canvas.addEventListener('wheel', this._onWheel, WHEEL_LISTENER_OPTIONS);
    canvas.addEventListener('contextmenu', this._onContextMenu);
    if (keyTarget) {
      keyTarget.addEventListener('keydown', this._onKeyDown);
      keyTarget.addEventListener('keyup', this._onKeyUp);
      keyTarget.addEventListener('blur', this._onBlur);
    }
  }

  _rotateBy(dx, dy) {
    const height = Math.max(this.canvas.clientHeight || 1, 1);
    const step = (TWO_PI * this.rotateSpeed) / height;
    this._desiredTheta -= dx * step;
    this._desiredPhi = clamp(this._desiredPhi - dy * step, PHI_MIN, PHI_MAX);
  }

  _panBy(dx, dy) {
    if (dx === 0 && dy === 0) return;
    const cam = this.camera;
    const height = Math.max(this.canvas.clientHeight || 1, 1);
    const scale = (2 * this._radius * Math.tan(degToRad(cam.fov) / 2)) / height;
    const panX = -dx * this.panSpeed * scale;
    const panY = dy * this.panSpeed * scale;
    _vRight.set(1, 0, 0).transformQuat(cam.quaternion);
    _vUp.set(0, 1, 0).transformQuat(cam.quaternion);
    this._desiredTarget.x += _vRight.x * panX + _vUp.x * panY;
    this._desiredTarget.y += _vRight.y * panX + _vUp.y * panY;
    this._desiredTarget.z += _vRight.z * panX + _vUp.z * panY;
  }

  _getPinchState() {
    const it = this._pointers.values();
    const a = it.next().value;
    const b = it.next().value;
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), midX: (a.x + b.x) * 0.5, midY: (a.y + b.y) * 0.5 };
  }

  _onPointerDown(event) {
    if (!this.enabled) return;
    const button = event.button ?? 0;
    if (button !== 0 && button !== 1 && button !== 2) return;
    const id = event.pointerId ?? 0;
    const mode = button === 0 && !event.shiftKey ? 'rotate' : 'pan';
    try {
      if (typeof this.canvas.setPointerCapture === 'function') this.canvas.setPointerCapture(id);
    } catch (_err) {
      // 合成事件或已釋放的指標無法捕獲，忽略即可
    }
    this._pointers.set(id, { x: event.clientX ?? 0, y: event.clientY ?? 0, mode });
    this._pinch = this._pointers.size >= 2 ? this._getPinchState() : null;
  }

  _onPointerMove(event) {
    if (!this.enabled) return;
    const id = event.pointerId ?? 0;
    const p = this._pointers.get(id);
    if (!p) return;
    const x = event.clientX ?? p.x;
    const y = event.clientY ?? p.y;
    const dx = x - p.x, dy = y - p.y;
    p.x = x;
    p.y = y;
    if (this._pointers.size >= 2) {
      const cur = this._getPinchState();
      const prev = this._pinch;
      this._pinch = cur;
      if (!prev) return;
      if (prev.dist > 1e-6 && cur.dist > 1e-6) {
        this._desiredRadius = clamp(this._desiredRadius * (prev.dist / cur.dist), this.minDistance, this.maxDistance);
      }
      this._panBy(cur.midX - prev.midX, cur.midY - prev.midY);
      return;
    }
    if (p.mode === 'rotate') this._rotateBy(dx, dy);
    else this._panBy(dx, dy);
  }

  _onPointerUp(event) {
    const id = event.pointerId ?? 0;
    if (!this._pointers.delete(id)) return;
    try {
      if (typeof this.canvas.releasePointerCapture === 'function') this.canvas.releasePointerCapture(id);
    } catch (_err) {
      // 指標可能已由瀏覽器自動釋放
    }
    this._pinch = this._pointers.size >= 2 ? this._getPinchState() : null;
  }

  _onWheel(event) {
    if (!this.enabled) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    const rawDelta = isFiniteNumber(event.deltaY) ? event.deltaY : 0;
    const delta = rawDelta * (event.deltaMode === 1 ? 16 : 1);
    const factor = Math.pow(0.95, -(delta / 100) * this.zoomSpeed);
    this._desiredRadius = clamp(this._desiredRadius * factor, this.minDistance, this.maxDistance);
  }

  _onContextMenu(event) {
    if (!this.enabled) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
  }

  _isEditableTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  _onKeyDown(event) {
    if (!this.enabled) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (this._isEditableTarget(event.target)) return;
    const code = event.code;
    if (code === 'KeyR') {
      if (!event.repeat) this.reset();
      return;
    }
    if (TRACKED_KEYS.has(code)) this._keys.add(code);
  }

  _onKeyUp(event) {
    this._keys.delete(event.code);
  }

  _onBlur() {
    this._keys.clear();
  }

  /** 程式化按鍵輸入；keyTarget 為 null 時仍可使用 */
  handleKey(code, pressed) {
    if (typeof code !== 'string') throw new Error('Axima-RT: OrbitControls.handleKey requires a string key code');
    if (!pressed) {
      this._keys.delete(code);
      return;
    }
    if (!this.enabled) return;
    if (code === 'KeyR') {
      this.reset();
      return;
    }
    if (TRACKED_KEYS.has(code)) this._keys.add(code);
  }

  _applyCamera() {
    const cam = this.camera;
    const r = this._radius;
    const sinPhi = Math.sin(this._phi);
    cam.position.x = this.target.x + r * sinPhi * Math.sin(this._theta);
    cam.position.y = this.target.y + r * Math.cos(this._phi);
    cam.position.z = this.target.z + r * sinPhi * Math.cos(this._theta);
    cam.lookAt(this.target);

    if (this.autoNear) {
      const newNear = clamp(r * 0.05, 0.0005, this._baseNear);
      const macro = r < 0.05;
      if (newNear !== this._lastNear || macro !== this._lastMacro) {
        this._lastNear = newNear;
        this._lastMacro = macro;
        cam.near = newNear;
        if (this.onMacroChange) this.onMacroChange({ radius: r, near: newNear, macro });
      }
    }
    if (cam.autoFocus && cam.focusDistance !== undefined) cam.focusDistance = r;
  }

  update(dt = 1 / 60) {
    if (!isFiniteNumber(dt)) throw new Error('Axima-RT: OrbitControls.update dt must be a finite number');
    if (!this.enabled) return false;
    dt = clamp(dt, 0, 0.1);

    this._desiredPhi = clamp(this._desiredPhi, PHI_MIN, PHI_MAX);
    this._desiredRadius = clamp(this._desiredRadius, this.minDistance, this.maxDistance);

    if (this._keys.size > 0 && dt > 0) {
      let forward = 0, strafe = 0;
      if (this._keys.has('KeyW') || this._keys.has('ArrowUp')) forward += 1;
      if (this._keys.has('KeyS') || this._keys.has('ArrowDown')) forward -= 1;
      if (this._keys.has('KeyD') || this._keys.has('ArrowRight')) strafe += 1;
      if (this._keys.has('KeyA') || this._keys.has('ArrowLeft')) strafe -= 1;
      if (forward !== 0 || strafe !== 0) {
        const q = this.camera.quaternion;
        _vForward.set(0, 0, -1).transformQuat(q);
        _vForward.y = 0;
        if (_vForward.lengthSq() < 1e-10) {
          // 視線接近垂直時改用 up 的 XZ 投影決定水平前方
          _vForward.set(0, 1, 0).transformQuat(q);
          _vForward.y = 0;
        }
        if (_vForward.lengthSq() > 1e-12) _vForward.normalize();
        else _vForward.set(0, 0, -1);
        _vRight.set(-_vForward.z, 0, _vForward.x);
        const mx = _vForward.x * forward + _vRight.x * strafe;
        const mz = _vForward.z * forward + _vRight.z * strafe;
        const len = Math.hypot(mx, mz);
        if (len > 1e-12) {
          const step = (this.keySpeed * 2.5 * this._radius * dt) / Math.max(1, len);
          this._desiredTarget.x += mx * step;
          this._desiredTarget.z += mz * step;
        }
      }
    }

    const k = this.enableDamping ? 1 - Math.pow(1 - this.dampingFactor, dt * 60) : 1;

    let dTheta = this._desiredTheta - this._theta;
    dTheta -= TWO_PI * Math.floor((dTheta + PI) / TWO_PI);
    const dPhi = this._desiredPhi - this._phi;
    const dRadius = this._desiredRadius - this._radius;
    const dtx = this._desiredTarget.x - this.target.x;
    const dty = this._desiredTarget.y - this.target.y;
    const dtz = this._desiredTarget.z - this.target.z;

    const gapPos = Math.abs(dTheta) * this._radius + Math.abs(dPhi) * this._radius + Math.abs(dRadius) + Math.hypot(dtx, dty, dtz);
    const gapRot = Math.abs(dTheta) + Math.abs(dPhi);

    const converged = gapPos <= SNAP_EPS && gapRot <= SNAP_EPS;
    // 無阻尼或下一步變化將低於回報門檻時直接完成收斂，避免無窮微動與重複 callback
    const finish = k >= 1 || (k > 0 && gapPos * k <= CHANGE_EPS && gapRot * k <= CHANGE_EPS);
    if (converged || finish) {
      this._theta = this._desiredTheta;
      this._phi = this._desiredPhi;
      this._radius = this._desiredRadius;
      this.target.copy(this._desiredTarget);
    } else {
      this._theta += dTheta * k;
      this._phi = clamp(this._phi + dPhi * k, PHI_MIN, PHI_MAX);
      this._radius = clamp(this._radius + dRadius * k, this.minDistance, this.maxDistance);
      this.target.x += dtx * k;
      this.target.y += dty * k;
      this.target.z += dtz * k;
    }

    const cam = this.camera;
    const prevX = cam.position.x, prevY = cam.position.y, prevZ = cam.position.z;
    const prevQx = cam.quaternion.x, prevQy = cam.quaternion.y, prevQz = cam.quaternion.z, prevQw = cam.quaternion.w;

    this._applyCamera();

    const posDelta = Math.hypot(cam.position.x - prevX, cam.position.y - prevY, cam.position.z - prevZ);
    const quatDelta = Math.max(
      Math.abs(cam.quaternion.x - prevQx), Math.abs(cam.quaternion.y - prevQy),
      Math.abs(cam.quaternion.z - prevQz), Math.abs(cam.quaternion.w - prevQw),
    );
    return posDelta > CHANGE_EPS || quatDelta > CHANGE_EPS;
  }

  reset(immediate = false) {
    this._desiredTheta = this._initialTheta;
    this._desiredPhi = clamp(this._initialPhi, PHI_MIN, PHI_MAX);
    this._desiredRadius = clamp(this._initialRadius, this.minDistance, this.maxDistance);
    this._desiredTarget.copy(this._initialTarget);
    if (immediate) {
      this._theta = this._desiredTheta;
      this._phi = this._desiredPhi;
      this._radius = this._desiredRadius;
      this.target.copy(this._desiredTarget);
      this._applyCamera();
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    const canvas = this.canvas;
    canvas.removeEventListener('pointerdown', this._onPointerDown);
    canvas.removeEventListener('pointermove', this._onPointerMove);
    canvas.removeEventListener('pointerup', this._onPointerUp);
    canvas.removeEventListener('pointercancel', this._onPointerUp);
    canvas.removeEventListener('wheel', this._onWheel, WHEEL_LISTENER_OPTIONS);
    canvas.removeEventListener('contextmenu', this._onContextMenu);
    if (this.keyTarget) {
      this.keyTarget.removeEventListener('keydown', this._onKeyDown);
      this.keyTarget.removeEventListener('keyup', this._onKeyUp);
      this.keyTarget.removeEventListener('blur', this._onBlur);
    }
    this._pointers.clear();
    this._pinch = null;
    this._keys.clear();
    if (this._touchActionSaved) {
      const style = canvas.style;
      if (style) {
        if (this._hadTouchAction) style.touchAction = this._prevTouchAction;
        else delete style.touchAction;
      }
      this._touchActionSaved = false;
    }
  }
}
