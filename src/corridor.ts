import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DOOR_H, DOOR_W, PORTAL_D } from './blastDoor';
import type { Cavern } from './terrain';
import { Scenery, type SceneryEnv } from './scenery';
import { mulberry32 } from './util';

/** how far into the dune the first hall runs, and the spacing of its fittings (world units) */
export const CORRIDOR_LENGTH = 132;
const RIB_EVERY = 11, BULKHEAD_EVERY = 44;
/**
 * The hall's only lights: strip lights, `length` long along the hall (1 unit is about 6 m, by the soldiers), hung `hang` below the ceiling on two
 * rods, one every `step`, between the ribs and alternately either side of the middle (`zs`, from the middle).
 */
export const LAMP = { length: 2, step: 5.5, hang: 2.2, zs: [2.4, -2.6] };
/**
 * The lit strip lights near the camera carry a real light, a spot shining down: enough of them that every lamp whose pool of light can reach the
 * screen is lit (half the view, ~12, plus a pool's reach, ~10: about 22 either side), fading out over the last few units so none pops on or off.
 * The nearest throws shadows.
 */
const LAMP_LIGHTS = 8;
const LAMP_REACH = { full: 17, none: 23 };
/**
 * Emergency lighting: a red rotating siren on every column at the floor's edge, behind the mech. Once no strip light within `dark` of it still
 * burns it spins up (over about `rise` seconds) and its beam sweeps round, lighting the dark stretch red. The nearest few that are on carry a real light.
 */
const SIREN = { dark: 6.5, rise: 0.8, spin: 4.2, lights: 3 };
/**
 * Behind the hall there is no wall: past the far edge of its floor a cavern opens, black and deep. `bulkhead` is how much of the hall next to the
 * doors still has a wall (it hides the dune's flank), `depth` how far back the cavern goes, `pit` how far below the floor its bottom lies, `roof`
 * how high over the floor its roof is.
 */
export const CAVERN = { bulkhead: 6, depth: 42, pit: 14, roof: 20 };

/** the cavern behind a hall whose doors are at doorX, middle at zc, floor at floorY (the ground needs it before the hall is built) */
export function cavernBehind(doorX: number, zc: number, floorY: number): Cavern {
  const x0 = doorX - PORTAL_D;
  const zf = zc - DOOR_W / 2;
  return { x0: x0 - CAVERN.bulkhead, x1: x0 - CORRIDOR_LENGTH, zNear: zf - 0.3, zFar: zf - CAVERN.depth, y: floorY - CAVERN.pit };
}

const mat = (color: number, rough = 0.85, metal = 0.2, emissive = 0x000000, ei = 1): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, emissive, emissiveIntensity: ei });

/** boxes collected per material and merged, so a hall of hundreds of fittings is a handful of draw calls */
class Batch {
  private readonly parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  box(m: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number): void {
    this.add(m, new THREE.BoxGeometry(w, h, d).translate(x, y, z));
  }
  /** a pipe along x */
  pipe(m: THREE.Material, r: number, x0: number, x1: number, y: number, z: number): void {
    this.add(m, new THREE.CylinderGeometry(r, r, Math.abs(x1 - x0), 10).rotateZ(Math.PI / 2).translate((x0 + x1) / 2, y, z));
  }
  geo(m: THREE.Material, g: THREE.BufferGeometry): void { this.add(m, g); }
  private add(m: THREE.Material, g: THREE.BufferGeometry): void {
    const list = this.parts.get(m) ?? [];
    list.push(g);
    this.parts.set(m, list);
  }
  /** @param cast the pieces throw shadows (the lamps' and the sirens' lights sweep the shadows of railings, columns and rods across the hall) */
  build(into: THREE.Group, cast = false): void {
    for (const [m, list] of this.parts) {
      const merged = mergeGeometries(list.map((g) => g.toNonIndexed()), false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, m);
      mesh.receiveShadow = true;
      mesh.castShadow = cast;
      into.add(mesh);
    }
  }
}

/**
 * The first hall behind the blast doors: a long concrete and steel corridor cut into the dune, as wide as the doors and as high, seen from the
 * front with its camera-side wall cut away like a stage set (a heavy fascia hides what is above the ceiling). Ribs and bulkhead beams march down it,
 * pipes and cable trays run along the ceiling, lamps hang between the ribs, and at the far end a second set of doors is shut. Everything is built
 * in world coordinates, floor at `floorY`, and a few real lights follow the camera from lamp to lamp.
 */
/** a strip light: where it hangs, its glass (the glowing panel, hidden once it is shot out), the box a bullet meets, whether it still burns */
interface Lamp {
  x: number; z: number; glass: THREE.Object3D; box: THREE.Box3; alive: boolean;
  /** while the power stutters: how bright it is now (1 on, ~0.3 dim, 0 out) and how long until that changes */
  flick: number; flickIn: number;
}
/** how long the lights stutter after an electrical machine blows (s), and the last part of it, when they steady again */
const FLICKER = { min: 2, extra: 1, settle: 0.6 };
/** an emergency siren: where it is, how far spun up it is (0 off .. 1), where its beam points, its dome and the flash it throws at the camera */
interface Siren { x: number; pos: THREE.Vector3; level: number; angle: number; dome: THREE.MeshStandardMaterial; flare: THREE.Sprite }

/** what an electrical machine leaves to short out: the box its arcs start in, the metal they leap to, how big it is */
export interface Short { box: THREE.Box3; targets: THREE.Vector3[]; power: number }

export class Corridor {
  readonly group = new THREE.Group();
  /** x of the mouth (just inside the portal) and of the end wall; z of the middle; the hall's floor and ceiling height */
  readonly x0: number;
  readonly x1: number;
  readonly floorY: number;
  /** the strip lights' real lights, and the sirens' */
  private readonly spots: THREE.SpotLight[] = [];
  private readonly sirenLights: THREE.SpotLight[] = [];
  private readonly lamps: Lamp[] = [];
  private readonly sirens: Siren[] = [];
  /** a lamp burst: where (world), and which way the glass flies (the bullet's or the blast's direction); `tube`: a long panel */
  onShatter: ((at: THREE.Vector3, dir: THREE.Vector3, tube: boolean) => void) | null = null;
  private t = 0;
  /** how much longer the lights stutter (an electrical machine has just blown) */
  private flickerT = 0;
  /** the solid things hanging from the ceiling (girders, pipes, ribs, beams): what a bullet at the ceiling actually meets */
  private readonly ceilBoxes: THREE.Box3[] = [];
  private readonly tmpHit = new THREE.Vector3();

