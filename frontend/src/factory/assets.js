import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

/**
 * Procedural, local-only digital-twin assets. Every asset is floor-aligned at y=0
 * in a unit X/Z footprint. Apply dimensions and world rotation to the returned
 * group; all geometries and materials are exclusively owned by that group.
 * Vertex-colour batching keeps the detailed equipment to 2–5 draw calls each.
 */
const PALETTE = {
  shell: '#e8edf1', shellWarm: '#dce4eb', white: '#f8fafc', dark: '#253648',
  inset: '#354a5e', rubber: '#17232e', silver: '#a8bbc8', steel: '#7f95a5',
  glass: '#537d95', amber: '#f1ba45', blue: '#4c91cd', crate: '#c39562',
};
const STATUS_COLORS = {
  running: '#40d6a4', active: '#40d6a4', online: '#40d6a4', normal: '#40d6a4',
  idle: '#56a8ff', standby: '#56a8ff', warning: '#ffbd4a', maintenance: '#ffbd4a',
  fault: '#ff6374', error: '#ff6374', alarm: '#ff6374', offline: '#8b9aab',
  '运行': '#40d6a4', '运行中': '#40d6a4', '正常': '#40d6a4', '待机': '#56a8ff',
  '维护': '#ffbd4a', '维护中': '#ffbd4a', '故障': '#ff6374', '离线': '#8b9aab',
};
const COLOR = (value, fallback = PALETTE.blue) => {
  try { return new THREE.Color(value || fallback); } catch { return new THREE.Color(fallback); }
};
const statusColor = (status) => STATUS_COLORS[String(status || 'running').toLowerCase()] || STATUS_COLORS.running;

class AssetBuilder {
  constructor(object) {
    this.object = object;
    this.root = new THREE.Group();
    this.root.name = object.name || object.type || 'Equipment';
    this.root.userData = { assetId: object.id, assetType: object.type, status: object.status || 'running', animators: [] };
    this.accent = object.color || '#4d8fd0';
    this.batches = new Map();
    this.materials = {
      paint: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.58, metalness: 0.16 }),
      metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.36, metalness: 0.68 }),
      glass: new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, opacity: 0.72, roughness: 0.2, metalness: 0.32, depthWrite: false }),
      led: new THREE.MeshStandardMaterial({ color: statusColor(object.status), emissive: statusColor(object.status), emissiveIntensity: String(object.status).toLowerCase() === 'offline' ? 0.1 : 0.6, roughness: 0.4, toneMapped: false }),
    };
    this.root.userData.statusMaterial = this.materials.led;
  }

  add(geometry, color = PALETTE.shell, material = 'paint', position = [0, 0, 0], rotation = [0, 0, 0]) {
    const source = geometry.index ? geometry.toNonIndexed() : geometry;
    if (source !== geometry) geometry.dispose();
    const matrix = new THREE.Matrix4().compose(
      new THREE.Vector3(...position),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation)),
      new THREE.Vector3(1, 1, 1),
    );
    source.applyMatrix4(matrix);
    // One consistent attribute layout permits batching boxes, curved parts and panels.
    for (const attribute of Object.keys(source.attributes)) {
      if (!['position', 'normal', 'uv'].includes(attribute)) source.deleteAttribute(attribute);
    }
    if (!source.attributes.normal) source.computeVertexNormals();
    if (!source.attributes.uv) source.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(source.attributes.position.count * 2), 2));
    const colorArray = new Float32Array(source.attributes.position.count * 3);
    const rgb = COLOR(color);
    for (let i = 0; i < colorArray.length; i += 3) { colorArray[i] = rgb.r; colorArray[i + 1] = rgb.g; colorArray[i + 2] = rgb.b; }
    source.setAttribute('color', new THREE.BufferAttribute(colorArray, 3));
    if (!this.batches.has(material)) this.batches.set(material, []);
    this.batches.get(material).push(source);
  }

  box(size, position, color, material = 'paint', rotation = [0, 0, 0], radius = 0) {
    const g = radius > 0 ? new RoundedBoxGeometry(...size, 2, Math.min(radius, ...size.map(n => n * 0.3))) : new THREE.BoxGeometry(...size);
    this.add(g, color, material, position, rotation);
  }

  cylinder(radius, height, position, color, material = 'metal', rotation = [0, 0, 0], radiusTop = radius, segments = 16) {
    this.add(new THREE.CylinderGeometry(radiusTop, radius, height, segments), color, material, position, rotation);
  }

  sphere(radius, position, color, material = 'metal') {
    this.add(new THREE.SphereGeometry(radius, 16, 10), color, material, position);
  }

  beam(a, b, radius, color, material = 'metal', square = false) {
    const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b), vector = end.clone().sub(start);
    const geometry = square ? new THREE.BoxGeometry(radius * 2, vector.length(), radius * 2) : new THREE.CylinderGeometry(radius, radius, vector.length(), 12);
    geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), vector.normalize()));
    this.add(geometry, color, material, start.add(end).multiplyScalar(0.5).toArray());
  }

  feet(xs = [-0.32, 0.32], zs = [-0.3, 0.3], height = 0.08) {
    for (const x of xs) for (const z of zs) this.box([0.12, height, 0.13], [x, height / 2, z], PALETTE.rubber);
  }

  indicator(position = [0.3, 0.91, 0]) {
    this.cylinder(0.019, 0.13, [position[0], position[1] - 0.055, position[2]], PALETTE.dark);
    this.cylinder(0.035, 0.052, position, '#ffffff', 'led');
    this.cylinder(0.038, 0.012, [position[0], position[1] + 0.032, position[2]], PALETTE.dark);
  }

  screen(position, width = 0.15, height = 0.11, color = '#69bbd1') {
    this.box([width + 0.025, height + 0.025, 0.025], position, PALETTE.dark, 'paint', [0, 0, 0], 0.009);
    this.box([width, height, 0.006], [position[0], position[1], position[2] + 0.016], '#274a63');
    this.box([width * 0.76, height * 0.075, 0.002], [position[0], position[1] + height * 0.27, position[2] + 0.02], color);
    for (let i = 0; i < 3; i++) this.box([width * (0.42 + i * 0.09), height * 0.05, 0.002], [position[0] - width * 0.1, position[1] + height * (0.07 - i * 0.2), position[2] + 0.02], i === 2 ? '#4c7791' : '#8bb8c7');
  }

  // A front-facing hazard strip with clipped diagonal black parallelograms.
  hazard(width, height, position) {
    this.box([width, height, 0.006], position, PALETTE.amber);
    const left = -width / 2, right = width / 2, h = height / 2, step = height * 1.8, stripe = height * 0.7;
    for (let x = left - height; x < right; x += step) {
      const polygon = [[x, -h], [x + stripe, -h], [x + stripe + height, h], [x + height, h]];
      const clip = (points, bound, keepGreater) => {
        const output = [];
        for (let i = 0; i < points.length; i++) {
          const p = points[i], q = points[(i + 1) % points.length];
          const insideP = keepGreater ? p[0] >= bound : p[0] <= bound;
          const insideQ = keepGreater ? q[0] >= bound : q[0] <= bound;
          if (insideP) output.push(p);
          if (insideP !== insideQ) {
            const t = (bound - p[0]) / (q[0] - p[0]);
            output.push([bound, p[1] + t * (q[1] - p[1])]);
          }
        }
        return output;
      };
      const points = clip(clip(polygon, left, true), right, false);
      if (points.length < 3) continue;
      const vertices = [];
      for (let i = 1; i < points.length - 1; i++) for (const point of [points[0], points[i], points[i + 1]]) vertices.push(point[0], point[1], 0.004);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      this.add(geometry, PALETTE.dark, 'paint', position);
    }
  }

  finish() {
    for (const [name, geometries] of this.batches) {
      const geometry = mergeGeometries(geometries, false);
      for (const part of geometries) part.dispose();
      if (!geometry) continue;
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, this.materials[name]);
      mesh.name = `${this.root.name} · ${name}`;
      mesh.castShadow = name !== 'glass' && name !== 'zone';
      mesh.receiveShadow = name !== 'glass' && name !== 'led';
      mesh.userData.assetId = this.object.id;
      this.root.add(mesh);
    }
    // Unused materials are not attached to a mesh, but still must be disposed.
    this.root.userData.ownedMaterials = Object.values(this.materials);
    this.root.userData.drawCalls = this.root.children.length;
    return this.root;
  }
}

