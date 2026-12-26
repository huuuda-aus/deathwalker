import * as THREE from 'three';
import { mulberry32 } from './util';

/**
 * The mech's skin: gunmetal that has been through countless battles. Three textures painted once from the same random wear (so they agree):
 * the colour (dark blued steel, mottled, with grime and soot, rust in the pits, and bright bare metal where it has been scratched and
 * chipped), the roughness (bare scratches glint, soot and rust are dull) and a bump map (the scratches are grooves, the knocks dents).
 */
export interface Skin { map: THREE.Texture; roughnessMap: THREE.Texture; bumpMap: THREE.Texture }

const SIZE = 512;

export function wornGunmetal(seed = 1993): Skin {
  const rng = mulberry32(seed);
  const canvases = [0, 1, 2].map(() => { const c = document.createElement('canvas'); c.width = c.height = SIZE; return c; });
  const [col, rough, bump] = canvases.map((c) => c.getContext('2d')!);
  const S = SIZE;

  // the base: blued gunmetal, mid roughness, flat
  col.fillStyle = '#3a3f45'; col.fillRect(0, 0, S, S);
  rough.fillStyle = 'rgb(0,120,0)'; rough.fillRect(0, 0, S, S);                // (roughness is read from green)
  bump.fillStyle = '#808080'; bump.fillRect(0, 0, S, S);

  const blob = (g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha: number): void => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, color); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = alpha; g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1;
  };
  // (everything is drawn wrapped, so the texture tiles)
  const wrap = (x: number, y: number, r: number, draw: (x: number, y: number) => void): void => {
    for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) if (x + dx > -r && x + dx < S + r && y + dy > -r && y + dy < S + r) draw(x + dx, y + dy);
  };

  // mottling: the steel is not one even colour (heat, old paint, wear), lighter and darker in broad soft patches
  for (let i = 0; i < 70; i++) {
    const x = rng() * S, y = rng() * S, r = 30 + rng() * 120, light = rng() < 0.5;
    wrap(x, y, r, (px, py) => blob(col, px, py, r, light ? 'rgb(92,99,108)' : 'rgb(24,27,31)', 0.18 + rng() * 0.2));
  }
  // grime and soot: dark, dull patches (soot from the guns and fires, oil and dirt in the corners)
  for (let i = 0; i < 26; i++) {
    const x = rng() * S, y = rng() * S, r = 20 + rng() * 90, soot = rng() < 0.6;
    wrap(x, y, r, (px, py) => {
      blob(col, px, py, r, soot ? 'rgb(12,11,10)' : 'rgb(40,33,24)', 0.35 + rng() * 0.35);
      blob(rough, px, py, r, 'rgb(0,220,0)', 0.6);
    });
  }
  // dents: knocks from shrapnel and rubble, shallow hollows with a darker floor
  for (let i = 0; i < 40; i++) {
    const x = rng() * S, y = rng() * S, r = 4 + rng() * 16;
    wrap(x, y, r, (px, py) => { blob(bump, px, py, r, '#2a2a2a', 0.8); blob(col, px, py, r * 0.8, 'rgb(20,22,25)', 0.3); });
  }
  // rust in the pits: small rough orange-brown specks, in clusters
  for (let c = 0; c < 14; c++) {
    const cx = rng() * S, cy = rng() * S;
    for (let i = 0; i < 18; i++) {
      const x = cx + (rng() - 0.5) * 40, y = cy + (rng() - 0.5) * 40, r = 1 + rng() * 3.5;
      wrap(x, y, r, (px, py) => {
        col.globalAlpha = 0.5 + rng() * 0.4; col.fillStyle = rng() < 0.5 ? '#5a3418' : '#7a4a22'; col.beginPath(); col.arc(px, py, r, 0, Math.PI * 2); col.fill();
        rough.globalAlpha = 0.9; rough.fillStyle = 'rgb(0,235,0)'; rough.beginPath(); rough.arc(px, py, r, 0, Math.PI * 2); rough.fill();
        col.globalAlpha = rough.globalAlpha = 1;
      });
    }
  }
  // scratches: countless thin strokes through to bright bare steel, often in bunches running the same way (a scrape), each a groove
  const scratch = (x: number, y: number, ang: number, len: number, w: number, bright: number): void => {
    const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
    const bend = (rng() - 0.5) * len * 0.15, mx = (x + x2) / 2 - Math.sin(ang) * bend, my = (y + y2) / 2 + Math.cos(ang) * bend;
    wrap(x, y, len + 4, (px, py) => {
      const ox = px - x, oy = py - y;
      const line = (g: CanvasRenderingContext2D, style: string, width: number, alpha: number): void => {
        g.globalAlpha = alpha; g.strokeStyle = style; g.lineWidth = width; g.lineCap = 'round';
        g.beginPath(); g.moveTo(x + ox, y + oy); g.quadraticCurveTo(mx + ox, my + oy, x2 + ox, y2 + oy); g.stroke(); g.globalAlpha = 1;
      };
      const v = Math.round(120 + 90 * bright);
      line(col, `rgb(${v},${v + 4},${v + 10})`, w, 0.35 + 0.5 * bright);
      line(rough, 'rgb(0,45,0)', w + 0.5, 0.8);
      line(bump, '#404040', w + 0.8, 0.7);
    });
  };
  for (let i = 0; i < 900; i++) scratch(rng() * S, rng() * S, rng() * Math.PI * 2, 4 + rng() ** 2 * 60, 0.6 + rng() * 0.8, rng() * 0.7);
  for (let b = 0; b < 30; b++) {                                    // scrapes: a bunch of near-parallel scratches
    const x = rng() * S, y = rng() * S, ang = rng() * Math.PI * 2, len = 25 + rng() * 90, n = 4 + Math.floor(rng() * 10);
    for (let i = 0; i < n; i++) {
      const off = (rng() - 0.5) * 18;
      scratch(x - Math.sin(ang) * off + Math.cos(ang) * rng() * 10, y + Math.cos(ang) * off + Math.sin(ang) * rng() * 10, ang + (rng() - 0.5) * 0.08, len * (0.5 + rng() * 0.5), 0.6 + rng() * 0.9, 0.3 + rng() * 0.7);
    }
  }
  // chips: where a hit took a flake off, an irregular bright patch of bare metal with a dark rim
  for (let i = 0; i < 60; i++) {
    const x = rng() * S, y = rng() * S, r = 2 + rng() * 7;
    const pts = Array.from({ length: 7 }, (_, k) => { const a = (k / 7) * Math.PI * 2, rr = r * (0.5 + rng() * 0.6); return [Math.cos(a) * rr, Math.sin(a) * rr]; });
    wrap(x, y, r + 2, (px, py) => {
      const poly = (g: CanvasRenderingContext2D, k: number): void => { g.beginPath(); pts.forEach(([a, b2], j) => (j ? g.lineTo : g.moveTo).call(g, px + a * k, py + b2 * k)); g.closePath(); };
      col.fillStyle = '#15171a'; poly(col, 1.3); col.fill();
      col.fillStyle = '#a7adb4'; poly(col, 1); col.fill();
      rough.fillStyle = 'rgb(0,55,0)'; poly(rough, 1); rough.fill();
      bump.fillStyle = '#5a5a5a'; poly(bump, 1.1); bump.fill();
    });
  }

  const tex = (c: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: tex(canvases[0], true), roughnessMap: tex(canvases[1], false), bumpMap: tex(canvases[2], false) };
}