  /** free-standing things in the hall a bullet stops at (the columns under the ribs) */
  private readonly solidBoxes: THREE.Box3[] = [];
  /** the machines standing in the cavern: big, far, and they can be shot to pieces */
  readonly machines: Scenery[] = [];
  /** told when a machine is destroyed: where, and how big a blast it makes (radius, particle scale) */
  onMachineDestroyed: ((at: THREE.Vector3, radius: number, scale: number, short: Short | null) => void) | null = null;
  /** a fragment of a destroyed machine thrown out over the hall's floor: where it starts, its colour, how big, how fast */
  onMachineChunk: ((at: THREE.Vector3, color: number, size: number, vel: THREE.Vector3) => void) | null = null;
  /** a damaged electrical machine sparks now and then: where (the box its body fills) */
  onMachineSparking: ((body: THREE.Box3) => void) | null = null;
  /** the electrical machines (transformers, computers): what is left of each when it blows (its plinth's top) and where its arcs can leap */
  private readonly electric = new Map<Scenery, { body: THREE.Box3; short: Short }>();
  readonly cavern: Cavern;
  /** x where the wall by the doors ends and the cavern opens */
  private readonly xo: number;

  private readonly zc: number;

  constructor(scene: THREE.Scene, doorX: number, zc: number, floorY: number, env: SceneryEnv) {
    this.zc = zc;
    this.x0 = doorX - PORTAL_D;
    this.x1 = this.x0 - CORRIDOR_LENGTH;
    this.floorY = floorY;
    this.cavern = cavernBehind(doorX, zc, floorY);
    this.xo = this.cavern.x0;
    const { x0, x1, xo } = this;
    const hw = DOOR_W / 2, H = DOOR_H, zf = zc - hw, zn = zc + hw;           // far wall z, near (open) edge z
    const len = x0 - x1, mid = (x0 + x1) / 2;
    const y = floorY;

    const concrete = mat(0x6d7370, 0.95, 0.05, 0x14181a);
    const concreteDark = mat(0x4b514f, 0.95, 0.05, 0x0c0f10);
    const steel = mat(0x59616a, 0.5, 0.65, 0x101215);
    const steelDark = mat(0x2c3238, 0.55, 0.6);
    const floorMat = mat(0x373b3e, 0.7, 0.4);
    const grating = mat(0x23272a, 0.6, 0.5);
    const yellow = mat(0xc9a21a, 0.7, 0.1, 0x3a2e00);
    const lampMat = mat(0xdfeeff, 0.4, 0, 0xcfe4ff, 3.2);
    const redLamp = mat(0xff3020, 0.5, 0, 0xff2010, 2.4);
    const pipeMat = mat(0x7d4f33, 0.6, 0.5, 0x1a0d06);
    const pipeGrey = mat(0x8a929a, 0.45, 0.7, 0x15181b);
    const trayMat = mat(0x3a4046, 0.6, 0.6);

    const b = new Batch();
    const cast = new Batch();          // (the fittings that throw shadows: columns, railing, lamp housings and rods, siren brackets)
    const hang = (w: number, h: number, d: number, x: number, yy: number, zz: number): void => {
      this.ceilBoxes.push(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, yy, zz), new THREE.Vector3(w, h, d)));
    };
    // floor: a steel plate floor with seams, a yellow walking line either side of the middle, and a grating gutter under the far wall
    b.box(floorMat, len, 0.6, DOOR_W + 1, mid, y - 0.3, zc + 0.5);
    for (let x = x0 - 5; x > x1; x -= 5.5) b.box(grating, 0.07, 0.02, DOOR_W, x, y + 0.012, zc);
    for (const dz of [-2.3, 2.3]) b.box(yellow, len, 0.02, 0.18, mid, y + 0.015, zc + dz);
    b.box(grating, len, 0.03, 1.2, mid, y + 0.02, zf + 1.4);
    // the lip of the floor toward the camera, and a hazard-yellow kerb
    b.box(steelDark, len, 0.5, 0.5, mid, y - 0.1, zn + 0.45);
    b.box(yellow, len, 0.06, 0.25, mid, y + 0.17, zn + 0.45);

    // ceiling slab, the long girders under it, and the fascia above it that hides the sky
    b.box(concreteDark, len, 0.9, DOOR_W + 2, mid, y + H + 0.45, zc);
    for (const dz of [-6.5, 0, 6.5]) { b.box(steel, len, 0.5, 0.7, mid, y + H - 0.25, zc + dz); hang(len, 0.5, 0.7, mid, y + H - 0.25, zc + dz); }
    b.box(concrete, len, 3.2, 1.0, mid, y + H + 2.5, zn + 0.6);
    b.box(yellow, len, 0.3, 0.1, mid, y + H + 1.1, zn + 0.05);
    for (let x = x0 - 3; x > x1; x -= 8) b.box(concreteDark, 0.35, 3.2, 1.1, x, y + H + 2.5, zn + 0.6);   // buttress lines on the fascia

    // the far wall stands only by the doors (it hides the dune's flank): a heavy bulkhead, and beyond it the floor ends at a railing over the dark
    const bl = x0 - xo, bm = (x0 + xo) / 2;
    b.box(concrete, bl + 0.6, H + 1, 1.4, bm, y + (H + 1) / 2, zf - 0.7);
    b.box(concreteDark, bl + 0.6, 1.6, 0.25, bm, y + 0.8, zf + 0.05);
    b.box(yellow, bl, 0.14, 0.05, bm, y + 1.7, zf + 0.2);
    b.box(steelDark, 2.2, 1.0, 0.12, bm, y + 3.1, zf + 0.1);                     // a vent
    for (let k = 0; k < 4; k++) b.box(grating, 1.9, 0.07, 0.05, bm, y + 2.75 + k * 0.25, zf + 0.18);
    b.box(concreteDark, 1.4, H + 1, 1.8, xo - 0.1, y + (H + 1) / 2, zf - 0.3);     // the wall's end, squared off
    for (let k = 0; k < 6; k++) b.box(k % 2 ? yellow : steelDark, 0.06, 0.6, 1.82, xo - 0.82, y + 0.3 + k * 0.6, zf - 0.3);
    // the pipe run and the cable tray leave the wall and run on along the ceiling's back edge
    b.pipe(pipeMat, 0.34, x0, x1, y + H - 0.5, zf + 0.3);
    b.pipe(pipeGrey, 0.22, x0, x1, y + H - 1.05, zf + 0.25);
    hang(len, 1.4, 0.7, mid, y + H - 0.75, zf + 0.3);
    // the edge of the floor: a steel kerb with hazard stripes, a railing, and nothing beyond it
    const cl = xo - x1, cm = (xo + x1) / 2;
    b.box(steelDark, cl, 0.9, 0.4, cm, y - 0.3, zf + 0.15);
    b.box(yellow, cl, 0.03, 0.3, cm, y + 0.015, zf + 0.25);
    for (let x = xo - 0.6; x > x1; x -= 1.6) b.box(steelDark, 0.4, 0.035, 0.31, x, y + 0.03, zf + 0.25);
    for (let x = xo - 1; x > x1; x -= 2.75) cast.box(steel, 0.08, 1.15, 0.08, x, y + 0.575, zf + 0.25);
    cast.box(steel, cl, 0.07, 0.07, cm, y + 1.15, zf + 0.25);
    cast.box(steel, cl, 0.05, 0.05, cm, y + 0.6, zf + 0.25);
    // and the ceiling's back edge: a deep steel beam (it carries the ribs' far ends)
    b.box(steel, len, 1.1, 0.5, mid, y + H - 0.55, zf - 0.2);
    hang(len, 1.1, 0.5, mid, y + H - 0.55, zf - 0.2);
    b.box(yellow, len, 0.2, 0.52, mid, y + H - 1.2, zf - 0.2);

    // ceiling: pipes and trays along it, and the ribs across it every so often
    b.pipe(pipeMat, 0.3, x0, x1, y + H - 0.85, zc + 4.3); hang(len, 0.6, 0.6, mid, y + H - 0.85, zc + 4.3);
    b.pipe(pipeGrey, 0.2, x0, x1, y + H - 0.8, zc + 3.4); hang(len, 0.4, 0.4, mid, y + H - 0.8, zc + 3.4);
    b.pipe(pipeGrey, 0.24, x0, x1, y + H - 0.9, zc - 4.6); hang(len, 0.48, 0.48, mid, y + H - 0.9, zc - 4.6);
    b.box(trayMat, len, 0.12, 1.1, mid, y + H - 0.7, zc - 7.6); hang(len, 0.12, 1.1, mid, y + H - 0.7, zc - 7.6);
    for (let x = x0 - RIB_EVERY / 2; x > x1; x -= RIB_EVERY) {
      b.box(steel, 0.7, 0.85, DOOR_W, x, y + H - 0.42, zc);                          // a rib across the ceiling
      hang(0.7, 0.85, DOOR_W, x, y + H - 0.42, zc);
      cast.box(steel, 0.85, H, 0.8, x, y + H / 2, zf + 0.5);                            // and the column it stands on, at the edge of the floor
      cast.box(yellow, 0.88, 0.5, 0.82, x, y + 0.45, zf + 0.5);
      this.solidBoxes.push(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, y + H / 2, zf + 0.5), new THREE.Vector3(0.85, H, 0.8)));
    }
    // heavy bulkhead beams (the ceiling steps down, hazard-striped) every so often
    for (let x = x0 - BULKHEAD_EVERY; x > x1; x -= BULKHEAD_EVERY) {
      b.box(steel, 1.6, 1.6, DOOR_W, x, y + H - 0.8, zc);
      hang(1.6, 1.6, DOOR_W, x, y + H - 0.8, zc);
      b.box(yellow, 1.62, 0.28, DOOR_W, x, y + H - 1.7, zc);
      b.box(redLamp, 0.2, 0.3, 0.6, x + 0.85, y + H - 1.2, zc + 2.5);
      b.box(redLamp, 0.2, 0.3, 0.6, x + 0.85, y + H - 1.2, zc - 2.5);
    }
    // the strip lights, on their rods, between the ribs
    const diffuser = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 2.9, 3.4), toneMapped: false, fog: false });
    const haloMat = new THREE.MeshBasicMaterial({ map: rectGlow(), color: 0xbcd8ff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const L = LAMP.length, ly = y + H - LAMP.hang;
    let li = 0;
    for (let x = x0 - LAMP.step / 2; x > x1 + 2; x -= LAMP.step) {
      const z = zc + LAMP.zs[li++ % LAMP.zs.length];
      cast.box(steelDark, L + 0.12, 0.16, 0.4, x, ly + 0.08, z);                       // the housing
      cast.box(steel, L + 0.16, 0.04, 0.44, x, ly + 0.17, z);
      for (const s of [-1, 1]) cast.box(steelDark, 0.05, LAMP.hang - 0.15, 0.05, x + s * L * 0.36, ly + 0.16 + (LAMP.hang - 0.15) / 2, z);   // its rods
      // the glass: a panel (its sides glow softly) with a bright diffuser across its bottom (it blooms), and a soft halo of light under it
      const glass = new THREE.Group();
      glass.position.set(x, ly - 0.02, z);
      const panel = new THREE.Mesh(new THREE.BoxGeometry(L, 0.05, 0.3), lampMat);
      const bottom = new THREE.Mesh(new THREE.PlaneGeometry(L - 0.04, 0.26).rotateX(Math.PI / 2), diffuser);
      bottom.position.y = -0.027;
      const halo = new THREE.Mesh(new THREE.PlaneGeometry(L + 1.1, 1.1).rotateX(Math.PI / 2), haloMat);
      halo.position.y = -0.04;
      halo.renderOrder = 3;
      glass.add(panel, bottom, halo);
      this.group.add(glass);
      this.lamps.push({ x, z, glass, alive: true, flick: 1, flickIn: 0, box: new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, ly + 0.06, z), new THREE.Vector3(L + 0.2, 0.3, 0.5)) });
    }
    // the emergency sirens: a red dome on a bracket on each column, facing the hall
    for (let x = x0 - RIB_EVERY / 2; x > x1; x -= RIB_EVERY) {
      const pos = new THREE.Vector3(x, y + H - 2.6, zf + 1.15);
      cast.box(steelDark, 0.3, 0.12, 0.42, x, pos.y - 0.2, zf + 1.0);
      const dome = mat(0x5a0a06, 0.35, 0.1, 0xff2010, 0.15);
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.17, 0.3, 12), dome);
      m.position.copy(pos);
      this.group.add(m);
      const flare = glow(0xff2a14, 3.5, 0, pos);
      this.group.add(flare);
      this.sirens.push({ x, pos, level: 0, angle: Math.random() * Math.PI * 2, dome, flare });
    }

    // the far end: a second pair of blast doors, shut, and a warning above them
    const ex = x1 + 1;
    b.box(concrete, 2.0, H + 1, DOOR_W + 2, ex - 0.6, y + (H + 1) / 2, zc);
    b.box(steel, 1.0, H - 0.6, DOOR_W - 3, ex + 0.2, y + (H - 0.6) / 2 + 0.2, zc);
    b.box(steelDark, 0.3, H - 1.4, 0.4, ex + 0.8, y + (H - 1.4) / 2 + 0.3, zc);
    for (const s of [-1, 1]) {
      b.box(yellow, 0.3, H - 0.6, 0.9, ex + 0.75, y + (H - 0.6) / 2 + 0.2, zc + s * (DOOR_W / 2 - 2.6));
      b.box(redLamp, 0.3, 0.5, 0.5, ex + 0.9, y + H - 1.4, zc + s * 3.2);
    }
    for (let i = 0; i < 4; i++) b.box(yellow, 0.2, 0.5, DOOR_W - 3, ex + 0.75, y + 0.8 + i * 1.2, zc);

    b.build(this.group);
    cast.build(this.group, true);
    this.group.traverse((o) => { if (o instanceof THREE.Mesh) o.matrixAutoUpdate = false; });   // (the hall's own fittings never move)
    this.buildCavern(floorY);
    this.placeMachines(env);
    scene.add(this.group);

    for (let i = 0; i < LAMP_LIGHTS; i++) {
      const l = new THREE.SpotLight(0xd6e8ff, 0, 20, 1.19, 0.55, 1.4);    // (a wide cone: the pool on the floor is several units across)
      // every one throws shadows: the nearest (sorted first) sharp, the rest coarser; an unlit one's map is not redrawn (but is drawn once at the
      // start: until a map exists, everything that takes shadows fails to draw)
      l.castShadow = true;
      l.shadow.mapSize.setScalar(i === 0 ? 1024 : 512);
      l.shadow.camera.near = 0.3;
      l.shadow.camera.far = 20;
      l.shadow.bias = -0.0006;
      l.shadow.needsUpdate = true;
      scene.add(l, l.target);
      this.spots.push(l);
    }
    for (let i = 0; i < SIREN.lights; i++) {
      const l = new THREE.SpotLight(0xff2010, 0, 26, 0.55, 0.45, 1.2);
      // its beam throws shadows (the railing posts, the columns, the lamps' rods, the mech sweep round with it); the map is redrawn only while it is on
      l.castShadow = true;
      l.shadow.mapSize.set(512, 512);
      l.shadow.camera.near = 0.25;
      l.shadow.camera.far = 26;
      l.shadow.bias = -0.001;
      l.shadow.autoUpdate = false;
      l.shadow.needsUpdate = true;      // (drawn once at the start all the same: until its map exists, everything that takes shadows fails to draw)
      scene.add(l, l.target);
      this.sirenLights.push(l);
    }
  }

  /**
   * The cavern behind the hall: rough rock walls far back in the dark, a pit, a roof, and between them the silhouettes of a plant too big to
   * see whole (columns, gantries, pipe runs, housings) picked out by a few lamps. None of it can be hit: it is the void the aim falls into.
   */
  private buildCavern(floorY: number): void {
    const c = this.cavern;
    const rng = mulberry32(7919);
    const top = floorY + CAVERN.roof, H = top - c.y, D = c.zNear - c.zFar, W = c.x0 - c.x1 + 8, mx = (c.x0 + c.x1) / 2;
    const rock = new THREE.MeshStandardMaterial({ color: 0x2c3034, roughness: 1, metalness: 0, vertexColors: true });
    const add = (g: THREE.BufferGeometry): void => { const m = new THREE.Mesh(g, rock); m.receiveShadow = true; this.group.add(m); };
    add(rockPlane(W, H, 3.5, 1.4, rng).translate(mx, c.y + H / 2, c.zFar));                                           // the back wall
    add(rockPlane(W, D + 2, 3.5, 1.0, rng).rotateX(Math.PI / 2).translate(mx, top, c.zFar + (D + 2) / 2));          // the roof
    add(rockPlane(W, D + 2, 3.5, 0.6, rng).rotateX(-Math.PI / 2).translate(mx, c.y, c.zFar + (D + 2) / 2));         // the bottom of the pit
    add(rockPlane(D + 2, H, 3.5, 1.0, rng).rotateY(-Math.PI / 2).translate(c.x0 + 0.3, c.y + H / 2, c.zFar + (D + 2) / 2));
    add(rockPlane(D + 2, H, 3.5, 1.0, rng).rotateY(Math.PI / 2).translate(c.x1 - 0.3, c.y + H / 2, c.zFar + (D + 2) / 2));

    // the plant in the dark: dark steel, so it stands out only against the lamps behind it
    const iron = mat(0x15191c, 0.8, 0.5);
    const ironLit = mat(0x23292d, 0.7, 0.55);
    const b = new Batch();
    const cols: { x: number; z: number }[] = [];
    for (let x = c.x0 - 9 - rng() * 6; x > c.x1 + 4; x -= 15 + rng() * 8) {
      const z = c.zFar + 8 + rng() * 14, w = 2 + rng() * 1.5;
      cols.push({ x, z });
      b.box(iron, w, H, w, x, c.y + H / 2, z);
      b.box(ironLit, w + 0.4, 0.6, w + 0.4, x, floorY + 9.5, z);                    // a collar where the gantry meets it
    }
    for (let i = 1; i < cols.length; i++) {                                          // a gantry from column to column, and a truss under it
      const a = cols[i - 1], e = cols[i];
      const len = Math.hypot(e.x - a.x, e.z - a.z), ang = Math.atan2(e.z - a.z, e.x - a.x);
      const beam = new THREE.BoxGeometry(len, 0.9, 0.7).rotateY(-ang).translate((a.x + e.x) / 2, floorY + 9.5, (a.z + e.z) / 2);
      b.geo(iron, beam);
      b.geo(iron, new THREE.BoxGeometry(len, 0.25, 0.5).rotateY(-ang).translate((a.x + e.x) / 2, floorY + 7.6, (a.z + e.z) / 2));
    }
    // a catwalk and a big pipe run nearer the hall, and the housings of something huge at the back
    const cw = c.zNear - 9;
    for (let x = c.x0 - 4; x > c.x1 + 3; x -= 9) {
      const l = 6 + rng() * 2.5;
      b.box(ironLit, l, 0.12, 1.3, x - l / 2, floorY + 1.6, cw);
      b.box(iron, l, 0.05, 0.05, x - l / 2, floorY + 2.6, cw + 0.62);
      for (let k = 0; k <= 2; k++) b.box(iron, 0.06, 1.0, 0.06, x - k * l / 2, floorY + 2.1, cw + 0.62);
      b.box(iron, 0.25, CAVERN.pit + 1.6, 0.25, x - l / 2, c.y + (CAVERN.pit + 1.6) / 2, cw);     // its leg down into the pit
    }
    b.pipe(ironLit, 0.9, c.x0, c.x1, floorY + 4.2, c.zNear - 16);
    b.pipe(iron, 0.55, c.x0, c.x1, floorY + 5.6, c.zNear - 17);
    for (let x = c.x0 - 14; x > c.x1; x -= 30 + rng() * 12) {
      const w = 7 + rng() * 6, h = 8 + rng() * 8;
      b.box(iron, w, h + CAVERN.pit, 6, x, c.y + (h + CAVERN.pit) / 2, c.zFar + 4);
      b.box(ironLit, w * 0.7, 0.5, 6.2, x, floorY + h * 0.6, c.zFar + 4);
    }
    b.build(this.group);

    // the lamps: warm ones on the columns, red warning lights on the gantry, and cold floodlights washing the back wall
    const warm = mat(0xffc070, 0.4, 0, 0xffa040, 4);
    for (const col of cols) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.3, 0.4), warm);
      lamp.position.set(col.x, floorY + 6 + rng() * 2, col.z + 1.6);
      this.group.add(lamp, glow(0xffa040, 5, 0.4, lamp.position));
    }
    for (let i = 0; i < cols.length; i += 2) {
      const red = mat(0xff3020, 0.5, 0, 0xff2010, 3);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), red);
      lamp.position.set(cols[i].x, floorY + 10.2, cols[i].z + 1.3);
      const g = glow(0xff3020, 3, 0.5, lamp.position);
      this.group.add(lamp, g);
      this.blinkers.push({ mat: red, glow: g.material as THREE.SpriteMaterial, phase: rng() * Math.PI * 2 });
    }
    for (let x = c.x0 - 10; x > c.x1; x -= 22 + rng() * 10) {
      const at = new THREE.Vector3(x, floorY + 2 + rng() * 6, c.zFar + 1.5);
      this.group.add(glow(rng() < 0.6 ? 0x6f94b8 : 0xc89050, 16 + rng() * 8, 0.16, at));
    }
  }
  private readonly blinkers: { mat: THREE.MeshStandardMaterial; glow: THREE.SpriteMaterial; phase: number }[] = [];

  /** the machines in the cavern, near enough to the hall to make out and to shoot: fuel tanks, transformers, banks of computers */
  private placeMachines(env: SceneryEnv): void {
    const c = this.cavern, xo = this.xo;
    const plan: [Make, number, number][] = [[tank, 16, -6], [transformer, 42, -8], [computers, 66, -5.5], [tank, 90, -9], [transformer, 114, -6.5]];
    for (const [make, dx, dz] of plan) {
      const x = xo - dx, z = c.zNear + dz + 0.3;
      if (x < c.x1 + 4) continue;
      const { machine, blast } = make(x, z, c.y, env);
      const halo = glow(0xffc890, 7, 0.22, new THREE.Vector3(x, this.floorY + 3, z + 2.5));      // a floodlight on it
      this.group.add(machine.group, halo);
      if (machine.kind !== 'tank') {
        // it shorts out: arcs from the top of its plinth (all that is left), leaping to the railing and the ceiling's beam nearest it
        const b = machine.bounds, y = this.floorY, zf = this.zc - DOOR_W / 2;
        const body = new THREE.Box3(new THREE.Vector3(b.min.x + 0.3, y + 0.6, b.min.z + 0.2), new THREE.Vector3(b.max.x - 0.3, b.max.y, b.max.z - 0.2));
        const stump = new THREE.Box3(new THREE.Vector3(b.min.x + 0.2, y + 0.45, b.min.z + 0.2), new THREE.Vector3(b.max.x - 0.2, y + 1.6, b.max.z - 0.2));
        const targets: THREE.Vector3[] = [];
        for (let k = -2; k <= 2; k++) {
          targets.push(new THREE.Vector3(x + k * 2.2, y + 1.15, zf + 0.25));             // the railing
          if (k % 2 === 0) targets.push(new THREE.Vector3(x + k * 2.5, y + DOOR_H - 1.1, zf - 0.2));    // the ceiling's back beam
        }
        this.electric.set(machine, { body, short: { box: stump, targets, power: blast.scale } });
      }
      const colors = machine.kind === 'tank' ? [0x7d8679, 0x2c3238, 0xc9a21a, 0x5a6158] : machine.kind === 'transformer' ? [0x4a5a4c, 0x2c3238, 0x8a6a52, 0x3a463c] : [0x30363c, 0x2c3238, 0x1c2024, 0x454c53];
      machine.onBreak = (at) => {
        halo.removeFromParent();
        if (machine.kind !== 'tank') this.flickerT = FLICKER.min + Math.random() * FLICKER.extra;      // the surge: every light in the hall stutters
        this.scatter(machine, colors);
        this.onMachineDestroyed?.(at.setY(Math.max(at.y, this.floorY + 3)), blast.radius, blast.scale, this.electric.get(machine)?.short ?? null);
      };
      this.machines.push(machine);
    }
  }

  /**
   * A destroyed machine throws out a spray of small fragments toward the camera: up out of the cavern, over the railing, and down onto the
   * hall's floor where the mech walks, to lie there as rubble. (Its big parts tumble back into the pit.)
   */
  private scatter(m: Scenery, colors: number[]): void {
    if (!this.onMachineChunk) return;
    const b = m.bounds, zf = this.zc - DOOR_W / 2;
    const n = 45 + Math.floor(Math.random() * 30);
    for (let i = 0; i < n; i++) {
      const p = this.tmpHit.set(THREE.MathUtils.lerp(b.min.x, b.max.x, Math.random()), this.floorY + 0.8 + Math.random() * Math.max(0.5, b.max.y - this.floorY - 1), THREE.MathUtils.lerp(b.min.z, b.max.z, Math.random()));
      const size = 0.06 + Math.random() ** 2 * 0.2;
      // where it lands: somewhere on the floor from just inside the railing to the near side of the mech's lane, spread along the hall
      const tx = p.x + (Math.random() - 0.5) * 10, tz = zf + 1 + Math.random() * (4.5 - zf - 1), ty = this.floorY + size / 2;
      const T = 0.8 + Math.random() * 0.9;                     // seconds in the air (rubble falls at 8 units/s²)
      const vel = new THREE.Vector3((tx - p.x) / T, (ty - p.y + 4 * T * T) / T, (tz - p.z) / T);
      this.onMachineChunk(p, colors[i % colors.length], size, vel);
    }
  }

  /**
   * where a ray meets the hall's shell (the ceiling, the end doors, the columns, the bit of wall by the doors): distance, point in `out`, or Infinity.
   * The band over the open front and the cavern behind are not in it: there the aim falls through to the void.
   */
  raycastShell(ray: THREE.Ray, out: THREE.Vector3): number {
    const o = ray.origin, d = ray.direction;
    const zf = this.zc - DOOR_W / 2 + 0.1, zn = this.zc + DOOR_W / 2, top = this.floorY + DOOR_H, endX = this.x1 + 1.3;
    let best = Infinity;
    const tryT = (t: number, x0 = this.x0): void => {
      if (!(t > 0) || t >= best) return;
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      if (x > x0 || x < this.x1 || y < this.floorY - 0.01 || y > top + 0.01 || z < zf - 0.01 || z > zn) return;
      best = t; out.set(x, y, z);
    };
    if (d.z < 0) {                                           // the wall by the doors (the rest of the back is open)
      const t = (zf - o.z) / d.z, x = o.x + d.x * t;
      if (x >= this.xo - 0.8) tryT(t);
    }
    if (d.y > 0) tryT((top - o.y) / d.y);                    // the ceiling, as deep as the floor below it
    if (d.x < 0) tryT((endX - o.x) / d.x);                   // the end doors
    // what hangs from the ceiling is in the way of the slab itself
    if (d.y > 0) for (const bx of this.ceilBoxes) this.tryBox(ray, bx, zf - 0.6, zn, (t) => { if (t < best) { best = t; out.copy(this.tmpHit); } });
    for (const bx of this.solidBoxes) this.tryBox(ray, bx, zf - 0.6, zn, (t) => { if (t < best) { best = t; out.copy(this.tmpHit); } });
    return best;
  }

  /** a ray against one box of the hall (the hit in tmpHit), kept only inside the hall */
  private tryBox(ray: THREE.Ray, bx: THREE.Box3, zMin: number, zMax: number, take: (t: number) => void): void {
    if (!ray.intersectBox(bx, this.tmpHit)) return;
    const h = this.tmpHit;
    if (h.x <= this.x0 && h.x >= this.x1 && h.z >= zMin && h.z <= zMax) take(h.distanceTo(ray.origin));
  }

  /** the hall's floor height at (x, z), or undefined off its floor (outside, or over the cavern's pit) */
  floorAt(x: number, z: number): number | undefined {
    return this.inside(x) && z >= this.zc - DOOR_W / 2 - 0.05 && z <= this.zc + DOOR_W / 2 + 1 ? this.floorY : undefined;
  }

  /** (x, z) is over the cavern: past the far edge of the floor, where there is nothing to hit but what stands in it */
  overPit(x: number, z: number): boolean {
    const c = this.cavern;
    return x < c.x0 + 0.5 && x > c.x1 - 1 && z < this.zc - DOOR_W / 2 - 0.05;
  }

  /** where a ray meets a strip light (lit or dark): distance, point in `out`, or Infinity */
  raycast(ray: THREE.Ray, out: THREE.Vector3): number {
    let best = Infinity;
    this.hitLamp_ = null;
    for (const l of this.lamps) {
      if (!ray.intersectBox(l.box, this.tmpHit)) continue;
      const d = this.tmpHit.distanceTo(ray.origin);
      if (d < best) { best = d; out.copy(this.tmpHit); this.hitLamp_ = l; }
    }
    return best;
  }
  private hitLamp_: Lamp | null = null;

  /** A bullet flying along `dir` hits the strip light the last ray met: a lit one bursts ('shatter'), a dark one only rings ('clang'). */
  hitLamp(dir: THREE.Vector3): 'shatter' | 'clang' | null {
    const l = this.hitLamp_;
    if (!l) return null;
    if (!l.alive) return 'clang';
    this.kill(l, dir);
    return 'shatter';
  }

  /** a blast at `at`: every lit tube within `radius` goes out, and the machines in reach take their punishment */
  blast(at: THREE.Vector3, radius: number): THREE.Vector3[] {
    const gone: THREE.Vector3[] = [];
    for (const l of this.lamps) {
      if (!l.alive) continue;
      const p = l.glass.position;
      if (p.distanceTo(at) < radius + 1.5) gone.push(this.kill(l, p.clone().sub(at).normalize()));
    }
    for (const m of this.machines) {
      if (m.gone) continue;
      const d = m.distanceTo(at);
      if (d <= radius) m.damage(120 * (1 - d / radius), at);
    }
    return gone;
  }

  /** Nearest machine along a ray (distance, point in `out`), and which one in `hitMachine`. */
  raycastMachines(ray: THREE.Ray, out: THREE.Vector3): number {
    let best = Infinity;
    this.hitMachine = null;
    for (const m of this.machines) {
      const t = m.raycast(ray, this.tmpHit);
      if (t < best) { best = t; out.copy(this.tmpHit); this.hitMachine = m; }
    }
    return best;
  }
  hitMachine: Scenery | null = null;

  /** A strip light bursts: its glass is gone (the housing stays, dark) and its light goes out. Returns where it was. */
  private kill(l: Lamp, dir: THREE.Vector3): THREE.Vector3 {
    l.alive = false;
    l.glass.visible = false;
    this.onShatter?.(l.glass.position, dir, true);
    return l.glass.position;
  }

  /**
   * The power stutters after an electrical machine blows: each lamp on its own goes out, dims, comes back, every few hundredths of a second,
   * mostly out at first and steadier toward the end; then they are all on again.
   */
  private flicker(dt: number): void {
    if (this.flickerT <= 0) return;
    this.flickerT -= dt;
    const done = this.flickerT <= 0, settling = this.flickerT < FLICKER.settle;
    for (const l of this.lamps) {
      if (!l.alive) continue;
      if (done) { l.flick = 1; l.glass.visible = true; continue; }
      l.flickIn -= dt;
      if (l.flickIn > 0) continue;
      const r = Math.random(), on = settling ? 0.75 : 0.4;
      l.flick = r < on ? 1 : r < on + 0.3 ? 0.3 : 0;
      l.flickIn = 0.03 + Math.random() * (l.flick === 0 ? 0.18 : 0.1);
      l.glass.visible = l.flick > 0;
    }
  }

  /** x is inside the hall (past the doors, short of the end wall) */
  inside(x: number): boolean { return x < this.x0 + 0.5 && x > this.x1; }

  /** where the mech stops: the end doors */
  get stopX(): number { return this.x1 + 8; }

  /** the hall's lights go to the lamps nearest the camera; `power` fades them with the look of the scene (0 outdoors) */
  update(camX: number, power: number, dt = 0): void {
    this.t += dt;
    for (const b of this.blinkers) {
      const on = Math.sin(this.t * 3 + b.phase) > 0.2 ? 1 : 0.08;
      b.mat.emissiveIntensity = 3 * on;
      b.glow.opacity = 0.5 * on;
    }
    // a badly shot-up electrical machine sparks and crackles, the more the worse it is
    for (const [m, e] of this.electric) {
      if (m.gone || m.health > 0.65) continue;
      if (Math.random() < dt * (0.8 + 5 * (0.65 - m.health))) this.onMachineSparking?.(e.body);
    }
    this.flicker(dt);
    // the strip lights' real lights: on the lit ones nearest the camera, straight down from the glass
    const lit = this.lamps.filter((l) => l.alive).sort((a, b) => Math.abs(a.x - camX) - Math.abs(b.x - camX)).slice(0, LAMP_LIGHTS);
    this.spots.forEach((s, i) => {
      const l = lit[i];
      s.shadow.autoUpdate = !!l && power > 0;
      if (!l) { s.intensity = 0; return; }
      s.position.set(l.x, l.glass.position.y - 0.05, l.z);
      s.target.position.set(l.x, l.glass.position.y - 5, l.z);
      s.target.updateMatrixWorld();
      s.intensity = 150 * power * l.flick * (1 - THREE.MathUtils.smoothstep(Math.abs(l.x - camX), LAMP_REACH.full, LAMP_REACH.none));
    });
    // the sirens: each spins up once the lamps around it are all out, its beam sweeping round; it flares when the beam faces the camera
    for (const s of this.sirens) {
      const dark = !this.lamps.some((l) => l.alive && Math.abs(l.x - s.x) < SIREN.dark);
      s.level = THREE.MathUtils.clamp(s.level + (dark ? dt / SIREN.rise : -dt * 3), 0, 1);
      s.angle += SIREN.spin * dt * s.level;
      const facing = Math.max(0, Math.sin(s.angle)) ** 6;     // (sin: toward +z, the camera)
      const on = s.level * power;
      s.dome.emissiveIntensity = 0.15 + on * (1.2 + 3 * facing);
      (s.flare.material as THREE.SpriteMaterial).opacity = on * (0.15 + 0.85 * facing);
    }
    const active = this.sirens.filter((s) => s.level > 0.01).sort((a, b) => Math.abs(a.x - camX) - Math.abs(b.x - camX)).slice(0, SIREN.lights);
    this.sirenLights.forEach((l, i) => {
      const s = active[i];
      l.shadow.autoUpdate = !!s && power > 0;
      if (!s) { l.intensity = 0; return; }
      l.position.copy(s.pos);
      l.target.position.set(s.pos.x + Math.cos(s.angle) * 6, s.pos.y - 1.6, s.pos.z + Math.sin(s.angle) * 6);
      l.target.updateMatrixWorld();
      l.intensity = 260 * s.level * power * (1 - THREE.MathUtils.smoothstep(Math.abs(s.x - camX), LAMP_REACH.full, LAMP_REACH.none));
    });
  }
}

