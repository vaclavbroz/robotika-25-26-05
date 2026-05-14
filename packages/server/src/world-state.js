import { PlayerState } from "./player-state.js";
import { PenguinState } from "./penguin-state.js";
import {
  BLOCK_SIZE,
  BUILD_INTERACT_DISTANCE,
  BUILD_PLATFORMS,
  HALF_BLOCK_SIZE,
  getBlockTopY,
  getPlatformBaseBlockY,
  getPlatformBounds,
  getPlatformForXZ,
  isValidBlockCoordinate,
  makeBlockKey,
} from "../../shared/src/building-config.js";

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
const TEMPLE_PROTECTED_BOUNDS = { minX: -18, maxX: 18, minZ: -15, maxZ: 15 };
const METEOR_SPAWN_HEIGHT_MIN = 54;
const METEOR_SPAWN_HEIGHT_MAX = 86;
const METEOR_TARGET_HEIGHT_JITTER = 1.8;
const METEOR_MIN_INTERVAL_SECONDS = 0.06;
const METEOR_MAX_INTERVAL_SECONDS = 0.14;
const METEOR_HORIZONTAL_DRIFT = 4.8;
const METEOR_VERTICAL_SPEED = 24;
const METEOR_PLAYER_KILL_RADIUS = 11.5;
const METEOR_BLOCK_DAMAGE_RADIUS = 10.5;
const METEOR_STRIKE_HORIZONTAL_JITTER = 1.5;
const METEOR_STRIKE_LOCK_SECONDS = 3.0;
const PLAYER_MOUNT_EXTRA_DISTANCE = 1.35;
const PLAYER_MOUNT_XZ_OFFSET = 0.2;
const PLAYER_MOUNT_Y_OFFSET = 1.05;
const PLAYER_MOUNT_Y_CLEARANCE = 0.08;
const WEATHER_UPDATE_INTERVAL_SECONDS = 600;
const WEATHER_STATE_CLEAR = "clear";
const WEATHER_STATE_RAIN = "rain";
const WEATHER_STATE_SNOW = "snow";
const WEATHER_TRANSITIONS = {
  [WEATHER_STATE_CLEAR]: [
    [WEATHER_STATE_RAIN, 0.35],
    [WEATHER_STATE_SNOW, 0.1],
    [WEATHER_STATE_CLEAR, 0.55],
  ],
  [WEATHER_STATE_RAIN]: [
    [WEATHER_STATE_CLEAR, 0.4],
    [WEATHER_STATE_SNOW, 0.15],
    [WEATHER_STATE_RAIN, 0.45],
  ],
  [WEATHER_STATE_SNOW]: [
    [WEATHER_STATE_CLEAR, 0.5],
    [WEATHER_STATE_RAIN, 0.35],
    [WEATHER_STATE_SNOW, 0.15],
  ],
};

export class WorldState {
  constructor() {
    this.tick = 0;
    this.players = new Map();
    this.blocks = new Map();
    this.blocksRevision = 0;
    this.penguin = PenguinState.createInitial();
    this.recentCollisions = [];
    this.meteorStormEnabled = false;
    this.meteors = [];
    this.nextMeteorId = 1;
    this.meteorSpawnTimer = randomRange(METEOR_MIN_INTERVAL_SECONDS, METEOR_MAX_INTERVAL_SECONDS);
    this.recentMeteorImpacts = [];
    this.weather = WEATHER_STATE_CLEAR;
    this.weatherUpdateTimer = WEATHER_UPDATE_INTERVAL_SECONDS;
  }

  incrementTick() {
    this.tick += 1;
    return this.tick;
  }

