import * as THREE from 'three';
import type { SurfaceFn } from './fx';
import { sfx } from './sfx';

const MAX_SPARKS = 2400;
/** line segments the arcs may use at once (each arc is ~32 segments, drawn twice for body) */
const MAX_SEGS = 6000;
/** how long a machine keeps shorting out after it blows, and how long its stump then drips sparks (s) */
const SHORT_FOR = 1.8, DRIP_FOR = 4;

interface Spark { pos: THREE.Vector3; vel: THREE.Vector3; life: number; max: number }
interface Arc { a: THREE.Vector3; b: THREE.Vector3; life: number; max: number; regen: number; jag: number; pts: number[]; bright: number }
/** one machine shorting out: the box it filled, where its arcs may jump to, and its clock */
interface Short { box: THREE.Box3; targets: THREE.Vector3[]; t: number; next: number; pops: number[]; power: number; centre: THREE.Vector3 }

const HOT = new THREE.Color(2.2, 2.6, 3.4);      // blue-white, brighter than white (it blooms)
const WARM = new THREE.Color(2.4, 1.3, 0.4);     // an orange spark cooling
const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const side = new THREE.Vector3();
const side2 = new THREE.Vector3();
const col = new THREE.Color();

/** a random point inside a box */
const inBox = (b: THREE.Box3, out: THREE.Vector3): THREE.Vector3 =>
  out.set(THREE.MathUtils.lerp(b.min.x, b.max.x, Math.random()), THREE.MathUtils.lerp(b.min.y, b.max.y, Math.random()), THREE.MathUtils.lerp(b.min.z, b.max.z, Math.random()));

/**
 * Electrical destruction: a machine full of current shorting out. A blinding blue-white flash and a fountain of sparks, then for a second or two
 * it keeps crackling: arcs of lightning jump about inside what is left of it and leap out to anything metal nearby (the railing, the ceiling's
 * beam, its cables), each throwing more sparks; now and then a pop bursts out of it; a hard blue light flickers over everything. Then the stump
 * only drips sparks for a while. The sparks fly, fall, bounce and cool from blue-white to orange; the arcs are re-drawn every few
 * hundredths of a second so they writhe.
 */
export class Electric {
  private readonly sparks: Spark[] = [];
  private readonly arcs: Arc[] = [];
  private readonly shorts: Short[] = [];
  private readonly drips: { box: THREE.Box3; left: number; acc: number }[] = [];
  private readonly points: THREE.Points;
  private readonly lines: THREE.LineSegments;
  private readonly light = new THREE.PointLight(0xa8d4ff, 0, 26, 1.5);
  private readonly flash: THREE.Sprite;
  private flashLevel = 0;
  /** what the sparks land and bounce on */
  surface: SurfaceFn | null = null;