/** a rough rock face facing +z, w by h, lumpy by `amp`, with darker and lighter patches */
function rockPlane(w: number, h: number, cell: number, amp: number, rng: () => number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h, Math.max(2, Math.round(w / cell)), Math.max(2, Math.round(h / cell)));
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  const ph = [rng() * 6, rng() * 6, rng() * 6, rng() * 6];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    const n = 0.55 * Math.sin(x * 0.21 + ph[0]) * Math.sin(y * 0.27 + ph[1]) + 0.3 * Math.sin(x * 0.53 - y * 0.41 + ph[2]) + 0.15 * Math.sin(x * 1.3 + y * 1.1 + ph[3]);
    p.setZ(i, amp * (n + (rng() - 0.5) * 0.5));
    const k = 0.7 + 0.35 * n + (rng() - 0.5) * 0.15;
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

let rectTex: THREE.CanvasTexture | null = null;
/** a soft rectangle of light, brightest in the middle and fading to nothing at every edge (the halo under a strip light) */
function rectGlow(): THREE.CanvasTexture {
  if (rectTex) return rectTex;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 32;
  const g = c.getContext('2d')!;
  const img = g.createImageData(128, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 128; x++) {
    const u = Math.abs(x / 127 * 2 - 1), v = Math.abs(y / 31 * 2 - 1);
    const fx = 1 - THREE.MathUtils.smoothstep(u, 0.55, 1), fy = 1 - THREE.MathUtils.smoothstep(v, 0.15, 1);
    const a = Math.round(255 * (fx * fy) ** 1.5), i = (y * 128 + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255; img.data[i + 3] = a;
  }
  g.putImageData(img, 0, 0);
  return (rectTex = new THREE.CanvasTexture(c));
}

let glowTex: THREE.CanvasTexture | null = null;
/** a soft additive halo of light around a lamp, `size` across */
function glow(color: number, size: number, opacity: number, at: THREE.Vector3): THREE.Sprite {
  if (!glowTex) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d')!;
    const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,0.45)'); r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    glowTex = new THREE.CanvasTexture(cv);
  }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color, opacity, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  s.position.copy(at);
  s.scale.set(size, size, 1);
  return s;
}

