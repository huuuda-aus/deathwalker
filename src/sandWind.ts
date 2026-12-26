import * as THREE from 'three';
import type { Dust } from './dust';
import { SCREEN_W } from './level';
import { terrainHeight } from './terrain';

/** clouds the wind lifts per second: the calm air and the strongest gust */
const CLOUDS = { calm: 0.35, gust: 2.4 };
/** how far the sand is thrown (world units: the near end of the street is z = 12, the far end z = -8) */
const Z_NEAR = 12, Z_FAR = -8;
/** gravity on a wind-blown grain (world units/s²): it rides up a dune on the wind, flies off the crest with its speed and falls onto the lee side */
const CLOUD_GRAVITY = 0.75;

/**
 * Blown sand, close to the ground: in a gust the wind lifts it off the dunes in drifting clouds that tumble over the dunes
 * and fall back as they thin out, and a faint veil of fine dust rises behind. Between gusts only a small cloud now and then
 * goes by. Everything drifts the way the wind blows: toward +x, into the face of the mech, which looks toward -x. It is a second dust system (sand-coloured),
 * so it shares the dust's soft grains; this class only decides where and when.
 *
 * The desert is gusty: a gust comes every ten seconds or so and lasts several, with a smaller one riding on it, and the air is never quite
 * still. (The grains are small: fine sand, not gravel.)
 */
export class SandWind {
  private cloudDebt = 0;
  private veilDebt = 0;
  private readonly at = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private t = 0;

  /** how hard it gusts right now, 0.3 .. 1: long swells with quicker ones on them, above the threshold more than half the time */
  get gust(): number {
    const s = 0.62 * Math.sin(this.t * 0.85) + 0.38 * Math.sin(this.t * 2.1 + 1.7);
    const x = Math.min(1, Math.max(0, (s + 0.5) / 0.8));
    return 0.3 + 0.7 * x * x * (3 - 2 * x);
  }

  constructor(private readonly dust: Dust) { dust.ground = terrainHeight; }

  private on = true;
  /** the wind is shut out (the mech is inside) */
  setEnabled(on: boolean): void { this.on = on; }

  update(dt: number, camX: number): void {
    this.t += dt;
    if (!this.on) return;
    const gust = this.gust;
    // the harder it gusts, the more is lifted (and not in proportion: a strong gust is much more than twice a mild one)
    this.cloudDebt += (CLOUDS.calm + (CLOUDS.gust - CLOUDS.calm) * gust * gust) * dt;
    this.veilDebt += (1.5 + 30 * gust * gust) * dt;
    while (this.cloudDebt >= 1) { this.cloudDebt -= 1; this.cloud(camX, gust); }
    while (this.veilDebt >= 1) { this.veilDebt -= 1; this.veil(camX, gust); }
  }

  /** a cloud of fine sand: a lumpy blob of grains that the wind carries as one, each with a little turbulence of its own so the edges tear and curl */
  private cloud(camX: number, gust: number): void {
    const cx = camX - SCREEN_W * (0.2 + Math.random() * 1.4);          // starts upwind (to the left, ahead of the mech) and blows across the view into its face
    const z = Z_FAR + Math.random() ** 0.8 * (Z_NEAR - Z_FAR);
    const speed = (1.6 + 2.2 * gust) * (1 + Math.random() * 0.8) + 1.6 * gust;
    const rx = 0.8 + Math.random() * 1.4 + 1.6 * gust;                  // along the wind
    const ry = 0.25 + Math.random() * 0.35 + 0.3 * gust;
    const rz = 0.4 + Math.random() * 0.5;
    const lift = 0.15 + Math.random() * 0.35;                           // the cloud billows up as it goes
    const grains = Math.floor(35 + 45 * gust + rx * 10);
    for (let i = 0; i < grains; i++) {
      // a point inside the ellipsoid, denser toward the middle
      let u = Math.random() * 2 - 1, v = Math.random() * 2 - 1, w = Math.random() * 2 - 1;
      const r = Math.hypot(u, v, w);
      if (r > 1) { const k = Math.random() ** 0.5 / r; u *= k; v *= k; w *= k; }
      const gx = cx + u * rx, gz = z + w * rz;
      const gy = terrainHeight(gx, gz) + 0.04 + (v * 0.5 + 0.5) * ry * 2;
      this.at.set(gx, gy, gz);
      const above = (v * 0.5 + 0.5);                                    // the top of the cloud is carried faster and lifts more
      this.vel.set(speed * (0.85 + 0.2 * above + Math.random() * 0.15), lift * (0.4 + above) + (Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.35);
      this.dust.billow(this.at, this.vel, 0.02 + Math.random() * 0.03, 3 + Math.random() * 3, 0.03, 0, 0.4 + 0.25 * gust, CLOUD_GRAVITY);
    }
  }

  /** a soft, faint veil of fine dust that rises a little as it blows */
  private veil(camX: number, gust: number): void {
    const x = camX - SCREEN_W * (0.1 + Math.random() * 1.5);
    const z = Z_FAR + Math.random() * (Z_NEAR - Z_FAR);
    this.at.set(x, terrainHeight(x, z) + 0.05 + Math.random() * 0.2, z);
    this.vel.set((1.4 + 1.6 * gust) * (1 + Math.random()) + 1.2 * gust, 0.05 + Math.random() * 0.12, (Math.random() - 0.5) * 0.2);
    this.dust.billow(this.at, this.vel, 0.09 + Math.random() * 0.12, 3 + Math.random() * 3, 0.05, 0, 0.14 + 0.22 * gust, 0.5);
  }
}
