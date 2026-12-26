import * as THREE from 'three';
import type { Enemy } from './enemies';
import type { World } from './world';
import { terrain } from './terrain';
import type { Building } from './building';
import type { FireBarrel } from './fire';
import type { ExplosiveBarrel } from './explosiveBarrel';
import type { Scenery } from './scenery';

export type HitKind = 'enemy' | 'wall' | 'barrel' | 'explosive' | 'prop' | 'rockwall' | 'door' | 'lamp' | 'hall' | 'ground' | 'backdrop' | 'void';

export interface Hit {
  kind: HitKind;
  point: THREE.Vector3;
  enemy?: Enemy;
  /** the building that was hit (kind 'wall') */
  building?: Building;
  /** the oil barrel that was hit (kind 'barrel') */
  barrel?: FireBarrel;
  /** the explosive barrel that was hit (kind 'explosive') */
  explosive?: ExplosiveBarrel;
  /** the roadside prop that was hit (kind 'prop') */
  scenery?: Scenery;
}

/** Plane behind the far parallax layers, so skyward shots still resolve to a point. */
const BACKDROP_Z = -20;
const box = new THREE.Box3();
const tmp = new THREE.Vector3();

/**
 * Hitscan against the 2.5D world: enemies, destructible walls, ground, backdrop. Nearest wins.
 * In the hall (`world.voidZ` set) there is no backdrop: only certain things can be hit (the floor, the ceiling, the columns, the lamps, the
 * machines in the cavern), and a ray that meets none of them is 'void', its point on the plane z = voidZ, so the guns aim at the reticle at the mech's own depth.
 */
export function castRay(ray: THREE.Ray, enemies: Enemy[], world: World, out: Hit): Hit {
  let bestT = Infinity;
  out.kind = 'backdrop';
  out.enemy = undefined;
  out.building = undefined;
  out.barrel = undefined;
  out.explosive = undefined;
  out.scenery = undefined;

  // backdrop (always a fallback, but for the hall's void)
  const voidZ = world.voidZ;
  if (voidZ === null && ray.direction.z < 0) {
    const t = (BACKDROP_Z - ray.origin.z) / ray.direction.z;
    if (t > 0) { bestT = t; ray.at(t, out.point); }
  }
  // ground
  if (ray.direction.y < 0) {
    // over dunes the ground is not at height 0 (and where the road dives into the valley or the hall the camera itself is below 0):
    // start from the ground under the middle of the street and settle on where the ray meets it (a few steps are plenty on slopes this gentle)
    let t = ((terrain.on ? world.groundHeight(ray.origin.x, 0) : 0) - ray.origin.y) / ray.direction.y;
    if (terrain.on) {
      for (let k = 0; k < 5 && t > 0; k++) {
        ray.at(t, tmp);
        t = (world.groundHeight(tmp.x, tmp.z) - ray.origin.y) / ray.direction.y;
      }
    }
    // (past the hall's floor there is no ground to hit: the pit is part of the void)
    if (t > 0 && t < bestT) {
      ray.at(t, tmp);
      if (!world.corridor?.overPit(tmp.x, tmp.z)) { bestT = t; out.kind = 'ground'; out.point.copy(tmp); }
    }
  }
  // walls
  const wt = world.raycast(ray, tmp);
  if (wt < bestT) { bestT = wt; out.kind = 'wall'; out.point.copy(tmp); out.building = world.lastBuilding ?? undefined; }
  // oil barrels
  const bt = world.raycastBarrel(ray, tmp);
  if (bt < bestT) { bestT = bt; out.kind = 'barrel'; out.point.copy(tmp); out.barrel = world.hitBarrel ?? undefined; }
  // explosive barrels
  const et = world.raycastExplosive(ray, tmp);
  if (et < bestT) { bestT = et; out.kind = 'explosive'; out.point.copy(tmp); out.barrel = undefined; out.explosive = world.hitExplosive ?? undefined; }
  // roadside props
  const st = world.raycastScenery(ray, tmp);
  if (st < bestT) { bestT = st; out.kind = 'prop'; out.point.copy(tmp); out.scenery = world.hitScenery ?? undefined; }
  // the bunker's blast doors
  const dt2 = world.raycastDoor(ray, tmp);
  if (dt2 < bestT) { bestT = dt2; out.kind = 'door'; out.point.copy(tmp); }
  // the hall's walls and ceiling
  const ht = world.raycastHall(ray, tmp);
  if (ht < bestT) { bestT = ht; out.kind = 'hall'; out.point.copy(tmp); }
  // the hall's lamps
  const lt = world.raycastLamps(ray, tmp);
  if (lt < bestT) { bestT = lt; out.kind = 'lamp'; out.point.copy(tmp); }
  // the machines in the cavern behind the hall (they come apart like the roadside props)
  const mt = world.corridor ? world.corridor.raycastMachines(ray, tmp) : Infinity;
  if (mt < bestT) { bestT = mt; out.kind = 'prop'; out.point.copy(tmp); out.scenery = world.corridor!.hitMachine ?? undefined; }
  // the dry-stone walls
  const rt = world.raycastWalls(ray, tmp);
  if (rt < bestT) { bestT = rt; out.kind = 'rockwall'; out.point.copy(tmp); }
  // enemies
  for (const e of enemies) {
    if (!e.alive) continue;
    e.getBox(box);
    if (ray.intersectBox(box, tmp)) {
      const t = tmp.distanceTo(ray.origin);
      if (t < bestT) { bestT = t; out.kind = 'enemy'; out.enemy = e; out.point.copy(tmp); }
    }
  }
  if (bestT === Infinity && voidZ !== null) {
    out.kind = 'void';
    const t = Math.abs(ray.direction.z) > 1e-4 ? (voidZ - ray.origin.z) / ray.direction.z : -1;
    ray.at(t > 0 ? t : 30, out.point);
  }
  return out;
}

export function newHit(): Hit {
  return { kind: 'backdrop', point: new THREE.Vector3() };
}
