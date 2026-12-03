// Virtual try-on: on-device face tracking (MediaPipe Face Mesh, bundled locally as
// WebAssembly + model files) drives the pose of the scanned 3D sunglasses.
//
// Realism features:
//  * true-to-life scale: the iris (~11.7 mm across for nearly all adults) calibrates mm on the face
//  * the tracked 3D face surface + a head volume hide every part of the glasses that is behind the face
//  * a soft contact shadow of the frame is cast onto the skin (stencil-limited to the face)
//  * lighting (exposure, direction, colour) is estimated from the camera image
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { makeHeadMesh } from './viewer.js';

const LM = { eyeOuterR: 33, eyeOuterL: 263, bridgeTop: 168, bridge: 6, forehead: 10, chin: 152 };
const IRIS_MM = 11.7;
const PANTO = THREE.MathUtils.degToRad(5); // real frames lean ~5-10° so the lower rim sits closer to the cheeks

// FACEMESH_TESSELATION lists each triangle as three consecutive edges.
function faceTriangles() {
  const e = window.FACEMESH_TESSELATION; const idx = [];
  if (e) for (let i = 0; i + 2 < e.length; i += 3) idx.push(e[i][0], e[i + 1][0], e[i + 2][0]);
  return idx;
}

export function modelInfo(group) {
  let info = null;
  group?.traverse(o => { if (!info && o.userData && o.userData.kind === 'sunglasses-scan') info = o.userData; });
  return info;
}