function cnc(b) {
  b.feet();
  b.box([0.86, 0.1, 0.8], [0, 0.12, 0], PALETTE.dark, 'paint', [0, 0, 0], 0.025);
  b.box([0.83, 0.66, 0.76], [-0.025, 0.5, -0.025], PALETTE.shell, 'paint', [0, 0, 0], 0.035);
  b.box([0.84, 0.075, 0.78], [-0.025, 0.852, -0.025], PALETTE.white, 'paint', [0, 0, 0], 0.018);
  b.box([0.09, 0.63, 0.025], [-0.365, 0.5, 0.367], b.accent);
  b.box([0.52, 0.51, 0.025], [-0.055, 0.53, 0.367], PALETTE.dark, 'paint', [0, 0, 0], 0.014);
  b.box([0.473, 0.345, 0.012], [-0.055, 0.598, 0.385], PALETTE.glass, 'glass');
  b.box([0.018, 0.48, 0.016], [-0.055, 0.53, 0.39], PALETTE.silver, 'metal');
  b.box([0.45, 0.092, 0.014], [-0.055, 0.342, 0.387], PALETTE.shellWarm);
  for (const x of [-0.09, -0.02]) b.box([0.012, 0.12, 0.024], [x, 0.465, 0.407], PALETTE.silver, 'metal');
  // Window reflections and silhouette of the enclosed spindle.
  b.box([0.04, 0.27, 0.005], [-0.21, 0.615, 0.396], '#89b1c4', 'glass', [0, 0, -0.2]);
  b.box([0.075, 0.13, 0.008], [-0.06, 0.624, 0.389], '#456379', 'glass');
  b.box([0.18, 0.25, 0.065], [0.364, 0.62, 0.39], PALETTE.shellWarm, 'paint', [0, 0, 0], 0.018);
  b.screen([0.364, 0.66, 0.43], 0.132, 0.1);
  for (let i = 0; i < 4; i++) b.cylinder(0.009, 0.01, [0.315 + i * 0.032, 0.555, 0.433], i === 3 ? '#df6b62' : PALETTE.silver, 'paint', [Math.PI / 2, 0, 0]);
  b.hazard(0.62, 0.042, [-0.055, 0.207, 0.365]);
  for (let i = 0; i < 6; i++) b.box([0.28, 0.006, 0.017], [0.13, 0.894, -0.22 + i * 0.045], PALETTE.dark);
  b.indicator([-0.3, 0.956, -0.22]);
}

function robot(b) {
  b.box([0.96, 0.06, 0.96], [0, 0.03, 0], PALETTE.steel, 'metal', [0, 0, 0], 0.02);
  b.box([0.87, 0.012, 0.87], [0, 0.066, 0], '#c3cdd4');
  // Safety mesh at the rear and sides; leaving the entrance visually open.
  for (const x of [-0.46, 0.46]) for (const z of [-0.46, 0.46]) b.box([0.026, 0.52, 0.026], [x, 0.32, z], PALETTE.amber);
  for (const y of [0.14, 0.56]) {
    b.box([0.93, 0.018, 0.018], [0, y, -0.46], PALETTE.dark, 'metal');
    for (const x of [-0.46, 0.46]) b.box([0.018, 0.018, 0.93], [x, y, 0], PALETTE.dark, 'metal');
  }
  for (let i = 0; i < 13; i++) {
    const n = -0.43 + i * 0.071;
    b.box([0.006, 0.42, 0.006], [n, 0.35, -0.46], PALETTE.dark, 'metal');
    for (const x of [-0.46, 0.46]) b.box([0.006, 0.42, 0.006], [x, 0.35, n], PALETTE.dark, 'metal');
  }
  for (const y of [0.25, 0.36, 0.47]) {
    b.box([0.91, 0.005, 0.005], [0, y, -0.46], PALETTE.steel, 'metal');
    for (const x of [-0.46, 0.46]) b.box([0.005, 0.005, 0.91], [x, y, 0], PALETTE.steel, 'metal');
  }
  b.cylinder(0.135, 0.095, [-0.12, 0.12, -0.14], PALETTE.dark);
  b.cylinder(0.095, 0.15, [-0.12, 0.232, -0.14], b.accent, 'paint');
  const p0 = [-0.12, 0.33, -0.14], p1 = [-0.27, 0.68, -0.14], p2 = [0.07, 0.825, 0.08], p3 = [0.24, 0.65, 0.2];
  b.beam(p0, p1, 0.075, b.accent, 'paint');
  b.beam(p1, p2, 0.061, b.accent, 'paint');
  b.beam(p2, p3, 0.046, PALETTE.shellWarm);
  for (const [point, radius] of [[p0, 0.095], [p1, 0.082], [p2, 0.067]]) {
    b.sphere(radius, point, PALETTE.dark);
    b.cylinder(radius * 0.7, radius * 2.05, point, b.accent, 'paint', [Math.PI / 2, 0, 0]);
  }
  b.beam([-0.18, 0.34, -0.19], [-0.32, 0.66, -0.19], 0.013, PALETTE.rubber, 'paint');
  b.beam([-0.32, 0.66, -0.19], [0.05, 0.84, 0.02], 0.013, PALETTE.rubber, 'paint');
  b.box([0.15, 0.05, 0.08], [0.24, 0.615, 0.2], PALETTE.dark, 'metal');
  for (const x of [0.185, 0.295]) b.box([0.022, 0.09, 0.028], [x, 0.565, 0.2], PALETTE.silver, 'metal');
  b.box([0.3, 0.06, 0.3], [0.23, 0.29, 0.22], PALETTE.shellWarm);
  for (const x of [0.12, 0.34]) for (const z of [0.11, 0.33]) b.box([0.03, 0.2, 0.03], [x, 0.17, z], PALETTE.dark, 'metal');
  b.box([0.12, 0.085, 0.12], [0.23, 0.362, 0.22], PALETTE.silver, 'metal', [0, 0.2, 0], 0.012);
  b.hazard(0.86, 0.035, [0, 0.068, 0.482]);
  b.indicator([0.456, 0.66, -0.455]);
}

