import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Approximate head (mm) in the glasses' coordinate system: x right, y up, z towards the viewer.
// Origin = between the lenses at lens-centre height, on the back face of the frame.
export const HEAD = { radii: [70, 118, 100], center: [0, -5, -102] };

export function makeHeadMesh(material, extraWidth = 0) {
  const geo = new THREE.SphereGeometry(1, 48, 32);
  const m = new THREE.Mesh(geo, material);
  m.scale.set(HEAD.radii[0] + extraWidth, HEAD.radii[1], HEAD.radii[2]);
  m.position.set(...HEAD.center);
  return m;
}

export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1d2026);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const key = new THREE.DirectionalLight(0xffffff, 1.2); key.position.set(80, 150, 200);
    this.scene.add(key, new THREE.AmbientLight(0xffffff, 0.25));

    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    this.camera.position.set(170, 60, 260);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, -40);
    this.controls.enableDamping = true;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 1.2;

    const grid = new THREE.GridHelper(400, 20, 0x3a3f4a, 0x2a2e36); grid.position.y = -130;
    this.scene.add(grid);

    this.head = makeHeadMesh(new THREE.MeshStandardMaterial({ color: 0xc9a58c, roughness: 0.75 }));
    this.head.visible = false;
    this.scene.add(this.head);

    this.model = null;
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => { this.controls.update(); this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop); };
    loop();
  }
  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%'; this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }
  setModel(group) {
    if (this.model) this.scene.remove(this.model);
    this.model = group;
    if (group) this.scene.add(group);
  }
  setWireframe(on) {
    this.model?.traverse(o => { if (o.isMesh) o.material.wireframe = on; });
  }
  exportGLB() {
    return new Promise((resolve, reject) => {
      const ex = new GLTFExporter();
      ex.parse(this.model, buf => resolve(new Blob([buf], { type: 'model/gltf-binary' })), reject, { binary: true });
    });
  }
  static async importGLB(file) {
    const buf = await file.arrayBuffer();
    const gltf = await new GLTFLoader().parseAsync(buf, '');
    const g = gltf.scene;
    g.traverse(o => {
      if (o.isMesh && o.material) {
        o.material.side = THREE.DoubleSide;
        if (/lens/i.test(o.name) || /lens/i.test(o.parent?.name || '')) { o.material.depthWrite = false; o.renderOrder = 2; }
      }
    });
    return g;
  }
}
