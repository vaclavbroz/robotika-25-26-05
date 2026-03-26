const PENGUIN_ID = "mr-penguin";
const PENGUIN_MOVE_SPEED = 2.1;
const PENGUIN_TURN_SPEED = 2.7;
const PENGUIN_WANDER_RADIUS = 110;
const PENGUIN_IDLE_MIN = 0.8;
const PENGUIN_IDLE_MAX = 2.2;
const PENGUIN_WALK_MIN = 1.6;
const PENGUIN_WALK_MAX = 4.4;
const PENGUIN_CHASE_SPEED = 4.8;
const PENGUIN_CHASE_TURN_SPEED = 8.2;
const PENGUIN_KILL_DISTANCE = 1.45;
const PENGUIN_INFLATE_DURATION = 1.2;
const PENGUIN_RESPAWN_DELAY = 5.0;
const PICKUP_DISTANCE = 3.1;
const HELD_OFFSET_FORWARD = 1.15;
const HELD_OFFSET_HEIGHT = 0.62;

export class PenguinState {
  constructor({
    entityId = PENGUIN_ID,
    position = { x: 4, y: 0, z: -6 },
    yaw = Math.PI * 0.35,
    targetYaw = Math.PI * 0.35,
    state = "idle",
    stateTimer = 1.2,
    home = { x: 4, z: -6 },
    heldByPlayerId = null,
    angerTargetPlayerId = null,
    pendingRespawnTargetPlayerId = null,
  } = {}) {
    this.entityId = entityId;
    this.position = { ...position };
    this.yaw = yaw;
    this.targetYaw = targetYaw;
    this.state = state;
    this.stateTimer = stateTimer;
    this.home = { ...home };
    this.heldByPlayerId = heldByPlayerId;
    this.angerTargetPlayerId = angerTargetPlayerId;
    this.pendingRespawnTargetPlayerId = pendingRespawnTargetPlayerId;
  }

  static createInitial() {
    return new PenguinState();
  }

  simulateTick(dtSeconds, config, playersById = new Map()) {
    if (this.state === "inflating") {
      this.stateTimer -= dtSeconds;
      if (this.stateTimer <= 0) {
        this.state = "exploded";
        this.stateTimer = PENGUIN_RESPAWN_DELAY;
      }
      return null;
    }

    if (this.state === "exploded") {
      this.stateTimer -= dtSeconds;
      if (this.stateTimer <= 0) {
        this.respawnForRevenge(playersById);
      }
      return null;
    }

    if (this.heldByPlayerId) {
      const holder = playersById.get(this.heldByPlayerId);
      if (!holder) {
        this.drop();
      } else {
        this.followHolder(holder, config);
        return null;
      }
    }

    if (this.angerTargetPlayerId) {
      const target = playersById.get(this.angerTargetPlayerId);
      if (!target) {
        this.angerTargetPlayerId = null;
        this.state = "idle";
      } else {
        const dx = target.position.x - this.position.x;
        const dy = target.position.y - this.position.y;
        const dz = target.position.z - this.position.z;
        const distance = Math.hypot(dx, dy, dz);
        this.targetYaw = Math.atan2(dx, dz);
        this.yaw = rotateTowards(this.yaw, this.targetYaw, PENGUIN_CHASE_TURN_SPEED * dtSeconds);
        this.state = "chase";

        if (distance <= PENGUIN_KILL_DISTANCE) {
          return { type: "killedPlayer", playerId: target.playerId };
        }

        this.position.x += Math.sin(this.yaw) * PENGUIN_CHASE_SPEED * dtSeconds;
        this.position.z += Math.cos(this.yaw) * PENGUIN_CHASE_SPEED * dtSeconds;
        this.position.x = clamp(this.position.x, -config.worldHalfExtent, config.worldHalfExtent);
        this.position.z = clamp(this.position.z, -config.worldHalfExtent, config.worldHalfExtent);
        this.position.y = 0;
        return null;
      }
    }

    this.stateTimer -= dtSeconds;
    if (this.stateTimer <= 0) {
      if (this.state === "idle") {
        const angle = Math.random() * Math.PI * 2;
        const homeYaw = Math.atan2(this.home.x - this.position.x, this.home.z - this.position.z);
        this.targetYaw = lerpAngle(angle, homeYaw, 0.28);
        this.state = "walk";
        this.stateTimer = lerp(PENGUIN_WALK_MIN, PENGUIN_WALK_MAX, Math.random());
      } else {
        this.state = "idle";
        this.stateTimer = lerp(PENGUIN_IDLE_MIN, PENGUIN_IDLE_MAX, Math.random());
      }
    }

    const dxHome = this.position.x - this.home.x;
    const dzHome = this.position.z - this.home.z;
    if (Math.hypot(dxHome, dzHome) > PENGUIN_WANDER_RADIUS) {
      this.targetYaw = Math.atan2(-dxHome, -dzHome);
      this.state = "walk";
      this.stateTimer = Math.max(this.stateTimer, 1.4);
    }

    this.yaw = rotateTowards(this.yaw, this.targetYaw, PENGUIN_TURN_SPEED * dtSeconds);

    if (this.state === "walk") {
      this.position.x += Math.sin(this.yaw) * PENGUIN_MOVE_SPEED * dtSeconds;
      this.position.z += Math.cos(this.yaw) * PENGUIN_MOVE_SPEED * dtSeconds;
    }

    this.position.x = clamp(this.position.x, -config.worldHalfExtent, config.worldHalfExtent);
    this.position.z = clamp(this.position.z, -config.worldHalfExtent, config.worldHalfExtent);
    this.position.y = 0;
    return null;
  }

