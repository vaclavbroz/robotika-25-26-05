const PENGUIN_ID = "mr-penguin";
const PENGUIN_MOVE_SPEED = 2.1;
const PENGUIN_TURN_SPEED = 2.7;
const PENGUIN_WANDER_RADIUS = 110;
const PENGUIN_IDLE_MIN = 0.8;
const PENGUIN_IDLE_MAX = 2.2;
const PENGUIN_WALK_MIN = 1.6;
const PENGUIN_WALK_MAX = 4.4;

export class PenguinState {
  constructor({
    entityId = PENGUIN_ID,
    position = { x: 4, y: 0, z: -6 },
    yaw = Math.PI * 0.35,
    targetYaw = Math.PI * 0.35,
    state = "idle",
    stateTimer = 1.2,
    home = { x: 4, z: -6 },
  } = {}) {
    this.entityId = entityId;
    this.position = { ...position };
    this.yaw = yaw;
    this.targetYaw = targetYaw;
    this.state = state;
    this.stateTimer = stateTimer;
    this.home = { ...home };
  }

  static createInitial() {
    return new PenguinState();
  }

  simulateTick(dtSeconds, config) {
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
  }

  toJSON() {
    return {
      entityId: this.entityId,
      kind: "penguin",
      position: this.position,
      yaw: this.yaw,
      state: this.state,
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