function conveyor(b) {
  for (const x of [-0.31, 0.31]) for (const z of [-0.35, 0.35]) {
    b.box([0.07, 0.56, 0.07], [x, 0.3, z], PALETTE.silver, 'metal');
    b.box([0.13, 0.03, 0.13], [x, 0.015, z], PALETTE.dark);
  }
  for (const z of [-0.35, 0.35]) b.box([0.66, 0.055, 0.04], [0, 0.2, z], PALETTE.steel, 'metal');
  for (const x of [-0.375, 0.375]) b.box([0.06, 0.15, 0.98], [x, 0.6, 0], b.accent, 'paint', [0, 0, 0], 0.015);
  b.box([0.69, 0.05, 0.94], [0, 0.615, 0], PALETTE.dark);
  for (let i = 0; i < 12; i++) b.cylinder(0.036, 0.67, [0, 0.666, -0.433 + i * 0.0786], i % 3 === 0 ? PALETTE.silver : PALETTE.steel, 'metal', [0, 0, Math.PI / 2], 0.036, 12);
  for (const x of [-0.36, 0.36]) b.box([0.023, 0.024, 0.97], [x, 0.758, 0], PALETTE.silver, 'metal');
  for (const x of [-0.36, 0.36]) for (const z of [-0.37, 0, 0.37]) b.box([0.02, 0.09, 0.02], [x, 0.713, z], PALETTE.dark, 'metal');
  b.box([0.32, 0.22, 0.31], [0, 0.805, -0.17], PALETTE.crate, 'paint', [0, 0, 0], 0.015);
  b.box([0.048, 0.222, 0.313], [0, 0.805, -0.17], '#e4cda6');
  b.box([0.1, 0.055, 0.004], [0.075, 0.817, -0.011], PALETTE.white);
  b.box([0.13, 0.1, 0.17], [0.42, 0.55, 0.27], PALETTE.dark);
  b.cylinder(0.05, 0.16, [0.414, 0.52, -0.29], PALETTE.silver, 'metal', [0, 0, Math.PI / 2]);
  b.box([0.028, 0.028, 0.016], [0.423, 0.579, 0.365], '#ffffff', 'led');
}

function rack(b) {
  for (const x of [-0.43, 0.43]) for (const z of [-0.4, 0.4]) {
    b.box([0.055, 0.97, 0.055], [x, 0.485, z], b.accent, 'metal');
    b.box([0.13, 0.025, 0.13], [x, 0.0125, z], PALETTE.dark, 'metal');
    for (let i = 0; i < 8; i++) b.box([0.015, 0.018, 0.002], [x, 0.15 + i * 0.1, z + 0.029], PALETTE.dark);
  }
  for (const y of [0.13, 0.46, 0.79]) {
    b.box([0.91, 0.045, 0.86], [0, y, 0], PALETTE.steel, 'metal');
    b.box([0.91, 0.06, 0.035], [0, y + 0.005, 0.421], PALETTE.amber);
    b.box([0.1, 0.028, 0.002], [-0.3, y + 0.006, 0.44], PALETTE.white);
  }
  for (const x of [-0.43, 0.43]) {
    b.beam([x, 0.15, -0.39], [x, 0.78, 0.39], 0.012, PALETTE.steel, 'metal', true);
    b.beam([x, 0.78, -0.39], [x, 0.15, 0.39], 0.012, PALETTE.steel, 'metal', true);
  }
  const crates = [
    [-0.23, 0.28, 0, 0.32, 0.25, 0.59], [0.2, 0.28, 0, 0.33, 0.25, 0.59],
    [-0.23, 0.61, -0.05, 0.31, 0.25, 0.49], [0.2, 0.61, 0.01, 0.34, 0.25, 0.59],
    [-0.23, 0.88, -0.03, 0.3, 0.13, 0.54], [0.2, 0.885, -0.02, 0.33, 0.14, 0.57],
  ];
  crates.forEach(([x, y, z, w, h, d], i) => {
    const color = [PALETTE.crate, '#769baa', '#a9bdcb'][i % 3];
    b.box([w, h, d], [x, y, z], color, 'paint', [0, 0, 0], 0.012);
    b.box([w + 0.006, 0.018, d + 0.008], [x, y + h * 0.34, z], color);
    b.box([0.08, 0.046, 0.003], [x - w * 0.16, y, z + d / 2 + 0.002], '#e8e4d5');
    b.box([0.07, 0.016, 0.004], [x + w * 0.16, y + h * 0.17, z + d / 2 + 0.004], PALETTE.dark);
  });
}

function agv(b) {
  for (const x of [-0.365, 0.365]) for (const z of [-0.29, 0.29]) {
    b.cylinder(0.105, 0.075, [x, 0.105, z], PALETTE.rubber, 'paint', [0, 0, Math.PI / 2]);
    b.cylinder(0.047, 0.078, [x, 0.105, z], PALETTE.silver, 'metal', [0, 0, Math.PI / 2]);
  }
  b.box([0.81, 0.1, 0.91], [0, 0.175, 0], PALETTE.dark, 'paint', [0, 0, 0], 0.04);
  b.box([0.79, 0.23, 0.87], [0, 0.32, 0], b.accent, 'paint', [0, 0, 0], 0.065);
  b.box([0.71, 0.065, 0.78], [0, 0.459, 0], PALETTE.shell, 'paint', [0, 0, 0], 0.025);
  b.box([0.83, 0.055, 0.045], [0, 0.235, 0.45], PALETTE.rubber, 'paint', [0, 0, 0], 0.015);
  b.box([0.83, 0.055, 0.045], [0, 0.235, -0.45], PALETTE.rubber, 'paint', [0, 0, 0], 0.015);
  for (const x of [-0.28, 0.28]) b.box([0.085, 0.024, 0.008], [x, 0.363, 0.438], '#ffffff', 'led');
  b.cylinder(0.078, 0.045, [0, 0.51, 0.27], PALETTE.dark);
  b.cylinder(0.066, 0.026, [0, 0.545, 0.27], '#76b8c7', 'glass');
  b.cylinder(0.072, 0.018, [0, 0.568, 0.27], PALETTE.dark);
  b.box([0.53, 0.055, 0.42], [0, 0.52, -0.12], PALETTE.dark, 'paint', [0, 0, 0], 0.02);
  b.box([0.47, 0.29, 0.38], [0, 0.693, -0.12], '#a6bac8', 'paint', [0, 0, 0], 0.015);
  for (const x of [-0.125, 0.125]) b.box([0.018, 0.29, 0.385], [x, 0.693, -0.12], PALETTE.steel, 'metal');
  b.box([0.12, 0.075, 0.004], [0, 0.7, 0.073], PALETTE.white);
  b.box([0.16, 0.025, 0.01], [0, 0.31, 0.441], PALETTE.dark);
  b.hazard(0.45, 0.035, [0, 0.27, 0.446]);
  b.cylinder(0.025, 0.015, [0.27, 0.5, -0.27], '#d65f59', 'paint');
}