export class TryOn {
  constructor({ stage, video, image, onStatus, onFit }) {
    this.stage = stage; this.video = video; this.image = image;
    this.onStatus = onStatus || (() => {});
    this.onFit = onFit || (() => {});
    this.settings = { size: 1, offsetY: 0, offsetZ: 1, tiltDeg: 0, smoothing: 0.55, mirror: true, showOccluder: false, shadow: 0.45, matchLight: true };
    this.source = null; // 'camera' | 'photo'
    this.srcW = 640; this.srcH = 480;
    this.faceMesh = null; this.busy = false; this.hasFace = false;
    this.eyeSpanMm = null; // calibrated per person from the iris
    this.frame = 0;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.setClearColor(0x000000, 0);
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'overlay';
    stage.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.key = new THREE.DirectionalLight(0xffffff, 1.0); this.key.position.set(0.3, 1, 1);
    this.ambient = new THREE.AmbientLight(0xffffff, 0.3);
    this.scene.add(this.key, this.ambient);
    this.camera = new THREE.OrthographicCamera(-320, 320, 240, -240, 1, 20000);
    this.camera.position.set(0, 0, 8000);
    this.light = { exposure: 1, targetExposure: 1, dir: new THREE.Vector3(0.3, 1, 1), tint: new THREE.Color(1, 1, 1) };

    // --- face surface occluder (pixel space), also marks the face in the stencil buffer ---
    this.faceGeo = new THREE.BufferGeometry();
    this.faceGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(478 * 3), 3));
    this.faceGeo.setIndex(faceTriangles());
    this.faceMatHidden = new THREE.MeshBasicMaterial({
      colorWrite: false, side: THREE.DoubleSide,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
    });
    this.faceMatDebug = new THREE.MeshBasicMaterial({ color: 0xff3d7f, wireframe: true, transparent: true, opacity: 0.35 });
    this.faceOcc = new THREE.Mesh(this.faceGeo, this.faceMatHidden);
    this.faceOcc.frustumCulled = false; this.faceOcc.renderOrder = -2; this.faceOcc.visible = false;
    this.scene.add(this.faceOcc);

    // --- glasses pose (units = mm inside, scaled to pixels) ---
    this.pose = new THREE.Group(); this.pose.visible = false;
    this.scene.add(this.pose);
    this.holder = new THREE.Group(); this.pose.add(this.holder);
    this.occMatHidden = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.occMatDebug = new THREE.MeshBasicMaterial({ color: 0x00ff88, wireframe: true, transparent: true, opacity: 0.3 });
    // back-of-head volume, slightly wider than the arms so they vanish behind the head like real ones
    this.occluder = makeHeadMesh(this.occMatHidden, 4);
    this.occluder.position.z -= 6;
    this.occluder.renderOrder = -2;
    this.pose.add(this.occluder);
    this.shadow = null;

    this.target = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), scale: 1, pitch: -0.15 };
    this.pitch = -0.15;
    this.firstPose = true;
    this.lightCanvas = document.createElement('canvas'); this.lightCanvas.width = 80; this.lightCanvas.height = 60;
    this.lightCtx = this.lightCanvas.getContext('2d', { willReadFrequently: true });

    new ResizeObserver(() => this.fitStage()).observe(stage.parentElement);
    const loop = () => { this.tick(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  async init() {
    if (this.faceMesh) return;
    if (!window.FaceMesh) throw new Error('Face tracking library failed to load.');
    this.onStatus('Loading face-tracking model (runs offline on your computer)…');
    this.faceMesh = new window.FaceMesh({ locateFile: f => `vendor/mediapipe/face_mesh/${f}` });
    this.faceMesh.setOptions({ maxNumFaces: 1, refineLandmarks: true, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5, selfieMode: false });
    this.faceMesh.onResults(r => this.onResults(r));
    await this.faceMesh.initialize();
    this.onStatus('Face tracking ready.');
  }

  // Rotate the temple arms about their hinges (the front stays put), like real hinged arms.
  setArmPitch(theta) {
    if (!this.temples || !this.temples.length) return;
    const h = this.info?.hinge || [68, 2, -2];
    const c = Math.cos(theta), s = Math.sin(theta);
    // position = h - Rx(theta)·h  (only y and z change, so it is the same for the mirrored left arm)
    const py = h[1] - (h[1] * c - h[2] * s), pz = h[2] - (h[1] * s + h[2] * c);
    for (const t of this.temples) { t.rotation.x = theta; t.position.set(t.userData.baseX ?? t.position.x, py, pz); }
  }

  setModel(group) {
    this.holder.clear();
    this.shadow = null;
    this.info = modelInfo(group);
    this.temples = [];
    if (!group) return;
    const clone = group.clone(true);
    clone.traverse(o => { if (/^Temple(Left|Right)$/.test(o.name)) { o.userData = { baseX: o.position.x }; this.temples.push(o); } });
    this.holder.add(clone);
    try { this.shadow = this.makeContactShadow(clone); if (this.shadow) this.holder.add(this.shadow); } catch (e) { console.warn('shadow', e); }
    if (this.meas) this.onFit({ ...this.meas }, this.info);
  }

  // Render the frame's front silhouette, blur it, and use it as a shadow cast on the skin.
  makeContactShadow(model) {
    model.updateMatrixWorld(true);
    const isTemple = o => { for (let p = o; p; p = p.parent) if (/temple/i.test(p.name)) return true; return false; };
    const isLens = o => { for (let p = o; p; p = p.parent) if (/lens/i.test(p.name)) return true; return false; };
    const box = new THREE.Box3();
    const tmp = new THREE.Scene();
    const black = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide });
    const grey = new THREE.MeshBasicMaterial({ color: 0x9a9a9a, side: THREE.DoubleSide });
    model.traverse(o => {
      if (!o.isMesh || isTemple(o)) return;
      box.expandByObject(o);
      const m = new THREE.Mesh(o.geometry, isLens(o) ? grey : black);
      m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); m.renderOrder = isLens(o) ? 0 : 1;
      tmp.add(m);
    });
    if (box.isEmpty()) return null;
    const size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
    const margin = 12; // mm of blur room around the frame
    const ww = size.x + margin * 2, hh = size.y + margin * 2;
    const res = 4; // texture px per mm
    const W = Math.round(ww * res), H = Math.round(hh * res);
    const cam = new THREE.OrthographicCamera(-ww / 2, ww / 2, hh / 2, -hh / 2, -1000, 1000);
    cam.position.set(ctr.x, ctr.y, 500); cam.lookAt(ctr.x, ctr.y, 0);
    const rt = new THREE.WebGLRenderTarget(W, H);
    const prevTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(rt);
    this.renderer.setClearColor(0xffffff, 1); this.renderer.clear();
    this.renderer.render(tmp, cam);
    const buf = new Uint8Array(W * H * 4);
    this.renderer.readRenderTargetPixels(rt, 0, 0, W, H, buf);
    this.renderer.setRenderTarget(prevTarget); this.renderer.setClearColor(0x000000, 0);
    rt.dispose(); black.dispose(); grey.dispose();
    const c1 = document.createElement('canvas'); c1.width = W; c1.height = H;
    const ctx1 = c1.getContext('2d'); const img = ctx1.createImageData(W, H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const s = ((H - 1 - y) * W + x) * 4, t = (y * W + x) * 4; const v = 255 - buf[s];
      img.data[t] = img.data[t + 1] = img.data[t + 2] = v; img.data[t + 3] = 255;
    }
    ctx1.putImageData(img, 0, 0);
    const c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
    const ctx2 = c2.getContext('2d'); ctx2.fillStyle = '#000'; ctx2.fillRect(0, 0, W, H);
    ctx2.filter = `blur(${2.2 * res}px)`; ctx2.drawImage(c1, 0, 0);
    const tex = new THREE.CanvasTexture(c2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x000000, alphaMap: tex, transparent: true, opacity: this.settings.shadow, depthTest: false, depthWrite: false,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc,
      stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(ww, hh), mat);
    plane.name = 'ContactShadow';
    plane.position.set(ctr.x, ctr.y - 3.5, -7); // light comes from above: the shadow falls slightly lower, onto the skin
    plane.scale.set(1.03, 1.05, 1);
    plane.renderOrder = -1;
    return plane;
  }

  resize() {
    const w = this.stage.clientWidth || 1, h = this.stage.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.left = -this.srcW / 2; this.camera.right = this.srcW / 2;
    this.camera.top = this.srcH / 2; this.camera.bottom = -this.srcH / 2;
    this.camera.updateProjectionMatrix();
    // soften the render a touch so it matches the camera's natural blur
    const blur = Math.max(0.25, Math.min(0.9, (w / this.srcW) * 0.45));
    this.canvas.style.filter = `blur(${blur.toFixed(2)}px)`;
  }

  // Fit the stage into its container while keeping the source's aspect ratio.
  fitStage() {
    const outer = this.stage.parentElement;
    const cs = getComputedStyle(outer);
    const aw = outer.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const ah = outer.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (aw <= 0 || ah <= 0) return;
    const s = Math.min(aw / this.srcW, ah / this.srcH);
    this.stage.style.width = `${Math.floor(this.srcW * s)}px`;
    this.stage.style.height = `${Math.floor(this.srcH * s)}px`;
    this.resize();
  }

  setSourceSize(w, h) {
    this.srcW = w; this.srcH = h;
    this.fitStage();
  }

  async startCamera() {
    await this.init();
    this.stopCamera();
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false });
    this.video.srcObject = stream;
    await this.video.play();
    this.video.style.display = 'block'; this.image.style.display = 'none';
    this.setSourceSize(this.video.videoWidth, this.video.videoHeight);
    this.source = 'camera'; this.firstPose = true; this.eyeSpanMm = null; this.meas = null;
    this.faceMesh.reset();
    this.stage.classList.toggle('mirror', this.settings.mirror);
    this.onStatus('Camera running. Look straight at the screen for a moment so your face can be measured.');
  }

  stopCamera() {
    const s = this.video.srcObject;
    if (s) { s.getTracks().forEach(t => t.stop()); this.video.srcObject = null; }
    if (this.source === 'camera') { this.source = null; this.pose.visible = false; this.faceOcc.visible = false; }
  }

  async usePhoto(img) {
    await this.init();
    this.stopCamera();
    this.image.src = img.src;
    await this.image.decode().catch(() => {});
    this.video.style.display = 'none'; this.image.style.display = 'block';
    this.setSourceSize(this.image.naturalWidth, this.image.naturalHeight);
    this.source = 'photo'; this.firstPose = true; this.eyeSpanMm = null; this.meas = null;
    this.stage.classList.remove('mirror');
    this.faceMesh.reset();
    await this.faceMesh.send({ image: this.image });
    if (!this.hasFace) { this.faceMesh.reset(); await this.faceMesh.send({ image: this.image }); }
    this.onStatus(this.hasFace ? 'Face found. Use the sliders to fine-tune the fit.' : 'No face found in this photo. Try a clear, front-facing photo.');
  }

  onResults(res) {
    const lm = res.multiFaceLandmarks && res.multiFaceLandmarks[0];
    this.hasFace = !!lm;
    if (!lm) { this.pose.visible = false; this.faceOcc.visible = false; return; }
    const W = this.srcW, H = this.srcH;
    const P = i => new THREE.Vector3((lm[i].x - 0.5) * W, -(lm[i].y - 0.5) * H, -lm[i].z * W);
    const eR = P(LM.eyeOuterR), eL = P(LM.eyeOuterL);
    const top = P(LM.forehead), chin = P(LM.chin);
    const xAxis = eL.clone().sub(eR); const span = xAxis.length(); xAxis.normalize();
    const up = top.clone().sub(chin);
    const yAxis = up.sub(xAxis.clone().multiplyScalar(up.dot(xAxis))).normalize();
    const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
    const quat = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));

    // --- real-world scale from the iris ---
    if (lm.length >= 478) {
      const d2 = (a, b) => Math.hypot((lm[a].x - lm[b].x) * W, (lm[a].y - lm[b].y) * H);
      const irisR = Math.max(d2(469, 471), d2(470, 472)), irisL = Math.max(d2(474, 476), d2(475, 477));
      const irisPxPerMm = ((irisR + irisL) / 2) / IRIS_MM;
      const measured = THREE.MathUtils.clamp(span / irisPxPerMm, 78, 112);
      const a = this.source === 'photo' ? 1 : 0.04;
      this.eyeSpanMm = this.eyeSpanMm === null ? measured : this.eyeSpanMm + (measured - this.eyeSpanMm) * a;
    }
    const eyeSpanMm = this.eyeSpanMm || 92;
    const pxPerMm = span / eyeSpanMm;

    // --- position: between the eyes, resting on the nose bridge ---
    const mid = eR.clone().add(eL).multiplyScalar(0.5);
    const depth = Math.max(P(LM.bridgeTop).sub(mid).dot(zAxis), P(LM.bridge).sub(mid).dot(zAxis));
    const anchor = mid.clone().add(zAxis.clone().multiplyScalar(depth));
    this.target.pos.copy(anchor);
    this.target.quat.copy(quat);
    this.target.scale = pxPerMm;
    this.pose.visible = this.holder.children.length > 0;

    // --- face surface occluder, pushed 2 mm into the face so skin-contact parts are not clipped ---
    const arr = this.faceGeo.attributes.position.array;
    const push = zAxis.clone().multiplyScalar(-2 * pxPerMm);
    const n = Math.min(478, lm.length);
    for (let i = 0; i < n; i++) {
      arr[i * 3] = (lm[i].x - 0.5) * W + push.x; arr[i * 3 + 1] = -(lm[i].y - 0.5) * H + push.y; arr[i * 3 + 2] = -lm[i].z * W + push.z;
    }
    this.faceGeo.attributes.position.needsUpdate = true;
    this.faceOcc.visible = true;

    // --- arm angle: the temples should run from the hinges back to the ears ---
    // Express the ear-side face points (234 / 454) in the glasses' own frame (mm) and aim the arms at them.
    const hinge = this.info?.hinge || [68, 2, -2];
    const inv = quat.clone().invert();
    const local = i => P(i).sub(anchor).applyQuaternion(inv).divideScalar(pxPerMm);
    // the arms rest on top of the ear: about level with the face contour between points 127/356 and 234/454
    const pts = [local(234), local(454), local(127), local(356)];
    const ey = pts.reduce((a, v) => a + v.y, 0) / 4;
    const ez = Math.min(pts.reduce((a, v) => a + v.z, 0) / 4 - 25, -60);
    this.target.pitch = THREE.MathUtils.clamp(Math.atan2(ey - hinge[1], hinge[2] - ez) - PANTO, -0.35, 0.15);

    this.measure(P, pxPerMm, lm);
    if (this.source === 'photo' || this.frame % 8 === 0) this.estimateLighting(lm);
  }

  // Face measurements for the fit check (all in mm).
  measure(P, pxPerMm, lm) {
    const dist = (a, b) => P(a).distanceTo(P(b)) / pxPerMm;
    const m = {
      templeWidth: dist(127, 356), cheekWidth: dist(234, 454), jawWidth: dist(172, 397), foreheadWidth: dist(54, 284),
      faceLength: dist(10, 152), pd: lm.length >= 478 ? dist(468, 473) : null, eyeSpan: this.eyeSpanMm,
      calibrated: lm.length >= 478,
    };
    const a = this.source === 'photo' || !this.meas ? 1 : 0.08;
    if (!this.meas) this.meas = m;
    else for (const k of Object.keys(m)) {
      if (typeof m[k] === 'number' && typeof this.meas[k] === 'number') this.meas[k] += (m[k] - this.meas[k]) * a;
      else this.meas[k] = m[k];
    }
    const now = performance.now();
    if (this.source === 'photo' || !this.lastFit || now - this.lastFit > 500) { this.lastFit = now; this.onFit({ ...this.meas }, this.info); }
  }

  // Estimate brightness, light direction and colour cast from the face in the camera image.
  estimateLighting(lm) {
    const src = this.source === 'camera' ? this.video : this.image;
    if (!src || !this.settings.matchLight) return;
    const c = this.lightCanvas, ctx = this.lightCtx, W = c.width, H = c.height;
    try { ctx.drawImage(src, 0, 0, W, H); } catch { return; }
    const d = ctx.getImageData(0, 0, W, H).data;
    const xs = [234, 454, 10, 152].map(i => lm[i].x), ys = [234, 454, 10, 152].map(i => lm[i].y);
    const x0 = Math.max(0, Math.floor(Math.min(...xs) * W)), x1 = Math.min(W - 1, Math.ceil(Math.max(...xs) * W));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) * H)), y1 = Math.min(H - 1, Math.ceil(Math.max(...ys) * H));
    const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
    let lL = 0, nL = 0, lR = 0, nR = 0, lT = 0, nT = 0, lB = 0, nB = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const p = (y * W + x) * 4; const l = 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];
      if (x < xm) { lL += l; nL++; } else { lR += l; nR++; }
      if (y < ym) { lT += l; nT++; } else { lB += l; nB++; }
    }
    let ar = 0, ag = 0, ab = 0;
    for (let p = 0; p < d.length; p += 4) { ar += d[p]; ag += d[p + 1]; ab += d[p + 2]; }
    const faceLum = (lL + lR) / Math.max(1, nL + nR);
    lL /= Math.max(1, nL); lR /= Math.max(1, nR); lT /= Math.max(1, nT); lB /= Math.max(1, nB);
    this.light.targetExposure = THREE.MathUtils.clamp(0.4 + faceLum / 255 * 1.05, 0.5, 1.35);
    this.light.dir.set(
      THREE.MathUtils.clamp((lR - lL) / Math.max(1, lR + lL) * 6, -2, 2),
      0.6 + THREE.MathUtils.clamp((lT - lB) / Math.max(1, lT + lB) * 6, -0.5, 1.5), 1);
    const mean = (ar + ag + ab) / 3 || 1;
    this.light.tint.setRGB(0.5 + 0.5 * ar / mean, 0.5 + 0.5 * ag / mean, 0.5 + 0.5 * ab / mean);
    if (this.source === 'photo') { this.light.exposure = this.light.targetExposure; this.key.position.copy(this.light.dir); this.key.color.copy(this.light.tint); this.ambient.color.copy(this.light.tint); }
  }

  tick() {
    this.frame++;
    if (this.source === 'camera' && this.faceMesh && !this.busy && this.video.readyState >= 2) {
      this.busy = true;
      this.faceMesh.send({ image: this.video }).catch(e => console.error(e)).finally(() => { this.busy = false; });
    }
    const a = (this.source === 'photo' || this.firstPose) ? 1 : 1 - this.settings.smoothing * 0.9;
    if (this.hasFace) {
      this.pose.position.lerp(this.target.pos, a);
      this.pose.quaternion.slerp(this.target.quat, a);
      const s = THREE.MathUtils.lerp(this.pose.scale.x, this.target.scale * this.settings.size, a);
      this.pose.scale.setScalar(s);
      this.pitch += (this.target.pitch - this.pitch) * (this.source === 'photo' || this.firstPose ? 1 : a * 0.5);
      this.firstPose = false;
    }
    this.holder.position.set(0, this.settings.offsetY, this.settings.offsetZ);
    this.holder.rotation.x = PANTO + THREE.MathUtils.degToRad(this.settings.tiltDeg);
    this.setArmPitch(this.pitch);
    const dbg = this.settings.showOccluder;
    this.occluder.material = dbg ? this.occMatDebug : this.occMatHidden;
    this.faceOcc.material = dbg ? this.faceMatDebug : this.faceMatHidden;
    this.occluder.renderOrder = dbg ? 10 : -2; this.faceOcc.renderOrder = dbg ? 10 : -2;
    if (this.shadow) { this.shadow.material.opacity = this.settings.shadow; this.shadow.visible = !dbg && this.settings.shadow > 0; }

    const L = this.light;
    if (this.settings.matchLight) {
      L.exposure += (L.targetExposure - L.exposure) * 0.1;
      this.renderer.toneMappingExposure = L.exposure;
      this.key.position.lerp(L.dir, 0.1);
      this.key.color.lerp(L.tint, 0.1); this.ambient.color.lerp(L.tint, 0.1);
    } else {
      this.renderer.toneMappingExposure = 1; this.key.position.set(0.3, 1, 1); this.key.color.set(0xffffff); this.ambient.color.set(0xffffff);
    }
    this.renderer.render(this.scene, this.camera);
  }

  setMirror(on) {
    this.settings.mirror = on;
    if (this.source === 'camera') this.stage.classList.toggle('mirror', on);
  }

  snapshot() {
    const c = document.createElement('canvas'); c.width = this.srcW; c.height = this.srcH;
    const ctx = c.getContext('2d');
    if (this.stage.classList.contains('mirror')) { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
    const src = this.source === 'camera' ? this.video : this.image;
    ctx.drawImage(src, 0, 0, c.width, c.height);
    this.renderer.render(this.scene, this.camera);
    ctx.filter = `blur(${Math.max(0.3, this.srcW / 1600).toFixed(2)}px)`;
    ctx.drawImage(this.canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }
}
