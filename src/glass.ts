import * as THREE from 'three';
import type { FloorFn } from './debris';

/** most shards alive at once */
const MAX = 1600;
const GRAVITY = 9.5;
/** how much of its fall a shard keeps when it hits the floor, and the speed under which it stops bouncing and lies there */
const BOUNCE = 0.28, REST_SPEED = 0.5;
/** how long a shard lies on the floor before it fades, and how long the fade takes (s) */
const LIE = { min: 7, max: 12 }, FADE = 1.2;

/** one shard: a thin sliver of glass, a triangle of uneven sides (scaled per instance) */
const GEO = (() => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.4, 0, 0.55, -0.15, 0, -0.1, 0.6, 0], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  return g;
})();
const MAT = new THREE.MeshStandardMaterial({
  color: 0xffffff, emissive: 0x8fb4d8, emissiveIntensity: 0.35, metalness: 0.3, roughness: 0.05,
  transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false,
});

interface Shard {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  spin: THREE.Vector3;
  size: number;
  /** lying on the floor: no more physics, just waiting to fade */
  rest: boolean;
  /** seconds left on the floor, once it lies there */
  left: number;
  /** a random offset for its glint */
  glint: number;
}

/** something round the shards bounce off (the mech's feet, knees and body), and how fast it is moving */
export interface GlassCollider { pos: THREE.Vector3; vel: THREE.Vector3; r: number }

const dummy = new THREE.Object3D();
const n = new THREE.Vector3();
const tint = new THREE.Color();

/**
 * Broken glass: when a lamp bursts its glass flies apart in slivers that tumble and glint as they fall, rattle off the mech if it is
 * standing under them, then bounce and skitter on the floor and lie there glittering for a while before they fade. Purely for the
 * eye: once down nothing kicks them about. One instanced mesh.
 */
export class Glass {
  private readonly mesh: THREE.InstancedMesh;
  private readonly live: Shard[] = [];
  private t = 0;

  constructor(scene: THREE.Scene, private readonly floor: FloorFn, private readonly colliders: GlassCollider[]) {
    this.mesh = new THREE.InstancedMesh(GEO, MAT, MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    scene.add(this.mesh);
  }

  /**
   * A pane bursts at `at`: `count` shards fly out every way, more of them along `push` (the bullet's direction), and fall.
   * @param spread how far apart the glass was (a long tube throws its shards along its length)
   */
  burst(at: THREE.Vector3, push: THREE.Vector3, count: number, spread = new THREE.Vector3(0.2, 0.1, 0.2)): void {
    for (let i = 0; i < count && this.live.length < MAX; i++) {
      // a direction in the sphere, flattened a little (glass bursts out more than up), plus the push of the hit
      const a = Math.random() * Math.PI * 2, u = Math.random() * 2 - 1, s = Math.sqrt(1 - u * u);
      const speed = 1 + Math.random() * 3.2;
      const vel = new THREE.Vector3(Math.cos(a) * s * speed, u * speed * 0.7 + 0.6, Math.sin(a) * s * speed)
        .addScaledVector(push, 1.2 + Math.random() * 2.2);
      const pos = new THREE.Vector3(at.x + (Math.random() - 0.5) * spread.x, at.y + (Math.random() - 0.5) * spread.y, at.z + (Math.random() - 0.5) * spread.z);
      this.live.push({
        pos, vel,
        rot: new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6),
        spin: new THREE.Vector3((Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30),
        size: 0.05 + Math.random() ** 2 * 0.16,
        rest: false, left: LIE.min + Math.random() * (LIE.max - LIE.min), glint: Math.random() * 100,
      });
    }
  }

  update(dt: number): void {
    const { live, mesh, floor, colliders } = this;
    this.t += dt;
    for (let i = live.length - 1; i >= 0; i--) {
      const g = live[i];
      if (g.rest) {
        g.left -= dt;
        if (g.left <= 0) { live[i] = live[live.length - 1]; live.pop(); }
        continue;
      }
      g.vel.y -= GRAVITY * dt;
      // (a sliver of glass flutters: the air slows it a little)
      g.vel.multiplyScalar(Math.exp(-0.4 * dt));
      g.pos.addScaledVector(g.vel, dt);
      g.rot.x += g.spin.x * dt; g.rot.y += g.spin.y * dt; g.rot.z += g.spin.z * dt;
      // it rattles off the mech: pushed out of whatever part it fell into, bouncing off it (and carried along if that part was moving)
      for (const c of colliders) {
        n.subVectors(g.pos, c.pos);
        const d = n.length(), min = c.r + g.size * 0.3;
        if (d >= min || d < 1e-5) continue;
        n.divideScalar(d);
        g.pos.addScaledVector(n, min - d);
        const into = g.vel.dot(n) - c.vel.dot(n);
        if (into < 0) g.vel.addScaledVector(n, -into * 1.35);
        g.vel.lerp(c.vel, 0.15);
        g.spin.multiplyScalar(0.8);
      }
      const ground = floor(g.pos.x, g.pos.z, g.pos.y + 0.3) + 0.01;
      if (g.pos.y > ground) continue;
      g.pos.y = ground;
      if (g.vel.y < -REST_SPEED) {
        // a bounce: most of the fall is lost, and it skids
        g.vel.y *= -BOUNCE;
        g.vel.x *= 0.5; g.vel.z *= 0.5;
        g.spin.multiplyScalar(0.5);
      } else {
        g.rest = true;
        g.rot.set(-Math.PI / 2 + (Math.random() - 0.5) * 0.3, 0, Math.random() * Math.PI * 2);   // lying flat (more or less)
      }
    }
    let k = 0;
    for (const g of live) {
      const fade = g.rest ? Math.min(1, g.left / FADE) : 1;
      dummy.position.copy(g.pos);
      dummy.rotation.copy(g.rot);
      dummy.scale.setScalar(g.size * fade);
      dummy.updateMatrix();
      mesh.setMatrixAt(k, dummy.matrix);
      // it glints: a falling shard flashes as it turns, one on the floor now and then catches the light
      const flash = g.rest
        ? Math.max(0, Math.sin(this.t * 1.7 + g.glint) - 0.93) * 14
        : Math.max(0, Math.sin(g.rot.x * 2 + g.rot.y + g.glint)) ** 6 * 2.5;
      tint.setScalar(0.55 + flash);
      mesh.setColorAt(k++, tint);
    }
    mesh.count = k;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  clear(): void {
    this.live.length = 0;
    this.mesh.count = 0;
  }
}