// ---- the machines in the cavern. Each stands on a tall plinth from the bottom of the pit; `P` is how far up the hall's floor is.

type Make = (x: number, z: number, baseY: number, env: SceneryEnv) => { machine: Scenery; blast: { radius: number; scale: number } };
const P = CAVERN.pit;
const part = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number): THREE.Mesh => {
  const mesh = new THREE.Mesh(g, m);
  mesh.position.set(x, y, z);
  mesh.castShadow = mesh.receiveShadow = true;
  g.computeBoundingBox();
  const s = g.boundingBox!.getSize(new THREE.Vector3());
  mesh.userData.restY = Math.min(s.x, s.y, s.z) / 2;
  return mesh;
};
const cube = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number): THREE.Mesh => part(new THREE.BoxGeometry(w, h, d), m, x, y, z);
/** a part that stays standing when the machine is destroyed (its plinth) */
const stay = (m: THREE.Mesh): THREE.Mesh => { m.userData.stay = true; return m; };
const M = {
  plinth: mat(0x3d4245, 0.95, 0.05, 0x0a0c0d),
  tank: mat(0x7d8679, 0.55, 0.5, 0x0d0f0d),
  steel: mat(0x2c3238, 0.55, 0.6),
  yellow: mat(0xc9a21a, 0.7, 0.1, 0x3a2e00),
  green: mat(0x4a5a4c, 0.7, 0.4, 0x080a08),
  ceramic: mat(0x8a6a52, 0.4, 0.1, 0x120c08),
  cabinet: mat(0x30363c, 0.6, 0.5, 0x08090a),
  red: mat(0xff3020, 0.5, 0, 0xff2010, 2.6),
  screen: mat(0x0a2a1c, 0.4, 0, 0x28ff90, 1.8),
  amber: mat(0x2a1a06, 0.4, 0, 0xffa030, 1.6),
  led: mat(0x0a2a1c, 0.4, 0, 0x40ff80, 3),
};