  toggleHeldBy(player) {
    if (!player) {
      return false;
    }

    if (this.heldByPlayerId === player.playerId) {
      this.dropNearPlayer(player);
      return true;
    }

    if (this.heldByPlayerId) {
      return false;
    }

    const dx = this.position.x - player.position.x;
    const dz = this.position.z - player.position.z;
    if (Math.hypot(dx, dz) > PICKUP_DISTANCE) {
      return false;
    }

    this.heldByPlayerId = player.playerId;
    this.state = "held";
    this.followHolder(player);
    return true;
  }

  onPlayerRemoved(playerId) {
    if (this.heldByPlayerId === playerId) {
      this.drop();
    }
    if (this.angerTargetPlayerId === playerId) {
      this.angerTargetPlayerId = null;
      this.state = "idle";
    }
    if (this.pendingRespawnTargetPlayerId === playerId) {
      this.pendingRespawnTargetPlayerId = null;
    }
  }

  angerByPlayer(player) {
    if (!player) {
      return false;
    }

    this.heldByPlayerId = null;
    this.angerTargetPlayerId = null;
    this.pendingRespawnTargetPlayerId = player.playerId;
    this.state = "inflating";
    this.stateTimer = PENGUIN_INFLATE_DURATION;
    return true;
  }

  followHolder(player, config) {
    const sinYaw = Math.sin(player.yaw);
    const cosYaw = Math.cos(player.yaw);
    this.position.x = player.position.x + sinYaw * HELD_OFFSET_FORWARD;
    this.position.z = player.position.z - cosYaw * HELD_OFFSET_FORWARD;
    this.position.y = (config?.groundY ?? 0) + HELD_OFFSET_HEIGHT;
    this.yaw = player.yaw;
    this.targetYaw = player.yaw;
    this.state = "held";
  }

  dropNearPlayer(player) {
    const sinYaw = Math.sin(player.yaw);
    const cosYaw = Math.cos(player.yaw);
    this.heldByPlayerId = null;
    this.position.x = player.position.x + sinYaw * (HELD_OFFSET_FORWARD + 0.55);
    this.position.z = player.position.z - cosYaw * (HELD_OFFSET_FORWARD + 0.55);
    this.position.y = 0;
    this.yaw = player.yaw;
    this.targetYaw = player.yaw;
    this.state = "idle";
    this.stateTimer = lerp(PENGUIN_IDLE_MIN, PENGUIN_IDLE_MAX, Math.random());
  }

  drop() {
    this.heldByPlayerId = null;
    this.position.y = 0;
    this.state = "idle";
    this.stateTimer = lerp(PENGUIN_IDLE_MIN, PENGUIN_IDLE_MAX, Math.random());
  }

  onTargetKilled() {
    this.angerTargetPlayerId = null;
    this.pendingRespawnTargetPlayerId = null;
    this.state = "idle";
    this.stateTimer = lerp(PENGUIN_IDLE_MIN, PENGUIN_IDLE_MAX, Math.random());
  }

  respawnForRevenge(playersById) {
    this.position.x = this.home.x;
    this.position.y = 0;
    this.position.z = this.home.z;
    this.yaw = Math.PI * 0.35;
    this.targetYaw = this.yaw;
    const targetStillExists =
      typeof this.pendingRespawnTargetPlayerId === "string" && playersById.has(this.pendingRespawnTargetPlayerId);
    this.angerTargetPlayerId = targetStillExists ? this.pendingRespawnTargetPlayerId : null;
    this.pendingRespawnTargetPlayerId = targetStillExists ? this.pendingRespawnTargetPlayerId : null;
    this.state = this.angerTargetPlayerId ? "chase" : "idle";
    this.stateTimer = this.angerTargetPlayerId
      ? 0
      : lerp(PENGUIN_IDLE_MIN, PENGUIN_IDLE_MAX, Math.random());
  }

  toJSON() {
    return {
      entityId: this.entityId,
      kind: "penguin",
      position: this.position,
      yaw: this.yaw,
      state: this.state,
      heldByPlayerId: this.heldByPlayerId,
      angerTargetPlayerId: this.angerTargetPlayerId,
      stateTimer: this.stateTimer,
    };
  }
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  const delta = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + delta * t;
}

function rotateTowards(current, target, maxDelta) {
  const delta = Math.atan2(Math.sin(target - current), Math.cos(target - current));
  if (Math.abs(delta) <= maxDelta) {
    return target;
  }
  return current + Math.sign(delta) * maxDelta;
}
