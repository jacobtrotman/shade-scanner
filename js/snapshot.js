// Small still pictures of a 3D pair: for "which looks right?" choices and the training bench.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

let R = null;
function setup() {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const key = new THREE.DirectionalLight(0xffffff, 1.4); key.position.set(80, 140, 220); scene.add(key);
  scene.add(new THREE.AmbientLight(0xffffff, 0.35));
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 3000);
  R = { renderer, scene, camera };
}

/**
 * Render a pair (THREE.Group from buildModel) to an image.
 * yaw: 0 = straight on, 0.6 = three-quarter view. Returns a data URL.
 */
export function snapshot(group, { width = 360, height = 220, yaw = 0.55, pitch = 0.18, background = null, fov = 30 } = {}) {
  if (!R) setup();
  const { renderer, scene, camera } = R;
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.setClearColor(background ?? 0x000000, background == null ? 0 : 1);
  const g = group.clone(); // shares geometry and materials; leaves the original where it is
  scene.add(g);
  const box = new THREE.Box3().setFromObject(g), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  camera.fov = fov; camera.far = 3000 * 30 / fov; camera.aspect = width / height; camera.updateProjectionMatrix();
  const fit = Math.max(size.x / camera.aspect, size.y) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  const dist = fit * 1.25 + size.z * 0.5;
  camera.position.set(c.x + Math.sin(yaw) * dist, c.y + Math.sin(pitch) * dist, c.z + Math.cos(yaw) * dist);
  camera.lookAt(c);
  renderer.render(scene, camera);
  scene.remove(g);
  return renderer.domElement.toDataURL('image/png');
}