/** a fuel tank: a tall drum with a domed top, banded and ladder-ed; it goes up in a fireball */
const tank: Make = (x, z, baseY, env) => {
  const r = 2.1, h = 5, y0 = P + 0.6;
  const parts = [
    stay(cube(3.6, y0, 3.6, M.plinth, 0, y0 / 2, 0)),
    part(new THREE.CylinderGeometry(r, r, h, 20), M.tank, 0, y0 + h / 2, 0),
    part(new THREE.SphereGeometry(r, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2), M.tank, 0, y0 + h, 0),
    part(new THREE.CylinderGeometry(r + 0.06, r + 0.06, 0.5, 20), M.yellow, 0, y0 + 1.6, 0),
    ...[0.5, 3, 4.8].map((k) => part(new THREE.CylinderGeometry(r + 0.08, r + 0.08, 0.2, 20), M.steel, 0, y0 + k, 0)),
    cube(0.5, h + 1, 0.1, M.steel, 0.8, y0 + (h + 1) / 2, r + 0.05),
    part(new THREE.CylinderGeometry(0.3, 0.3, 3, 10).rotateZ(Math.PI / 2), M.steel, r + 1.2, y0 + 1.1, 0.4),
    part(new THREE.SphereGeometry(0.22, 8, 6), M.red, 0, y0 + h + r + 0.1, 0),
  ];
  return { machine: new Scenery('tank', x, z, (Math.random() - 0.5) * 0.3, new THREE.Vector3(2.4, (y0 + h + r) / 2, 2.4), 45, parts, env, true, false, baseY), blast: { radius: 5, scale: 2.6 } };
};