  constructor(scene: THREE.Scene) {
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_SPARKS * 3), 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_SPARKS * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(pg, new THREE.PointsMaterial({
      size: 0.11, map: softDot(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    this.points.frustumCulled = false;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_SEGS * 6), 3).setUsage(THREE.DynamicDrawUsage));
    lg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_SEGS * 6), 3).setUsage(THREE.DynamicDrawUsage));
    this.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 4;
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: softDot(), color: 0xbfe0ff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
    scene.add(this.points, this.lines, this.light, this.flash);
  }

  /**
   * A machine blows: `box` is what it filled (arcs start anywhere in it, so make it the part that is still there), `targets` the metal
   * nearby its arcs can leap to. `power` scales everything (1 = a transformer).
   */
  burst(box: THREE.Box3, targets: THREE.Vector3[], power = 1): void {
    const centre = box.getCenter(new THREE.Vector3());
    const s: Short = { box: box.clone(), targets, t: 0, next: 0, pops: [0.35 + Math.random() * 0.2, 0.8 + Math.random() * 0.3, 1.3 + Math.random() * 0.3], power, centre };
    this.shorts.push(s);
    this.fountain(centre, Math.round(320 * power), 9 * Math.sqrt(power));
    for (let i = 0; i < 6; i++) this.arcFrom(s, true);
    this.flashAt(centre, 1.3 * power);
    sfx.electricBlast(centre);
  }

  /** a damaged machine sparking: a little arc across its face and a spit of sparks */
  crackle(box: THREE.Box3): void {
    const a = inBox(box, new THREE.Vector3()), b = inBox(box, new THREE.Vector3());
    b.lerp(a, 0.4);
    this.arcs.push(this.makeArc(a, b, 0.06 + Math.random() * 0.1, 0.7));
    this.fountain(a, 10 + Math.floor(Math.random() * 14), 3.5);
    this.flashAt(a, 0.25);
    sfx.electricArc(a);
  }

  /** sparks thrown out of `at` every way, mostly up and out */
  private fountain(at: THREE.Vector3, count: number, speed: number): void {
    for (let i = 0; i < count && this.sparks.length < MAX_SPARKS; i++) {
      const a = Math.random() * Math.PI * 2, u = Math.random() * 1.6 - 0.4, s = speed * (0.25 + Math.random() * 0.9);
      const h = Math.sqrt(Math.max(0, 1 - u * u));
      const life = 0.4 + Math.random() * 1.1;
      this.sparks.push({ pos: at.clone(), vel: new THREE.Vector3(Math.cos(a) * h * s, u * s + 1, Math.sin(a) * h * s * 0.8 + 0.5), life, max: life });
    }
  }

  private flashAt(at: THREE.Vector3, level: number): void {
    if (level < this.flashLevel * 0.6) return;
    this.flashLevel = Math.max(this.flashLevel, level);
    this.flash.position.copy(at);
    this.light.position.set(at.x, at.y + 0.5, at.z + 2.5);
  }

  /** a new arc from somewhere in the machine: inside it, out to a piece of metal nearby, or up its torn cables into the dark */
  private arcFrom(s: Short, big = false): void {
    const a = inBox(s.box, new THREE.Vector3());
    const r = Math.random();
    let b: THREE.Vector3;
    if (r < 0.4 || s.targets.length === 0) b = inBox(s.box, new THREE.Vector3());
    else if (r < 0.82) b = s.targets[Math.floor(Math.random() * s.targets.length)].clone().add(tmp.set((Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 0.4, 0));
    else b = new THREE.Vector3(a.x + (Math.random() - 0.5) * 2, s.box.max.y + 2 + Math.random() * 4, a.z + (Math.random() - 0.5));
    const arc = this.makeArc(a, b, (big ? 0.15 : 0.06) + Math.random() * 0.18, big ? 1.4 : 1);
    this.arcs.push(arc);
    // where it strikes, sparks fly
    this.fountain(b, 8 + Math.floor(Math.random() * 18 * s.power), 4);
    if (Math.random() < 0.5) sfx.electricArc(b);
  }

  private makeArc(a: THREE.Vector3, b: THREE.Vector3, life: number, bright: number): Arc {
    const arc: Arc = { a, b, life, max: life, regen: 0, jag: 0.12 + Math.random() * 0.1, pts: [], bright };
    this.shape(arc);
    return arc;
  }

  /** draw the arc anew: a jagged path from a to b (midpoints pushed aside at random, less at each finer step), with a fork or two */
  private shape(arc: Arc): void {
    const pts = arc.pts;
    pts.length = 0;
    const walk = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, off: number, depth: number, fork: boolean): void => {
      if (depth === 0) { pts.push(ax, ay, az, bx, by, bz); return; }
      const dx = bx - ax, dy = by - ay, dz = bz - az;
      // two directions across the line to push the midpoint along
      side.set(-dy, dx, 0);
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
      side.normalize();
      side2.crossVectors(tmp.set(dx, dy, dz), side).normalize();
      const u = (Math.random() - 0.5) * off, v = (Math.random() - 0.5) * off;
      const mx = (ax + bx) / 2 + side.x * u + side2.x * v, my = (ay + by) / 2 + side.y * u + side2.y * v, mz = (az + bz) / 2 + side.z * u + side2.z * v;
      walk(ax, ay, az, mx, my, mz, off * 0.55, depth - 1, fork);
      walk(mx, my, mz, bx, by, bz, off * 0.55, depth - 1, fork);
      if (fork && depth >= 3 && Math.random() < 0.3) {
        const len = Math.hypot(dx, dy, dz) * (0.25 + Math.random() * 0.3);
        tmp2.set((Math.random() - 0.5), (Math.random() - 0.5), (Math.random() - 0.5)).normalize().multiplyScalar(len).add(tmp.set(dx * 0.3, dy * 0.3, dz * 0.3));
        walk(mx, my, mz, mx + tmp2.x, my + tmp2.y, mz + tmp2.z, off * 0.5, depth - 2, false);
      }
    };
    const len = arc.a.distanceTo(arc.b);
    walk(arc.a.x, arc.a.y, arc.a.z, arc.b.x, arc.b.y, arc.b.z, len * arc.jag * 2, len > 3 ? 6 : 5, true);
  }

  update(dt: number): void {
    // the machines still shorting out: more arcs, the pops, the flicker
    let flicker = 0;
    for (let i = this.shorts.length - 1; i >= 0; i--) {
      const s = this.shorts[i];
      s.t += dt;
      if (s.t > SHORT_FOR) {
        this.drips.push({ box: s.box, left: DRIP_FOR, acc: 0 });
        this.shorts.splice(i, 1);
        continue;
      }
      const fade = 1 - s.t / SHORT_FOR;
      s.next -= dt;
      while (s.next <= 0) { s.next += (0.04 + Math.random() * 0.1) / (0.4 + fade); this.arcFrom(s); }
      while (s.pops.length && s.t >= s.pops[0]) {
        s.pops.shift();
        const at = inBox(s.box, new THREE.Vector3());
        this.fountain(at, Math.round(140 * s.power), 7);
        for (let k = 0; k < 3; k++) this.arcFrom(s, true);
        this.flashAt(at, 0.8 * s.power);
        sfx.electricBlast(at);
      }
      flicker = Math.max(flicker, fade * (0.3 + Math.random() * 0.7));
      if (Math.random() < 0.3) this.flashAt(s.centre, fade * 0.5 * Math.random());
    }
    for (let i = this.drips.length - 1; i >= 0; i--) {
      const d = this.drips[i];
      d.left -= dt;
      if (d.left <= 0) { this.drips.splice(i, 1); continue; }
      d.acc += dt * 14 * (d.left / DRIP_FOR);
      while (d.acc >= 1) {
        d.acc -= 1;
        const at = inBox(d.box, tmp);
        at.y = d.box.max.y;
        this.fountain(at, 1 + Math.floor(Math.random() * 3), 1.5);
        if (Math.random() < 0.04) this.crackle(d.box);
      }
    }

    // the light: a hard flash that dies fast, and the shorts' flicker on top
    this.flashLevel *= Math.exp(-dt * 9);
    const level = Math.max(this.flashLevel, flicker);
    this.light.intensity = 180 * level;
    this.flash.scale.setScalar(2 + 7 * this.flashLevel);
    (this.flash.material as THREE.SpriteMaterial).opacity = Math.min(1, this.flashLevel * 0.8);

    // the sparks
    const sp = this.sparks;
    for (let i = sp.length - 1; i >= 0; i--) {
      const p = sp[i];
      p.life -= dt;
      if (p.life <= 0) { sp[i] = sp[sp.length - 1]; sp.pop(); continue; }
      p.vel.y -= 11 * dt;
      p.vel.multiplyScalar(Math.exp(-0.6 * dt));
      p.pos.addScaledVector(p.vel, dt);
      const floor = this.surface ? this.surface(p.pos.x, p.pos.z, p.pos.y) : -Infinity;
      if (p.pos.y < floor + 0.02) { p.pos.y = floor + 0.02; p.vel.y *= -0.35; p.vel.x *= 0.6; p.vel.z *= 0.6; }
    }
    const pp = this.points.geometry.attributes.position as THREE.BufferAttribute, pc = this.points.geometry.attributes.color as THREE.BufferAttribute;
    for (let i = 0; i < sp.length; i++) {
      const p = sp[i], f = p.life / p.max;
      pp.setXYZ(i, p.pos.x, p.pos.y, p.pos.z);
      col.copy(WARM).lerp(HOT, Math.min(1, f * 1.6)).multiplyScalar(Math.min(1, f * 2.5));      // blue-white, cooling to orange, out
      pc.setXYZ(i, col.r, col.g, col.b);
    }
    this.points.geometry.setDrawRange(0, sp.length);
    pp.needsUpdate = pc.needsUpdate = true;

    // the arcs: each writhes (re-drawn every few hundredths of a second) and flickers as it dies; drawn twice, a hair apart, for body
    const lp = this.lines.geometry.attributes.position as THREE.BufferAttribute, lc = this.lines.geometry.attributes.color as THREE.BufferAttribute;
    let v = 0;
    for (let i = this.arcs.length - 1; i >= 0; i--) {
      const a = this.arcs[i];
      a.life -= dt;
      if (a.life <= 0) { this.arcs[i] = this.arcs[this.arcs.length - 1]; this.arcs.pop(); continue; }
      a.regen -= dt;
      if (a.regen <= 0) { a.regen = 0.03 + Math.random() * 0.03; this.shape(a); }
      const k = a.bright * (Math.random() < 0.15 ? 0.25 : 1) * Math.min(1, (a.life / a.max) * 3);
      col.copy(HOT).multiplyScalar(k);
      for (let pass = 0; pass < 2; pass++) {
        const o = pass * 0.025;
        for (let j = 0; j < a.pts.length && v < MAX_SEGS * 2; j += 3, v++) {
          lp.setXYZ(v, a.pts[j] + o, a.pts[j + 1] + o, a.pts[j + 2]);
          lc.setXYZ(v, col.r * (pass ? 0.5 : 1), col.g * (pass ? 0.6 : 1), col.b * (pass ? 0.9 : 1));
        }
      }
    }
    this.lines.geometry.setDrawRange(0, v);
    lp.needsUpdate = lc.needsUpdate = true;
  }

  clear(): void {
    this.sparks.length = this.arcs.length = this.shorts.length = this.drips.length = 0;
    this.flashLevel = 0;
  }
}

let dot: THREE.CanvasTexture | null = null;
/** a soft round dot (sparks, the flash) */
function softDot(): THREE.CanvasTexture {
  if (dot) return dot;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.35, 'rgba(255,255,255,0.6)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 32, 32);
  return (dot = new THREE.CanvasTexture(c));
}