function inspection(b) {
  b.feet([-0.33, 0.33], [-0.3, 0.3]);
  for (const x of [-0.34, 0.34]) for (const z of [-0.3, 0.3]) b.box([0.07, 0.46, 0.07], [x, 0.29, z], PALETTE.steel, 'metal');
  b.box([0.86, 0.1, 0.77], [0, 0.52, 0], PALETTE.shell, 'paint', [0, 0, 0], 0.02);
  b.box([0.75, 0.035, 0.64], [0, 0.588, 0], PALETTE.dark);
  for (const x of [-0.37, 0.37]) b.box([0.065, 0.38, 0.08], [x, 0.78, -0.13], b.accent, 'metal');
  b.box([0.81, 0.08, 0.105], [0, 0.95, -0.13], b.accent, 'metal', [0, 0, 0], 0.015);
  b.box([0.65, 0.017, 0.018], [0, 0.914, -0.065], PALETTE.silver, 'metal');
  b.box([0.13, 0.11, 0.16], [0.025, 0.868, -0.13], PALETTE.shellWarm);
  b.cylinder(0.04, 0.065, [0.025, 0.783, -0.13], PALETTE.dark);
  b.cylinder(0.025, 0.008, [0.025, 0.748, -0.13], '#58c6d8', 'glass');
  // Inspection plate and a precision component.
  b.box([0.28, 0.028, 0.28], [0.025, 0.62, -0.1], PALETTE.silver, 'metal');
  b.cylinder(0.085, 0.065, [0.025, 0.662, -0.1], PALETTE.steel, 'metal');
  b.cylinder(0.038, 0.008, [0.025, 0.699, -0.1], PALETTE.dark);
  b.box([0.06, 0.16, 0.06], [0.3, 0.68, 0.27], PALETTE.steel, 'metal');
  b.screen([0.29, 0.815, 0.27], 0.21, 0.13);
  b.box([0.21, 0.023, 0.12], [0.28, 0.618, 0.29], PALETTE.dark);
  b.box([0.07, 0.045, 0.01], [-0.29, 0.52, 0.391], '#ffffff', 'led');
}

function workstation(b) {
  for (const x of [-0.36, 0.36]) for (const z of [-0.28, 0.28]) {
    b.box([0.055, 0.61, 0.055], [x, 0.325, z], PALETTE.steel, 'metal');
    b.box([0.1, 0.025, 0.1], [x, 0.0125, z], PALETTE.dark);
  }
  b.box([0.9, 0.06, 0.76], [0, 0.65, 0], PALETTE.shell, 'paint', [0, 0, 0], 0.018);
  b.box([0.9, 0.034, 0.04], [0, 0.64, 0.385], b.accent);
  b.box([0.27, 0.38, 0.54], [-0.22, 0.43, -0.02], PALETTE.shellWarm, 'paint', [0, 0, 0], 0.018);
  for (const y of [0.3, 0.43, 0.56]) {
    b.box([0.25, 0.003, 0.003], [-0.22, y - 0.05, 0.254], PALETTE.steel);
    b.box([0.09, 0.012, 0.02], [-0.22, y, 0.27], PALETTE.dark);
  }
  b.box([0.18, 0.02, 0.13], [0.03, 0.696, -0.17], PALETTE.dark);
  b.box([0.035, 0.13, 0.035], [0.03, 0.76, -0.19], PALETTE.steel, 'metal');
  b.screen([0.03, 0.87, -0.19], 0.39, 0.22);
  b.box([0.31, 0.018, 0.12], [0.015, 0.692, 0.12], PALETTE.dark, 'paint', [0, 0, 0], 0.006);
  for (let i = 0; i < 4; i++) b.box([0.26, 0.003, 0.009], [0.015, 0.703, 0.078 + i * 0.025], PALETTE.steel);
  b.box([0.06, 0.025, 0.085], [0.25, 0.7, 0.12], PALETTE.dark, 'paint', [0, 0, 0], 0.014);
  b.box([0.14, 0.015, 0.2], [-0.3, 0.69, 0.1], '#e7d5a8', 'paint', [0, 0.08, 0]);
  b.box([0.12, 0.007, 0.17], [-0.3, 0.702, 0.1], PALETTE.white, 'paint', [0, 0.08, 0]);
  b.box([0.12, 0.24, 0.2], [0.29, 0.8, -0.2], PALETTE.dark, 'paint', [0, 0, 0], 0.012);
  b.box([0.012, 0.015, 0.006], [0.325, 0.88, -0.096], '#ffffff', 'led');
}

function utility(b) {
  b.box([0.92, 0.065, 0.86], [0, 0.0325, 0], PALETTE.dark, 'paint', [0, 0, 0], 0.02);
  for (const x of [-0.24, 0.13]) {
    for (const z of [-0.2, 0.2]) b.box([0.06, 0.13, 0.06], [x, 0.125, z], PALETTE.steel, 'metal');
    b.cylinder(0.15, 0.56, [x, 0.48, -0.02], PALETTE.shellWarm, 'metal');
    b.sphere(0.15, [x, 0.76, -0.02], PALETTE.shellWarm, 'metal');
    b.sphere(0.15, [x, 0.2, -0.02], PALETTE.shellWarm, 'metal');
    for (const y of [0.28, 0.65]) b.cylinder(0.155, 0.025, [x, y, -0.02], b.accent, 'paint');
    b.cylinder(0.026, 0.07, [x, 0.92, -0.02], PALETTE.silver);
    b.box([0.12, 0.018, 0.018], [x, 0.957, -0.02], b.accent);
    b.cylinder(0.04, 0.022, [x, 0.69, 0.14], PALETTE.dark, 'metal', [Math.PI / 2, 0, 0]);
    b.cylinder(0.031, 0.026, [x, 0.69, 0.144], PALETTE.white, 'paint', [Math.PI / 2, 0, 0]);
    b.box([0.005, 0.035, 0.004], [x + 0.007, 0.697, 0.16], PALETTE.dark, 'paint', [0, 0, -0.55]);
  }
  b.box([0.21, 0.53, 0.27], [0.36, 0.335, 0.22], b.accent, 'paint', [0, 0, 0], 0.02);
  b.box([0.18, 0.46, 0.015], [0.36, 0.335, 0.36], PALETTE.shell);
  b.screen([0.36, 0.47, 0.376], 0.115, 0.08);
  for (let i = 0; i < 5; i++) b.box([0.1, 0.009, 0.005], [0.36, 0.18 + i * 0.026, 0.372], PALETTE.dark);
  b.box([0.018, 0.08, 0.022], [0.42, 0.335, 0.382], PALETTE.steel, 'metal');
  b.beam([-0.24, 0.89, -0.16], [-0.24, 0.89, -0.33], 0.022, PALETTE.silver);
  b.beam([-0.24, 0.89, -0.33], [0.26, 0.89, -0.33], 0.022, PALETTE.silver);
  b.beam([0.26, 0.89, -0.33], [0.26, 0.16, -0.33], 0.022, PALETTE.silver);
  b.box([0.026, 0.026, 0.006], [0.33, 0.393, 0.372], '#ffffff', 'led');
}