/** a transformer: a finned box with three insulator stacks, its cables running up into the dark; it bursts in a shower of sparks */
const transformer: Make = (x, z, baseY, env) => {
  const y0 = P + 0.5, bh = 3.6;
  const parts = [stay(cube(5, y0, 3.4, M.plinth, 0, y0 / 2, 0)), cube(4.6, bh, 3, M.green, 0, y0 + bh / 2, 0), cube(1.2, 0.6, 0.05, M.yellow, -1.4, y0 + bh - 0.7, 1.53)];
  for (let i = 0; i < 9; i++) parts.push(cube(0.08, bh - 0.6, 0.5, M.steel, -2 + i * 0.5, y0 + bh / 2, 1.75));
  for (let i = 0; i < 3; i++) parts.push(cube(0.18, 0.12, 0.06, M.led, 1.1 + i * 0.35, y0 + bh - 0.6, 1.53));
  for (const ix of [-1.4, 0, 1.4]) {
    for (let k = 0; k < 4; k++) parts.push(part(new THREE.CylinderGeometry(k % 2 ? 0.22 : 0.34, k % 2 ? 0.22 : 0.34, 0.4, 10), M.ceramic, ix, y0 + bh + 0.2 + k * 0.4, 0));
    parts.push(cube(0.07, CAVERN.roof - 5.7, 0.07, M.steel, ix, y0 + bh + 1.8 + (CAVERN.roof - 5.7) / 2, 0));
  }
  return { machine: new Scenery('transformer', x, z, (Math.random() - 0.5) * 0.3, new THREE.Vector3(2.5, (y0 + bh + 1.8) / 2, 1.9), 70, parts, env, true, false, baseY), blast: { radius: 3.5, scale: 1.6 } };
};