/** the colours of the scene's surroundings, as the mech's reflections need them */
export interface Surroundings {
  skyZenith: THREE.Color; skyMid: THREE.Color;
  hemiSky: THREE.Color; hemiGround: THREE.Color; hemiIntensity: number;
  sunColor: THREE.Color; sunIntensity: number; sunOffset: THREE.Vector3;
  groundTint: THREE.Color;
}

/**
 * What the mech's metal reflects: not a fixed studio, but the scene it is in. A small sphere painted with the scene's own sky (zenith to horizon),
 * its ground, and its sun, prefiltered for the shiny and the rough metal alike; re-made whenever the look of the scene changes (a sunset, the
 * dark of the bunker), so the mech glows warm in the desert evening and goes dark and cold underground.
 */
export class Reflections {
  private readonly scene = new THREE.Scene();
  private readonly uniforms = {
    uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uGround: { value: new THREE.Color() },
    uSunColor: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  };
  private readonly pmrem: THREE.PMREMGenerator;
  private target: THREE.WebGLRenderTarget | null = null;
  private last = '';
  private wait = 0;

  constructor(renderer: THREE.WebGLRenderer, private readonly materials: { mat: THREE.MeshStandardMaterial; k: number }[]) {
    this.pmrem = new THREE.PMREMGenerator(renderer);
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, uniforms: this.uniforms,
      vertexShader: /* glsl */ `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith, uHorizon, uGround, uSunColor, uSunDir; varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          vec3 c = d.y > 0.0 ? mix(uHorizon, uZenith, pow(d.y, 0.6)) : mix(uHorizon * 0.5, uGround, pow(-d.y, 0.4));
          float s = max(dot(d, uSunDir), 0.0);
          c += uSunColor * (pow(s, 90.0) * 10.0 + pow(s, 8.0) * 0.5);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }));
    this.scene.add(sphere);
  }

  /** keep up with the look of the scene (re-made only when it has changed, and at most a few times a second while it fades) */
  update(s: Surroundings, dt: number): void {
    this.wait -= dt;
    const u = this.uniforms;
    // the sky as the scene paints it, never darker than its ambient light (the bunker has no sky, only its lamps' spill)
    const amb = s.hemiIntensity * 0.35;
    const atLeast = (out: THREE.Color, sky: THREE.Color, k: number): void => {
      out.setRGB(Math.max(sky.r, s.hemiSky.r * k), Math.max(sky.g, s.hemiSky.g * k), Math.max(sky.b, s.hemiSky.b * k));
    };
    atLeast(u.uZenith.value, s.skyZenith, amb);
    atLeast(u.uHorizon.value, s.skyMid, amb * 0.8);
    u.uGround.value.copy(s.hemiGround).multiply(s.groundTint).multiplyScalar(0.25 + s.hemiIntensity * 0.4);
    u.uSunColor.value.copy(s.sunColor).multiplyScalar(s.sunIntensity * 0.35);
    u.uSunDir.value.copy(s.sunOffset).normalize();
    const key = [u.uZenith.value, u.uHorizon.value, u.uGround.value, u.uSunColor.value].map((c) => c.getHexString()).join() + u.uSunDir.value.toArray().map((v) => v.toFixed(2)).join();
    if (key === this.last || (this.target && this.wait > 0)) return;
    this.last = key;
    this.wait = 0.25;
    const next = this.pmrem.fromScene(this.scene, 0.02, 0.1, 100);
    for (const { mat, k } of this.materials) {
      const first = !mat.envMap;
      mat.envMap = next.texture;
      mat.envMapIntensity = k;
      if (first) mat.needsUpdate = true;
    }
    this.target?.dispose();
    this.target = next;
  }
}