// A four-column hydraulic press with an open die area and separate control pod.
function press(b) {
  b.feet([-0.33, 0.33], [-0.3, 0.3]);
  b.box([0.9, 0.16, 0.83], [0, 0.16, 0], PALETTE.dark, 'paint', [0, 0, 0], 0.02);
  for (const x of [-0.33, 0.33]) {
    b.box([0.17, 0.62, 0.57], [x, 0.53, -0.06], b.accent);
    b.cylinder(0.028, 0.48, [x, 0.51, 0.252], PALETTE.silver);
  }
  b.box([0.85, 0.18, 0.67], [0, 0.84, -0.06], b.accent, 'paint', [0, 0, 0], 0.02);
  b.box([0.5, 0.055, 0.59], [0, 0.27, 0.015], PALETTE.silver, 'metal');
  b.box([0.26, 0.06, 0.25], [0, 0.327, 0.04], PALETTE.steel, 'metal');
  b.box([0.41, 0.1, 0.48], [0, 0.575, -0.005], PALETTE.shellWarm);
  b.cylinder(0.075, 0.18, [0, 0.71, -0.015], PALETTE.silver);
  b.box([0.22, 0.045, 0.21], [0, 0.502, 0.04], PALETTE.steel, 'metal');
  for (const x of [-0.225, 0.225]) {
    b.box([0.022, 0.37, 0.024], [x, 0.44, 0.326], PALETTE.amber);
    for (let i = 0; i < 7; i++) b.box([0.01, 0.008, 0.003], [x, 0.3 + i * 0.046, 0.34], PALETTE.dark);
  }
  b.box([0.17, 0.23, 0.08], [0.345, 0.575, 0.334], PALETTE.shellWarm);
  b.screen([0.345, 0.625, 0.381], 0.125, 0.08);
  b.cylinder(0.016, 0.015, [0.345, 0.512, 0.386], '#d95455', 'paint', [Math.PI / 2, 0, 0]);
  b.hazard(0.5, 0.032, [0, 0.568, 0.239]);
  b.indicator([-0.32, 0.956, -0.2]);
}

// Open slatted cutting bed, travelling gantry and nozzle identify a laser cutter.
function laser(b) {
  b.feet([-0.34, 0.34], [-0.35, 0.35]);
  b.box([0.9, 0.28, 0.94], [0, 0.22, 0], PALETTE.shell, 'paint', [0, 0, 0], 0.02);
  b.box([0.69, 0.035, 0.82], [-0.025, 0.376, 0], PALETTE.dark);
  for (let i = 0; i < 12; i++) b.box([0.66, 0.047, 0.012], [-0.025, 0.405, -0.385 + i * 0.07], PALETTE.steel, 'metal');
  for (const x of [-0.38, 0.33]) {
    b.box([0.055, 0.075, 0.9], [x, 0.425, 0], b.accent);
    b.box([0.022, 0.025, 0.88], [x, 0.476, 0], PALETTE.silver, 'metal');
    b.box([0.09, 0.2, 0.16], [x, 0.568, -0.12], PALETTE.shellWarm);
  }
  b.box([0.83, 0.1, 0.14], [-0.025, 0.686, -0.12], b.accent);
  b.box([0.73, 0.016, 0.017], [-0.025, 0.697, -0.04], PALETTE.silver, 'metal');
  b.box([0.13, 0.15, 0.16], [0.11, 0.61, -0.10], PALETTE.shellWarm);
  b.cylinder(0.035, 0.1, [0.11, 0.485, -0.06], PALETTE.dark, 'metal', [0, 0, 0], 0.05);
  b.cylinder(0.008, 0.017, [0.11, 0.426, -0.06], '#ffffff', 'led');
  b.box([0.28, 0.008, 0.24], [0.08, 0.435, 0.08], PALETTE.silver, 'metal');
  b.box([0.72, 0.22, 0.018], [-0.025, 0.57, -0.452], PALETTE.glass, 'glass');
  b.box([0.12, 0.13, 0.2], [0.386, 0.54, 0.282], PALETTE.shellWarm);
  b.screen([0.386, 0.57, 0.39], 0.095, 0.065);
  b.hazard(0.6, 0.035, [-0.025, 0.335, 0.474]);
  b.indicator([-0.36, 0.81, -0.36]);
}

function welding(b) {
  b.box([0.96, 0.05, 0.96], [0, 0.025, 0], PALETTE.steel, 'metal');
  // Amber arc screens surround the cell, with the work side open.
  for (const x of [-0.46, 0.46]) for (const z of [-0.46, 0.4]) b.box([0.025, 0.73, 0.025], [x, 0.415, z], PALETTE.dark, 'metal');
  b.box([0.9, 0.57, 0.014], [0, 0.463, -0.46], '#bd894c', 'glass');
  for (const x of [-0.46, 0.46]) b.box([0.014, 0.57, 0.84], [x, 0.463, -0.03], '#bd894c', 'glass');
  b.cylinder(0.13, 0.13, [-0.24, 0.115, -0.18], PALETTE.dark);
  b.cylinder(0.09, 0.14, [-0.24, 0.25, -0.18], b.accent, 'paint');
  const shoulder = [-0.24, 0.34, -0.18], elbow = [-0.3, 0.68, -0.1], wrist = [0.075, 0.69, 0.11];
  b.beam(shoulder, elbow, 0.064, b.accent, 'paint');
  b.beam(elbow, wrist, 0.052, b.accent, 'paint');
  for (const point of [shoulder, elbow, wrist]) b.sphere(0.072, point, PALETTE.dark);
  b.beam([-0.29, 0.35, -0.22], [-0.36, 0.69, -0.13], 0.014, PALETTE.rubber, 'paint');
  b.beam([-0.36, 0.69, -0.13], [0.07, 0.735, 0.1], 0.014, PALETTE.rubber, 'paint');
  b.beam(wrist, [0.19, 0.51, 0.19], 0.026, PALETTE.steel);
  b.beam([0.19, 0.51, 0.19], [0.22, 0.474, 0.15], 0.012, '#cc9866');
  for (const x of [0.08, 0.35]) for (const z of [-0.01, 0.31]) b.box([0.035, 0.3, 0.035], [x, 0.2, z], PALETTE.dark, 'metal');
  b.box([0.38, 0.065, 0.43], [0.215, 0.377, 0.15], PALETTE.silver, 'metal');
  b.box([0.24, 0.04, 0.21], [0.215, 0.43, 0.15], PALETTE.steel, 'metal');
  b.box([0.2, 0.085, 0.025], [0.215, 0.462, 0.075], PALETTE.silver, 'metal');
  b.sphere(0.014, [0.22, 0.472, 0.15], '#ffffff', 'led');
  b.beam([0.33, 0.06, -0.35], [0.33, 0.86, -0.35], 0.033, PALETTE.steel);
  b.beam([0.33, 0.86, -0.35], [0.12, 0.86, -0.1], 0.033, PALETTE.steel);
  b.cylinder(0.105, 0.08, [0.12, 0.805, -0.1], PALETTE.dark, 'metal', [0, 0, 0], 0.035);
  b.hazard(0.86, 0.035, [0, 0.06, 0.482]);
  b.indicator([-0.45, 0.875, -0.44]);
}