/** a bank of computers: three tall cabinets with glowing screens and winking lights, and an aerial */
const computers: Make = (x, z, baseY, env) => {
  const y0 = P + 0.4, ch = 4.6;
  const parts = [stay(cube(4.4, y0, 2.4, M.plinth, 0, y0 / 2, 0))];
  for (const ix of [-1.4, 0, 1.4]) {
    parts.push(cube(1.3, ch, 1.3, M.cabinet, ix, y0 + ch / 2, 0));
    parts.push(cube(1.0, 0.7, 0.05, M.screen, ix, y0 + 3.3, 0.67), cube(1.0, 0.5, 0.05, M.amber, ix, y0 + 2.1, 0.67));
    for (let k = 0; k < 4; k++) parts.push(cube(0.1, 0.1, 0.04, k % 2 ? M.red : M.led, ix - 0.35 + k * 0.23, y0 + 1.2, 0.67));
  }
  parts.push(cube(0.1, 2, 0.1, M.steel, 1.4, y0 + ch + 1, 0), cube(3.2, 0.15, 1.1, M.steel, 0, y0 + ch + 0.08, 0));
  return { machine: new Scenery('computers', x, z, (Math.random() - 0.5) * 0.3, new THREE.Vector3(2.2, (y0 + ch) / 2, 1.3), 40, parts, env, true, false, baseY), blast: { radius: 3, scale: 1.3 } };
};