  simulateTick(dtSeconds, config) {
    this.incrementTick();
    this.recentCollisions = [];
    this.recentMeteorImpacts = [];
    this.simulateWeather(dtSeconds);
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
    this.resolveBuildStructureCollisions(config);
    this.resolveBuildStructureFloors(config);
    this.resolvePlayerMounting();
    const penguinEvent = this.penguin.simulateTick(dtSeconds, config, this.players);
    this.resolveTempleCollisionForBody(this.penguin, PENGUIN_COLLISION_RADIUS);
    this.resolveTempleFloorForBody(this.penguin);
    this.simulateMeteors(dtSeconds, config);
    if (penguinEvent?.type === "killedPlayer" && typeof penguinEvent.playerId === "string") {
      this.killPlayer(penguinEvent.playerId, config);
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
    for (const player of this.players.values()) {
      if (player.mountedOnPlayerId === playerId) {
        player.dismountFromPlayer();
      }
    }

    const player = this.players.get(playerId);
    this.players.delete(playerId);
    this.penguin.onPlayerRemoved(playerId);
    if (player) {
      player.dismountFromPlayer();
    }
    return player;
  }

  getPlayerCount() {
    return this.players.size;
  }

  createSnapshot() {
    return {
      tick: this.tick,
      players: Array.from(this.players.values()),
      blocks: this.serializeBlocks(),
      penguin: this.penguin,
      meteorStormEnabled: this.meteorStormEnabled,
      weather: this.weather,
      meteorImpacts: this.serializeMeteorImpacts(),
    };
  }

  simulateWeather(dtSeconds) {
    this.weatherUpdateTimer -= dtSeconds;
    while (this.weatherUpdateTimer <= 0) {
      this.weatherUpdateTimer += WEATHER_UPDATE_INTERVAL_SECONDS;
      this.weather = nextWeatherState(this.weather);
    }
  }

  serializeBlocks() {
    return Array.from(this.blocks.values());
  }

  serializeMeteorImpacts() {
    return this.recentMeteorImpacts.map((impact) => ({ ...impact }));
  }

  toggleMeteorStorm() {
    this.meteorStormEnabled = !this.meteorStormEnabled;
    if (this.meteorStormEnabled) {
      this.meteorSpawnTimer = 0.05;
    } else {
      this.meteors = [];
    }
    return this.meteorStormEnabled;
  }

  summonMeteorStrikeForPlayer(playerId, config) {
    const player = this.getPlayer(playerId);
    if (!player || player.dead) {
      return false;
    }
    if (player.movementLockRemaining > 0) {
      return false;
    }

    const targetX = player.position.x + randomRange(-METEOR_STRIKE_HORIZONTAL_JITTER, METEOR_STRIKE_HORIZONTAL_JITTER);
    const targetZ = player.position.z + randomRange(-METEOR_STRIKE_HORIZONTAL_JITTER, METEOR_STRIKE_HORIZONTAL_JITTER);
    this.spawnMeteor(config, {
      x: targetX,
      y: 0,
      z: targetZ,
    }, {
      forceTarget: true,
      targetedPlayerId: playerId,
    });
    player.lockMovement(METEOR_STRIKE_LOCK_SECONDS);
    return true;
  }

  togglePenguinPickup(playerId) {
    const player = this.players.get(playerId);
    return this.penguin.toggleHeldBy(player);
  }

  angerPenguin(playerId) {
    const player = this.players.get(playerId);
    return this.penguin.angerByPlayer(player);
  }

  placeBlock(playerId, x, y, z) {
    if (!isValidBlockCoordinate(x, y, z)) {
      return false;
    }

    const player = this.players.get(playerId);
    if (!player || player.dead) {
      return false;
    }

    const key = makeBlockKey(x, y, z);
    if (this.blocks.has(key)) {
      return false;
    }

    const platform = getPlatformForXZ(x, z, HALF_BLOCK_SIZE);
    if (!platform) {
      return false;
    }

    const baseY = getPlatformBaseBlockY(platform);
    if (y < baseY) {
      return false;
    }

    const alignedToGrid = Math.abs((y - baseY) % BLOCK_SIZE) < 1e-8;
    if (!alignedToGrid) {
      return false;
    }

    const hasSupport =
      y === baseY || this.blocks.has(makeBlockKey(x - 1, y, z)) || this.blocks.has(makeBlockKey(x + 1, y, z)) ||
      this.blocks.has(makeBlockKey(x, y, z - 1)) || this.blocks.has(makeBlockKey(x, y, z + 1)) ||
      this.blocks.has(makeBlockKey(x, y - BLOCK_SIZE, z)) || this.blocks.has(makeBlockKey(x, y + BLOCK_SIZE, z));
    if (!hasSupport) {
      return false;
    }

    if (!isWithinInteractDistance(player, x, y, z, BUILD_INTERACT_DISTANCE)) {
      return false;
    }

    this.blocks.set(key, { x, y, z });
    this.blocksRevision += 1;
    return true;
  }

  destroyBlock(playerId, x, y, z) {
    if (!isValidBlockCoordinate(x, y, z)) {
      return false;
    }

    const player = this.players.get(playerId);
    if (!player || player.dead) {
      return false;
    }

    const key = makeBlockKey(x, y, z);
    if (!this.blocks.has(key)) {
      return false;
    }

    if (!isWithinInteractDistance(player, x, y, z, BUILD_INTERACT_DISTANCE)) {
      return false;
    }

    this.blocks.delete(key);
    this.blocksRevision += 1;
    return true;
  }

  killPlayer(playerId, config) {
    const player = this.players.get(playerId);
    if (!player) {
      return false;
    }
    return player.kill(config);
  }

  sitOnPlayer(riderPlayerId, targetPlayerId) {
    const rider = this.getPlayer(riderPlayerId);
    const target = this.getPlayer(targetPlayerId);
    if (!rider || !target) {
      return false;
    }
    if (rider.dead || target.dead) {
      return false;
    }
    if (typeof targetPlayerId !== "string" || targetPlayerId === riderPlayerId) {
      return false;
    }

    const riderX = rider.position.x;
    const riderY = rider.position.y;
    const riderZ = rider.position.z;
    if (!Number.isFinite(riderX) || !Number.isFinite(riderY) || !Number.isFinite(riderZ)) {
      return false;
    }
    if (!canPlayersMountEachOther(rider, target)) {
      return false;
    }

    if (this.wouldCreateMountCycle(riderPlayerId, targetPlayerId)) {
      return false;
    }

    if (rider.mountedOnPlayerId === targetPlayerId) {
      rider.dismountFromPlayer();
      return true;
    }

    rider.dismountFromPlayer();
    rider.mountedOnPlayerId = targetPlayerId;
    rider.moveX = 0;
    rider.moveZ = 0;
    rider.jumpRequested = false;
    rider.jetpackActive = false;
    rider.parachuteActive = false;
    return true;
  }

  dismountPlayer(riderPlayerId) {
    const rider = this.getPlayer(riderPlayerId);
    if (!rider) {
      return false;
    }
    return rider.dismountFromPlayer();
  }

  wouldCreateMountCycle(riderPlayerId, targetPlayerId) {
    let next = targetPlayerId;
    while (typeof next === "string") {
      if (next === riderPlayerId) {
        return true;
      }
      const player = this.getPlayer(next);
      if (!player || player.mountedOnPlayerId === null) {
        return false;
      }
      next = player.mountedOnPlayerId;
    }
    return false;
  }

  resolvePlayerMounting() {
    for (const rider of this.players.values()) {
      const mountTargetId = rider.mountedOnPlayerId;
      if (!mountTargetId) {
        continue;
      }

      const mountTarget = this.getPlayer(mountTargetId);
      if (!mountTarget || rider.dead || mountTarget.dead) {
        rider.dismountFromPlayer();
        continue;
      }

      if (!canPlayersMountEachOther(rider, mountTarget)) {
        rider.dismountFromPlayer();
        continue;
      }

      const targetRadius = getBodyCollisionRadius(mountTarget, 0.75);
      const mountOffsetXZ = Math.max(PLAYER_MOUNT_XZ_OFFSET, targetRadius * 0.27);
      const mountOffsetY = Math.max(PLAYER_MOUNT_Y_OFFSET, targetRadius * 2 + PLAYER_MOUNT_Y_CLEARANCE);
      rider.position.x = mountTarget.position.x + Math.sin(mountTarget.yaw) * mountOffsetXZ;
      rider.position.z = mountTarget.position.z - Math.cos(mountTarget.yaw) * mountOffsetXZ;
      rider.position.y = mountTarget.position.y + mountOffsetY;
      rider.velocity.x = 0;
      rider.velocity.y = 0;
      rider.velocity.z = 0;
      rider.onGround = mountTarget.onGround;
      rider.moveX = 0;
      rider.moveZ = 0;
      rider.jumpRequested = false;
      rider.jetpackActive = false;
      rider.parachuteActive = false;
      rider.yaw = mountTarget.yaw;
      rider.pitch = mountTarget.pitch;
    }
  }

  resolvePlayerCollisions(config, previousPositionsById = new Map()) {
    const players = Array.from(this.players.values()).filter((player) => !player.dead && !player.mountedOnPlayerId);
    if (players.length < 2) {
      return;
    }

    const defaultRadius = config.playerCollisionRadius ?? 0.75;
    const restitution = clamp01(config.playerCollisionRestitution ?? 0.9);
    const iterations = Math.max(1, Math.floor(config.playerCollisionIterations ?? 2));
    const tiny = 1e-8;

    for (let pass = 0; pass < iterations; pass += 1) {
      for (let i = 0; i < players.length - 1; i += 1) {
        const a = players[i];
        for (let j = i + 1; j < players.length; j += 1) {
          const b = players[j];
          const radiusA = getBodyCollisionRadius(a, defaultRadius);
          const radiusB = getBodyCollisionRadius(b, defaultRadius);
          const minDistance = radiusA + radiusB;
          const minDistanceSq = minDistance * minDistance;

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
    const defaultRadius = config.playerCollisionRadius ?? 0.75;

    for (const player of this.players.values()) {
      if (player.dead) {
        continue;
      }
      const radius = getBodyCollisionRadius(player, defaultRadius);
      this.resolveTempleCollisionForBody(player, radius);
      player.enforceWorldBounds(config);
      if (enforceGroundContact(player, config)) {
        this.killPlayer(player.playerId, config);
      }
    }
  }

  resolveTempleFloors(config) {
    for (const player of this.players.values()) {
      if (player.dead) {
        continue;
      }
      if (this.resolveTempleFloorForPlayer(player, config)) {
        this.killPlayer(player.playerId, config);
      }
    }
  }

  resolveBuildStructureCollisions(config) {
    const defaultRadius = config.playerCollisionRadius ?? 0.75;

    for (const player of this.players.values()) {
      if (player.dead) {
        continue;
      }
      const radius = getBodyCollisionRadius(player, defaultRadius);

      for (const block of this.blocks.values()) {
        resolveHorizontalBoxCollisionForBody(player, getBlockBounds(block), radius);
      }

      player.enforceWorldBounds(config);
    }
  }

  resolveBuildStructureFloors(config) {
    for (const player of this.players.values()) {
      if (player.dead) {
        continue;
      }

      const floorY = getBuildStructureFloorHeight(player.position.x, player.position.z, player.position.y, this.blocks);
      if (floorY === null) {
        continue;
      }

      if (player.position.y <= floorY && player.resolveGroundContact(floorY, config)) {
        this.killPlayer(player.playerId, config);
      }
    }
  }

  resolveTempleFloorForPlayer(player, config) {
    const floorY = getTempleFloorHeight(player.position.x, player.position.z);
    if (floorY === null || player.position.y > floorY) {
      return false;
    }

    return player.resolveGroundContact(floorY, config);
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

  simulateMeteors(dtSeconds, config) {
    if (this.meteorStormEnabled) {
      this.meteorSpawnTimer -= dtSeconds;
      while (this.meteorSpawnTimer <= 0) {
        this.spawnMeteor(config);
        this.meteorSpawnTimer += randomRange(METEOR_MIN_INTERVAL_SECONDS, METEOR_MAX_INTERVAL_SECONDS);
      }
    }

    if (this.meteors.length === 0) {
      return;
    }

    for (let i = this.meteors.length - 1; i >= 0; i -= 1) {
      const meteor = this.meteors[i];
      meteor.position.x += meteor.velocity.x * dtSeconds;
      meteor.position.y += meteor.velocity.y * dtSeconds;
      meteor.position.z += meteor.velocity.z * dtSeconds;

      if (meteor.position.y > 0) {
        continue;
      }

      this.resolveMeteorImpact(meteor, config);
      this.meteors.splice(i, 1);
    }
  }

  spawnMeteor(config, target = null, options = {}) {
    const forceTarget = options.forceTarget === true;
    const nextTarget = forceTarget && target
      ? target
      : pickMeteorTarget(config.worldHalfExtent ?? 248, this.blocks);
    const spawnHeight = randomRange(METEOR_SPAWN_HEIGHT_MIN, METEOR_SPAWN_HEIGHT_MAX);
    const startX = nextTarget.x - randomRange(-METEOR_HORIZONTAL_DRIFT, METEOR_HORIZONTAL_DRIFT);
    const startZ = nextTarget.z - randomRange(-METEOR_HORIZONTAL_DRIFT, METEOR_HORIZONTAL_DRIFT);
    const targetHeight = nextTarget.y + randomRange(-METEOR_TARGET_HEIGHT_JITTER, METEOR_TARGET_HEIGHT_JITTER);
    const verticalDistance = spawnHeight - targetHeight;
    const travelSeconds = Math.max(1.1, verticalDistance / METEOR_VERTICAL_SPEED);

    this.meteors.push({
      meteorId: `meteor-${this.nextMeteorId}`,
      position: { x: startX, y: spawnHeight, z: startZ },
      velocity: {
        x: (nextTarget.x - startX) / travelSeconds,
        y: -(verticalDistance / travelSeconds),
        z: (nextTarget.z - startZ) / travelSeconds,
      },
      targetedPlayerId: options.targetedPlayerId,
    });
    this.nextMeteorId += 1;
  }

  resolveMeteorImpact(meteor, config) {
    const impactX = meteor.position.x;
    const impactY = 0;
    const impactZ = meteor.position.z;

    for (const player of this.players.values()) {
      if (player.dead) {
        continue;
      }
      if (
        typeof meteor.targetedPlayerId === "string" &&
        meteor.targetedPlayerId !== player.playerId
      ) {
        continue;
      }

      const dx = player.position.x - impactX;
      const dy = player.position.y - impactY;
      const dz = player.position.z - impactZ;
      if (Math.hypot(dx, dy, dz) <= METEOR_PLAYER_KILL_RADIUS) {
        this.killPlayer(player.playerId, config);
      }
    }

    let destroyedBlocks = 0;
    for (const [key, block] of this.blocks) {
      const dx = block.x - impactX;
      const dz = block.z - impactZ;
      if (Math.hypot(dx, dz) > METEOR_BLOCK_DAMAGE_RADIUS) {
        continue;
      }
      this.blocks.delete(key);
      destroyedBlocks += 1;
    }
    if (destroyedBlocks > 0) {
      this.blocksRevision += 1;
    }

    const intensity = 1.8 + Math.random() * 1.4;
    this.recentCollisions.push({
      x: impactX,
      y: impactY + 0.6,
      z: impactZ,
      intensity,
    });
    this.recentMeteorImpacts.push({
      impactId: `${meteor.meteorId}-impact-${this.tick}`,
      x: impactX,
      y: impactY,
      z: impactZ,
      intensity,
    });
  }
}

function nextWeatherState(currentState) {
  const transitions = WEATHER_TRANSITIONS[currentState];
  if (!Array.isArray(transitions) || transitions.length === 0) {
    return WEATHER_STATE_CLEAR;
  }

  const roll = Math.random();
  let cumulative = 0;
  for (const [weather, weight] of transitions) {
    cumulative += weight;
    if (roll <= cumulative) {
      return weather;
    }
  }

  return transitions[transitions.length - 1][0];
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

function getBuildStructureFloorHeight(x, z, currentY, blocksByKey) {
  let floorY = null;

  for (const platform of BUILD_PLATFORMS) {
    const bounds = getPlatformBounds(platform);
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) {
      continue;
    }
    if (currentY <= platform.topY) {
      floorY = floorY === null ? platform.topY : Math.max(floorY, platform.topY);
    }
  }

  for (const block of blocksByKey.values()) {
    const bounds = getBlockBounds(block);
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) {
      continue;
    }
    const topY = getBlockTopY(block.y);
    if (currentY <= topY) {
      floorY = floorY === null ? topY : Math.max(floorY, topY);
    }
  }

  return floorY;
}

function getBlockBounds(block) {
  return {
    minX: block.x - HALF_BLOCK_SIZE,
    maxX: block.x + HALF_BLOCK_SIZE,
    minZ: block.z - HALF_BLOCK_SIZE,
    maxZ: block.z + HALF_BLOCK_SIZE,
    minY: block.y - HALF_BLOCK_SIZE,
    topY: getBlockTopY(block.y),
  };
}

function resolveHorizontalBoxCollisionForBody(body, bounds, radius) {
  if (body.position.y >= bounds.topY - 1e-6 || body.position.y + 1e-6 < bounds.minY) {
    return;
  }

  const nearestX = clamp(body.position.x, bounds.minX, bounds.maxX);
  const nearestZ = clamp(body.position.z, bounds.minZ, bounds.maxZ);
  const dx = body.position.x - nearestX;
  const dz = body.position.z - nearestZ;
  const distanceSq = dx * dx + dz * dz;

  if (distanceSq >= radius * radius) {
    return;
  }

  const epsilon = 1e-6;
  if (distanceSq > epsilon) {
    const distance = Math.sqrt(distanceSq);
    const push = radius - distance;
    body.position.x += (dx / distance) * push;
    body.position.z += (dz / distance) * push;
  } else {
    const left = Math.abs(body.position.x - bounds.minX);
    const right = Math.abs(bounds.maxX - body.position.x);
    const back = Math.abs(body.position.z - bounds.minZ);
    const front = Math.abs(bounds.maxZ - body.position.z);
    const smallest = Math.min(left, right, back, front);

    if (smallest === left) {
      body.position.x = bounds.minX - radius;
      if (body.velocity?.x > 0) body.velocity.x = 0;
    } else if (smallest === right) {
      body.position.x = bounds.maxX + radius;
      if (body.velocity?.x < 0) body.velocity.x = 0;
    } else if (smallest === back) {
      body.position.z = bounds.minZ - radius;
      if (body.velocity?.z > 0) body.velocity.z = 0;
    } else {
      body.position.z = bounds.maxZ + radius;
      if (body.velocity?.z < 0) body.velocity.z = 0;
    }
    return;
  }

  if (Math.abs(dx) > Math.abs(dz)) {
    if (body.velocity && Math.sign(dx) === Math.sign(body.velocity.x) && Math.abs(body.velocity.x) > 0) {
      body.velocity.x = 0;
    }
  } else if (body.velocity && Math.sign(dz) === Math.sign(body.velocity.z) && Math.abs(body.velocity.z) > 0) {
    body.velocity.z = 0;
  }
}

function getBodyCollisionRadius(body, defaultRadius) {
  if (!body || !Number.isFinite(defaultRadius) || defaultRadius <= 0) {
    return 0.75;
  }

  const scale = Number(body.scale);
  if (!Number.isFinite(scale)) {
    return defaultRadius;
  }

  return defaultRadius * clamp(scale, 0.1, 10);
}

function getPlayerMountDistance(a, b) {
  const radiusA = getBodyCollisionRadius(a, 0.75);
  const radiusB = getBodyCollisionRadius(b, 0.75);
  return radiusA + radiusB + PLAYER_MOUNT_EXTRA_DISTANCE;
}

function canPlayersMountEachOther(a, b) {
  if (!a || !b) {
    return false;
  }
  return isWithinInteractDistance(a, b.position.x, b.position.y, b.position.z, getPlayerMountDistance(a, b));
}

function isWithinInteractDistance(player, x, y, z, maxDistance) {
  const dx = x - player.position.x;
  const dy = y - player.position.y;
  const dz = z - player.position.z;
  return Math.hypot(dx, dy, dz) <= maxDistance;
}

function enforceGroundContact(player, config) {
  if (player.position.y <= config.groundY) {
    return player.resolveGroundContact(config.groundY, config);
  }

  player.onGround = false;
  return false;
}

function isInsideTempleProtection(x, z) {
  return (
    x >= TEMPLE_PROTECTED_BOUNDS.minX &&
    x <= TEMPLE_PROTECTED_BOUNDS.maxX &&
    z >= TEMPLE_PROTECTED_BOUNDS.minZ &&
    z <= TEMPLE_PROTECTED_BOUNDS.maxZ
  );
}

function pickMeteorTarget(worldHalfExtent, blocksByKey) {
  const limit = Math.max(24, worldHalfExtent - 8);

  if (blocksByKey instanceof Map && blocksByKey.size > 0 && Math.random() < 0.75) {
    const candidates = [];
    for (const block of blocksByKey.values()) {
      if (isInsideTempleProtection(block.x, block.z)) {
        continue;
      }
      candidates.push(block);
    }

    if (candidates.length > 0) {
      const targetBlock = candidates[Math.floor(Math.random() * candidates.length)];
      return {
        x: targetBlock.x + randomRange(-1.6, 1.6),
        y: 0,
        z: targetBlock.z + randomRange(-1.6, 1.6),
      };
    }
  }

  for (let attempt = 0; attempt < 40; attempt += 1) {
    const x = randomRange(-limit, limit);
    const z = randomRange(-limit, limit);
    if (isInsideTempleProtection(x, z)) {
      continue;
    }
    return { x, y: randomRange(0, METEOR_TARGET_HEIGHT_JITTER), z };
  }

  return { x: limit, y: 0, z: limit };
}

function randomRange(min, max) {
  return min + (max - min) * Math.random();
}