function injection(b) {
  b.feet([-0.35, 0.35], [-0.26, 0.26]);
  b.box([0.95, 0.22, 0.72], [0, 0.19, 0], b.accent, 'paint', [0, 0, 0], 0.02);
  b.box([0.45, 0.43, 0.66], [-0.225, 0.525, -0.015], PALETTE.shell);
  b.box([0.37, 0.29, 0.016], [-0.225, 0.548, 0.326], PALETTE.dark);
  b.box([0.33, 0.245, 0.012], [-0.225, 0.555, 0.34], PALETTE.glass, 'glass');
  b.box([0.017, 0.12, 0.026], [-0.062, 0.53, 0.357], PALETTE.silver, 'metal');
  // Tie bars, fixed platen and horizontal heated injection barrel.
  b.box([0.045, 0.35, 0.52], [0.04, 0.51, -0.015], PALETTE.steel, 'metal');
  for (const y of [0.4, 0.64]) for (const z of [-0.23, 0.2]) b.cylinder(0.018, 0.31, [0.19, y, z], PALETTE.silver, 'metal', [0, 0, Math.PI / 2]);
  b.cylinder(0.065, 0.28, [0.2, 0.52, -0.015], PALETTE.silver, 'metal', [0, 0, Math.PI / 2]);
  for (const x of [0.105, 0.175, 0.245]) b.cylinder(0.073, 0.018, [x, 0.52, -0.015], PALETTE.dark, 'metal', [0, 0, Math.PI / 2]);
  b.box([0.13, 0.22, 0.35], [0.392, 0.435, -0.015], PALETTE.shellWarm);
  b.cylinder(0.028, 0.1, [0.25, 0.625, -0.015], PALETTE.silver, 'metal');
  b.cylinder(0.038, 0.23, [0.25, 0.775, -0.015], PALETTE.silver, 'metal', [0, 0, 0], 0.13);
  b.cylinder(0.13, 0.022, [0.25, 0.901, -0.015], PALETTE.dark);
  b.cylinder(0.108, 0.006, [0.25, 0.915, -0.015], '#586b78');
  b.box([0.16, 0.21, 0.07], [0.33, 0.635, 0.34], PALETTE.shell);
  b.screen([0.33, 0.675, 0.382], 0.12, 0.08);
  b.hazard(0.35, 0.025, [-0.23, 0.33, 0.365]);
  b.indicator([-0.36, 0.87, -0.22]);
}

function smt(b) {
  // Three connected placement/reflow modules with front component-feeder banks.
  for (const x of [-0.325, 0, 0.325]) {
    b.feet([x - 0.09, x + 0.09], [-0.28, 0.28], 0.07);
    b.box([0.3, 0.46, 0.69], [x, 0.3, 0], PALETTE.shell);
    b.box([0.3, 0.055, 0.69], [x, 0.1, 0], PALETTE.dark);
    b.box([0.285, 0.06, 0.56], [x, 0.75, -0.045], b.accent);
    for (const dx of [-0.13, 0.13]) b.box([0.025, 0.2, 0.49], [x + dx, 0.625, -0.065], PALETTE.shellWarm);
    b.box([0.235, 0.17, 0.012], [x, 0.634, 0.191], PALETTE.glass, 'glass');
    b.box([0.25, 0.018, 0.4], [x, 0.53, -0.035], PALETTE.dark);
    b.box([0.12, 0.011, 0.13], [x, 0.548, -0.02], '#287d65');
    for (const dx of [-0.034, 0.034]) b.box([0.022, 0.011, 0.035], [x + dx, 0.559, -0.02], PALETTE.dark);
    b.box([0.05, 0.1, 0.08], [x, 0.657, -0.04], PALETTE.silver, 'metal');
    for (let i = 0; i < 5; i++) {
      const dx = x - 0.1 + i * 0.05;
      b.box([0.032, 0.055, 0.18], [dx, 0.525, 0.305], PALETTE.steel, 'metal');
      b.cylinder(0.032, 0.014, [dx, 0.49, 0.375], PALETTE.dark, 'paint', [0, 0, Math.PI / 2], 0.032, 12);
    }
    b.screen([x, 0.375, 0.356], 0.13, 0.075);
  }
  b.box([0.96, 0.035, 0.05], [0, 0.521, -0.15], PALETTE.silver, 'metal');
  b.indicator([0.36, 0.892, -0.22]);
}

