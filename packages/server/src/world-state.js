import { PlayerState } from "./player-state.js";
import { PenguinState } from "./penguin-state.js";

const TEMPLE_COLLIDERS = [
  { minX: -10.9, maxX: -9.2, minZ: -7.0, maxZ: 7.0 },
  { minX: 9.2, maxX: 10.9, minZ: -7.0, maxZ: 7.0 },
  { minX: -9.0, maxX: 9.0, minZ: -7.0, maxZ: -4.9 },
  { minX: -9.0, maxX: -7.0, minZ: 4.8, maxZ: 7.0 },
  { minX: 7.0, maxX: 9.0, minZ: 4.8, maxZ: 7.0 },
];
const TEMPLE_FLOORS = [
  { minX: -14.0, maxX: 14.0, minZ: -11.0, maxZ: 11.0, y: 1.92 },
  { minX: -11.0, maxX: 11.0, minZ: -8.0, maxZ: 8.0, y: 2.55 },
  { minX: -7.2, maxX: 7.2, minZ: 8.05, maxZ: 10.75, y: 0.48 },
  { minX: -8.5, maxX: 8.5, minZ: 6.5, maxZ: 9.2, y: 0.84 },
  { minX: -9.7, maxX: 9.7, minZ: 4.95, maxZ: 7.65, y: 1.2 },
  { minX: -10.9, maxX: 10.9, minZ: 3.4, maxZ: 6.1, y: 1.56 },
];
const PENGUIN_COLLISION_RADIUS = 0.58;

export class WorldState {
  constructor() {
    this.tick = 0;
    this.players = new Map();
    this.penguin = PenguinState.createInitial();
    this.recentCollisions = [];
  }

  incrementTick() {
    this.tick += 1;
    return this.tick;
  }

  simulateTick(dtSeconds, config) {
    this.incrementTick();
    this.recentCollisions = [];
    const previousPositionsById = new Map();
    for (const player of this.players.values()) {
      previousPositionsById.set(player.playerId, {
        x: player.position.x,
        y: player.position.y,
        z: player.position.z,
      });
      player.simulateTick(dtSeconds, config);
    }
    this.resolvePlayerCollisions(config, previousPositionsById);
    this.resolveTempleCollisions(config);
    this.resolveTempleFloors(config);
    const penguinEvent = this.penguin.simulateTick(dtSeconds, config, this.players);
    this.resolveTempleCollisionForBody(this.penguin, PENGUIN_COLLISION_RADIUS);
    this.resolveTempleFloorForBody(this.penguin);
    if (penguinEvent?.type === "killedPlayer" && typeof penguinEvent.playerId === "string") {
      this.killPlayer(penguinEvent.playerId);
      this.penguin.onTargetKilled();
    }
    return this.tick;
  }

  createPlayer(playerId) {
    const player = PlayerState.createInitial(playerId);
    this.players.set(playerId, player);
    return player;
  }

  getPlayer(playerId) {
    return this.players.get(playerId);
  }

  removePlayer(playerId) {
    const player = this.players.get(playerId);
    this.players.delete(playerId);
    this.penguin.onPlayerRemoved(playerId);
    return player;
  }

  getPlayerCount() {
    return this.players.size;
  }

  createSnapshot() {
    return {
      tick: this.tick,
      players: Array.from(this.players.values()),
      penguin: this.penguin,
    };
  }

  togglePenguinPickup(playerId) {
    const player = this.players.get(playerId);
    return this.penguin.toggleHeldBy(player);
  }

  angerPenguin(playerId) {
    const player = this.players.get(playerId);
    return this.penguin.angerByPlayer(player);
  }

  killPlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) {
      return false;
    }
    player.respawn({ x: 0, y: 0, z: 0 });
    return true;
  }

  resolvePlayerCollisions(config, previousPositionsById = new Map()) {
    const players = Array.from(this.players.values());
    if (players.length < 2) {
      return;
    }

    const radius = config.playerCollisionRadius ?? 0.75;
    const minDistance = radius * 2;
    const minDistanceSq = minDistance * minDistance;
    const restitution = clamp01(config.playerCollisionRestitution ?? 0.9);
    const iterations = Math.max(1, Math.floor(config.playerCollisionIterations ?? 2));
    const tiny = 1e-8;

    for (let pass = 0; pass < iterations; pass += 1) {
      for (let i = 0; i < players.length - 1; i += 1) {
        const a = players[i];
        for (let j = i + 1; j < players.length; j += 1) {
          const b = players[j];

          const dx = b.position.x - a.position.x;
          const dy = b.position.y - a.position.y;
          const dz = b.position.z - a.position.z;
          const distanceSq = dx * dx + dy * dy + dz * dz;
          if (distanceSq >= minDistanceSq) {
            continue;
          }

          let nx;
          let ny;
          let nz;
          let distance = Math.sqrt(distanceSq);
          if (distance <= tiny) {
            const rvx = b.velocity.x - a.velocity.x;
            const rvy = b.velocity.y - a.velocity.y;
            const rvz = b.velocity.z - a.velocity.z;
            const relativeLen = Math.hypot(rvx, rvy, rvz);
            if (relativeLen > tiny) {
              nx = rvx / relativeLen;
              ny = rvy / relativeLen;
              nz = rvz / relativeLen;
            } else {
              nx = 1;
              ny = 0;
              nz = 0;
            }
            distance = 0;
          } else {
            nx = dx / distance;
            ny = dy / distance;
            nz = dz / distance;
          }

          const penetration = minDistance - distance;
          if (penetration > 0) {
            const separation = penetration * 0.5;
            a.position.x -= nx * separation;
            a.position.y -= ny * separation;
            a.position.z -= nz * separation;
            b.position.x += nx * separation;
            b.position.y += ny * separation;
            b.position.z += nz * separation;
          }

          const previousA = previousPositionsById.get(a.playerId);
          const previousB = previousPositionsById.get(b.playerId);
          const previousDx = previousA && previousB ? previousB.x - previousA.x : 0;
          const previousDy = previousA && previousB ? previousB.y - previousA.y : 0;
          const previousDz = previousA && previousB ? previousB.z - previousA.z : 0;
          const previousDistance =
            previousA && previousB
              ? Math.hypot(previousDx, previousDy, previousDz)
              : Number.POSITIVE_INFINITY;
          const movedCloserThisTick = Number.isFinite(previousDistance) && previousDistance > distance;

          let rvx = b.velocity.x - a.velocity.x;
          let rvy = b.velocity.y - a.velocity.y;
          let rvz = b.velocity.z - a.velocity.z;
          let closingVelocity = rvx * nx + rvy * ny + rvz * nz;
          if (closingVelocity >= 0 && movedCloserThisTick && previousDistance > tiny) {
            nx = previousDx / previousDistance;
            ny = previousDy / previousDistance;
            nz = previousDz / previousDistance;
            rvx = b.velocity.x - a.velocity.x;
            rvy = b.velocity.y - a.velocity.y;
            rvz = b.velocity.z - a.velocity.z;
            closingVelocity = rvx * nx + rvy * ny + rvz * nz;
          }

          if (closingVelocity < 0) {
            const impulseMagnitude = (-(1 + restitution) * closingVelocity) / 2;
            const impulseX = nx * impulseMagnitude;
            const impulseY = ny * impulseMagnitude;
            const impulseZ = nz * impulseMagnitude;
            a.velocity.x -= impulseX;
            a.velocity.y -= impulseY;
            a.velocity.z -= impulseZ;
            b.velocity.x += impulseX;
            b.velocity.y += impulseY;
            b.velocity.z += impulseZ;

            if (pass === 0 && impulseMagnitude > 0.08) {
              this.recentCollisions.push({
                x: (a.position.x + b.position.x) * 0.5,
                y: (a.position.y + b.position.y) * 0.5,
                z: (a.position.z + b.position.z) * 0.5,
                intensity: impulseMagnitude,
              });
            }
          }

          a.enforceWorldBounds(config);
          b.enforceWorldBounds(config);
          enforceGroundContact(a, config);
          enforceGroundContact(b, config);
        }
      }
    }
  }

  resolveTempleCollisions(config) {
    const radius = config.playerCollisionRadius ?? 0.75;

    for (const player of this.players.values()) {
      this.resolveTempleCollisionForBody(player, radius);
      player.enforceWorldBounds(config);
      enforceGroundContact(player, config);
    }
  }

  resolveTempleFloors(config) {
    for (const player of this.players.values()) {
      this.resolveTempleFloorForBody(player);
    }
  }

  resolveTempleCollisionForBody(body, radius) {
    const epsilon = 1e-6;

    for (const collider of TEMPLE_COLLIDERS) {
      const nearestX = clamp(body.position.x, collider.minX, collider.maxX);
      const nearestZ = clamp(body.position.z, collider.minZ, collider.maxZ);
      const dx = body.position.x - nearestX;
      const dz = body.position.z - nearestZ;
      const distanceSq = dx * dx + dz * dz;

      if (distanceSq >= radius * radius) {
        continue;
      }

      if (distanceSq > epsilon) {
        const distance = Math.sqrt(distanceSq);
        const push = radius - distance;
        body.position.x += (dx / distance) * push;
        body.position.z += (dz / distance) * push;
      } else {
        const left = Math.abs(body.position.x - collider.minX);
        const right = Math.abs(collider.maxX - body.position.x);
        const back = Math.abs(body.position.z - collider.minZ);
        const front = Math.abs(collider.maxZ - body.position.z);
        const smallest = Math.min(left, right, back, front);

        if (smallest === left) {
          body.position.x = collider.minX - radius;
          if (body.velocity?.x > 0) body.velocity.x = 0;
        } else if (smallest === right) {
          body.position.x = collider.maxX + radius;
          if (body.velocity?.x < 0) body.velocity.x = 0;
        } else if (smallest === back) {
          body.position.z = collider.minZ - radius;
          if (body.velocity?.z > 0) body.velocity.z = 0;
        } else {
          body.position.z = collider.maxZ + radius;
          if (body.velocity?.z < 0) body.velocity.z = 0;
        }
        continue;
      }

      if (Math.abs(dx) > Math.abs(dz)) {
        if (body.velocity && Math.sign(dx) === Math.sign(body.velocity.x) && Math.abs(body.velocity.x) > 0) {
          body.velocity.x = 0;
        }
      } else if (body.velocity && Math.sign(dz) === Math.sign(body.velocity.z) && Math.abs(body.velocity.z) > 0) {
        body.velocity.z = 0;
      }
    }
  }

  resolveTempleFloorForBody(body) {
    const floorY = getTempleFloorHeight(body.position.x, body.position.z);
    if (floorY === null) {
      return;
    }

    if (body.position.y <= floorY) {
      body.position.y = floorY;
      if (body.velocity?.y < 0) {
        body.velocity.y = 0;
      }
      if ("onGround" in body) {
        body.onGround = true;
      }
    }
  }
}

function clamp01(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}

function getTempleFloorHeight(x, z) {
  let floorY = null;

  for (const floor of TEMPLE_FLOORS) {
    if (x < floor.minX || x > floor.maxX || z < floor.minZ || z > floor.maxZ) {
      continue;
    }
    floorY = floorY === null ? floor.y : Math.max(floorY, floor.y);
  }

  return floorY;
}

function enforceGroundContact(player, config) {
  if (player.position.y <= config.groundY) {
    player.position.y = config.groundY;
    if (player.velocity.y < 0) {
      player.velocity.y = 0;
    }
    player.onGround = true;
    return;
  }

  player.onGround = false;
}