function palletizer(b) {
  b.box([0.96, 0.04, 0.96], [0, 0.02, 0], PALETTE.dark);
  // Cartesian overhead robot spans a slatted pallet and a short infeed conveyor.
  for (const x of [-0.43, 0.43]) for (const z of [-0.42, 0.42]) b.box([0.055, 0.9, 0.055], [x, 0.49, z], b.accent, 'metal');
  for (const x of [-0.43, 0.43]) b.box([0.065, 0.065, 0.89], [x, 0.94, 0], b.accent, 'metal');
  b.box([0.9, 0.07, 0.1], [0, 0.925, -0.06], PALETTE.silver, 'metal');
  b.box([0.17, 0.1, 0.15], [0.12, 0.885, -0.06], PALETTE.shellWarm);
  b.box([0.045, 0.19, 0.045], [0.12, 0.74, -0.06], PALETTE.steel, 'metal');
  b.box([0.24, 0.04, 0.22], [0.12, 0.635, -0.06], PALETTE.dark);
  for (const x of [0.035, 0.205]) b.cylinder(0.022, 0.025, [x, 0.603, -0.06], PALETTE.rubber);
  b.box([0.22, 0.15, 0.21], [0.12, 0.516, -0.06], PALETTE.crate);
  for (const x of [-0.015, 0.15, 0.315]) b.box([0.07, 0.055, 0.46], [x, 0.068, 0.01], '#9f7144');
  for (let i = 0; i < 5; i++) b.box([0.43, 0.025, 0.07], [0.15, 0.108, -0.18 + i * 0.095], '#bd9868');
  for (const x of [0.045, 0.255]) for (const z of [-0.1, 0.12]) {
    b.box([0.195, 0.17, 0.195], [x, 0.206, z], PALETTE.crate);
    b.box([0.035, 0.172, 0.198], [x, 0.206, z], '#e3cfaa');
  }
  for (const x of [-0.37, -0.17]) for (const z of [-0.05, 0.35]) b.box([0.025, 0.24, 0.025], [x, 0.16, z], PALETTE.steel, 'metal');
  for (const x of [-0.39, -0.15]) b.box([0.025, 0.07, 0.5], [x, 0.285, 0.15], PALETTE.silver, 'metal');
  for (let i = 0; i < 7; i++) b.cylinder(0.023, 0.22, [-0.27, 0.307, -0.065 + i * 0.07], PALETTE.steel, 'metal', [0, 0, Math.PI / 2], 0.023, 12);
  b.box([0.17, 0.13, 0.17], [-0.27, 0.395, 0.23], PALETTE.crate);
  b.hazard(0.8, 0.025, [0, 0.06, 0.483]);
  b.indicator([-0.43, 0.935, -0.42]);
}

function forklift(b) {
  for (const x of [-0.295, 0.295]) for (const z of [-0.28, 0.16]) {
    b.cylinder(0.12, 0.09, [x, 0.12, z], PALETTE.rubber, 'paint', [0, 0, Math.PI / 2]);
    b.cylinder(0.06, 0.095, [x, 0.12, z], PALETTE.silver, 'metal', [0, 0, Math.PI / 2]);
  }
  b.box([0.56, 0.14, 0.66], [0, 0.23, -0.12], PALETTE.dark, 'paint', [0, 0, 0], 0.02);
  b.box([0.57, 0.28, 0.25], [0, 0.35, -0.325], b.accent, 'paint', [0, 0, 0], 0.03);
  for (const x of [-0.25, 0.25]) b.box([0.075, 0.085, 0.33], [x, 0.33, 0.01], b.accent);
  b.box([0.24, 0.065, 0.2], [0, 0.405, -0.12], PALETTE.rubber);
  b.box([0.24, 0.2, 0.055], [0, 0.505, -0.22], PALETTE.rubber, 'paint', [0.13, 0, 0]);
  b.beam([0.12, 0.3, 0.08], [0.12, 0.53, 0.02], 0.017, PALETTE.dark);
  b.add(new THREE.TorusGeometry(0.06, 0.008, 6, 18), PALETTE.dark, 'paint', [0.12, 0.54, 0.01], [-0.5, 0, 0]);
  for (const x of [-0.24, 0.24]) for (const z of [-0.31, 0.09]) b.box([0.028, 0.44, 0.028], [x, 0.59, z], PALETTE.dark, 'metal');
  b.box([0.57, 0.04, 0.52], [0, 0.825, -0.11], b.accent);
  for (const x of [-0.2, 0.2]) {
    b.box([0.055, 0.81, 0.06], [x, 0.535, 0.235], PALETTE.dark, 'metal');
    b.box([0.018, 0.7, 0.02], [x, 0.53, 0.273], PALETTE.silver, 'metal');
  }
  b.box([0.45, 0.06, 0.075], [0, 0.915, 0.235], PALETTE.dark, 'metal');
  b.cylinder(0.025, 0.6, [0, 0.475, 0.235], PALETTE.silver);
  b.box([0.44, 0.17, 0.04], [0, 0.235, 0.285], PALETTE.steel, 'metal');
  for (const x of [-0.13, 0.13]) {
    b.box([0.07, 0.18, 0.035], [x, 0.19, 0.31], PALETTE.dark, 'metal');
    b.box([0.07, 0.028, 0.35], [x, 0.105, 0.315], PALETTE.steel, 'metal');
  }
  for (const x of [-0.225, 0.225]) b.box([0.045, 0.035, 0.012], [x, 0.372, 0.183], '#ffffff', 'led');
  b.indicator([0, 0.926, -0.27]);
}

function cmm(b) {
  b.feet([-0.3, 0.3], [-0.3, 0.3], 0.09);
  for (const x of [-0.28, 0.28]) b.box([0.16, 0.24, 0.58], [x, 0.21, 0], PALETTE.shellWarm);
  b.box([0.87, 0.12, 0.82], [0, 0.39, 0], PALETTE.dark, 'paint', [0, 0, 0], 0.015);
  b.box([0.8, 0.012, 0.75], [0, 0.457, 0], '#425564', 'metal');
  for (const x of [-0.34, 0.34]) {
    b.box([0.065, 0.035, 0.75], [x, 0.48, 0], PALETTE.silver, 'metal');
    b.box([0.1, 0.1, 0.2], [x, 0.525, -0.1], PALETTE.shellWarm);
    b.box([0.085, 0.36, 0.11], [x, 0.745, -0.1], PALETTE.shell);
  }
  b.box([0.8, 0.115, 0.15], [0, 0.922, -0.1], PALETTE.shell);
  b.box([0.69, 0.018, 0.017], [0, 0.917, -0.016], b.accent, 'metal');
  b.box([0.12, 0.15, 0.16], [-0.06, 0.858, -0.09], PALETTE.shellWarm);
  b.box([0.025, 0.24, 0.025], [-0.06, 0.683, -0.055], PALETTE.silver, 'metal');
  b.cylinder(0.021, 0.045, [-0.06, 0.55, -0.055], PALETTE.dark);
  b.beam([-0.06, 0.527, -0.055], [-0.06, 0.5, -0.055], 0.006, PALETTE.silver);
  b.sphere(0.01, [-0.06, 0.496, -0.055], '#d95367', 'paint');
  b.box([0.29, 0.018, 0.26], [-0.09, 0.476, 0.05], PALETTE.silver, 'metal');
  for (const x of [-0.18, 0.03]) b.box([0.035, 0.05, 0.14], [x, 0.509, 0.09], PALETTE.steel, 'metal');
  b.box([0.045, 0.17, 0.045], [0.32, 0.54, 0.29], PALETTE.steel, 'metal');
  b.screen([0.32, 0.668, 0.29], 0.2, 0.13);
  b.box([0.2, 0.018, 0.1], [0.32, 0.497, 0.31], PALETTE.dark);
  b.box([0.055, 0.024, 0.008], [-0.33, 0.393, 0.417], '#ffffff', 'led');
}

function lift(b) {
  b.box([0.91, 0.09, 0.87], [0, 0.045, 0], PALETTE.dark);
  for (const x of [-0.32, 0.32]) {
    b.box([0.08, 0.04, 0.76], [x, 0.108, 0], PALETTE.silver, 'metal');
    b.beam([x, 0.15, -0.33], [x, 0.65, 0.33], 0.032, b.accent, 'paint', true);
    b.beam([x, 0.15, 0.33], [x, 0.65, -0.33], 0.032, b.accent, 'paint', true);
    for (const z of [-0.33, 0.33]) b.cylinder(0.035, 0.08, [x, 0.14, z], PALETTE.steel, 'metal', [0, 0, Math.PI / 2]);
    b.cylinder(0.045, 0.075, [x, 0.4, 0], PALETTE.silver, 'metal', [0, 0, Math.PI / 2]);
  }
  b.beam([0, 0.13, -0.28], [0, 0.44, 0.09], 0.036, PALETTE.dark);
  b.beam([0, 0.4, 0.05], [0, 0.6, 0.28], 0.018, PALETTE.silver);
  b.box([0.93, 0.075, 0.89], [0, 0.693, 0], b.accent);
  b.box([0.85, 0.015, 0.81], [0, 0.739, 0], PALETTE.steel, 'metal');
  for (const x of [-0.41, 0.41]) for (const z of [-0.39, 0.39]) b.box([0.025, 0.24, 0.025], [x, 0.861, z], PALETTE.amber, 'metal');
  for (const y of [0.85, 0.974]) {
    for (const x of [-0.41, 0.41]) b.box([0.025, 0.025, 0.8], [x, y, 0], PALETTE.amber, 'metal');
    b.box([0.84, 0.025, 0.025], [0, y, -0.39], PALETTE.amber, 'metal');
    for (const x of [-0.29, 0.29]) b.box([0.23, 0.025, 0.025], [x, y, 0.39], PALETTE.amber, 'metal');
  }
  b.box([0.1, 0.09, 0.05], [0.355, 0.875, 0.405], PALETTE.dark);
  b.box([0.025, 0.018, 0.008], [0.355, 0.888, 0.435], '#ffffff', 'led');
  b.hazard(0.8, 0.04, [0, 0.693, 0.45]);
}

function packaging(b) {
  b.feet([-0.32, 0.32], [-0.35, 0.35]);
  for (const x of [-0.27, 0.27]) for (const z of [-0.34, 0.34]) b.box([0.045, 0.3, 0.045], [x, 0.22, z], PALETTE.steel, 'metal');
  for (const x of [-0.26, 0.26]) b.box([0.06, 0.12, 0.96], [x, 0.42, 0], PALETTE.silver, 'metal');
  b.box([0.46, 0.04, 0.93], [0, 0.438, 0], PALETTE.dark);
  for (let i = 0; i < 11; i++) b.cylinder(0.024, 0.45, [0, 0.463, -0.43 + i * 0.086], PALETTE.steel, 'metal', [0, 0, Math.PI / 2], 0.024, 12);
  for (const x of [-0.31, 0.31]) b.box([0.075, 0.51, 0.32], [x, 0.665, -0.07], b.accent);
  b.box([0.7, 0.07, 0.35], [0, 0.9, -0.07], PALETTE.shell);
  b.box([0.36, 0.08, 0.17], [0, 0.718, -0.045], PALETTE.shellWarm);
  for (const x of [-0.13, 0.13]) b.box([0.018, 0.12, 0.02], [x, 0.811, -0.1], PALETTE.silver, 'metal');
  b.cylinder(0.09, 0.055, [0.015, 0.838, 0.19], '#c6aa79', 'paint', [0, 0, Math.PI / 2]);
  b.cylinder(0.028, 0.062, [0.015, 0.838, 0.19], PALETTE.dark, 'metal', [0, 0, Math.PI / 2]);
  b.beam([0.015, 0.75, 0.19], [0.015, 0.68, 0.09], 0.012, '#e3cfaa', 'paint', true);
  for (const z of [-0.3, 0.3]) {
    b.box([0.29, 0.18, 0.24], [0, 0.577, z], PALETTE.crate);
    b.box([0.04, 0.183, 0.244], [0, 0.577, z], '#e3cfaa');
  }
  for (const x of [-0.27, 0.27]) b.box([0.008, 0.27, 0.32], [x, 0.642, -0.07], PALETTE.glass, 'glass');
  b.box([0.14, 0.3, 0.32], [-0.405, 0.31, -0.03], PALETTE.shellWarm);
  b.screen([-0.405, 0.415, 0.139], 0.1, 0.065);
  b.hazard(0.45, 0.025, [0, 0.72, 0.045]);
  b.indicator([-0.3, 0.956, -0.17]);
}

function zone(b) {
  b.materials.zone = new THREE.MeshStandardMaterial({ color: COLOR(b.accent), transparent: true, opacity: 0.11, roughness: 1, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, side: THREE.DoubleSide });
  b.box([0.995, 0.012, 0.995], [0, 0.014, 0], b.accent, 'zone');
  const border = 0.008;
  for (const x of [-0.496, 0.496]) b.box([border, 0.018, 1], [x, 0.024, 0], b.accent);
  for (const z of [-0.496, 0.496]) b.box([1, 0.018, border], [0, 0.024, z], b.accent);
  // Reinforced corner marks read crisply at an overview scale.
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    b.box([0.11, 0.008, 0.018], [x * 0.444, 0.038, z * 0.488], b.accent);
    b.box([0.018, 0.008, 0.11], [x * 0.488, 0.038, z * 0.444], b.accent);
  }
}

const MODELS = { zone, cnc, robot, conveyor, rack, agv, inspection, workstation, utility,
  press, laser, welding, injection, smt, palletizer, forklift, cmm, lift, packaging };

/** Build an asset without adding it to a scene or applying world transforms. */
export function createAsset(object = {}) {
  const b = new AssetBuilder(object);
  (MODELS[String(object.type || '').toLowerCase()] || workstation)(b);
  return b.finish();
}

/** Change status without rebuilding the geometry. Returns the group for chaining. */
export function updateAssetStatus(group, status) {
  if (!group) return group;
  group.userData.status = status;
  const material = group.userData.statusMaterial;
  if (material) {
    material.color.set(statusColor(status));
    material.emissive.set(statusColor(status));
    material.emissiveIntensity = String(status).toLowerCase() === 'offline' ? 0.1 : 0.6;
  }
  return group;
}

/** Release all owned GPU allocations; safe if called twice or after removal. */
export function disposeAsset(group) {
  if (!group || group.userData.assetDisposed) return;
  const geometries = new Set(), materials = new Set(group.userData.ownedMaterials || []);
  group.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    if (object.material) for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  group.userData.assetDisposed = true;
  group.userData.animators = [];
  group.removeFromParent();
  group.clear();
}
