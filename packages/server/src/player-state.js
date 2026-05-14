export class PlayerState {
  constructor({
    playerId,
    position,
    velocity,
    onGround,
    name,
    jumpRequested,
    jumpCooldownRemaining,
    jetpackActive,
    parachuteActive,
    maxAirborneY,
    dead,
    deadTimerRemaining,
    movementLockRemaining,
    mountedOnPlayerId,
    moveX,
    moveZ,
    yaw,
    pitch,
    scale,
    avatar,
  }) {
    this.playerId = playerId;
    this.position = { ...position };
    this.velocity = { ...velocity };
    this.onGround = onGround;
    this.name = name;
    this.jumpRequested = jumpRequested;
    this.jumpCooldownRemaining = jumpCooldownRemaining;
    this.jetpackActive = jetpackActive;
    this.parachuteActive = parachuteActive;
    this.maxAirborneY = maxAirborneY;
    this.dead = dead;
    this.deadTimerRemaining = deadTimerRemaining;
    this.movementLockRemaining = Number.isFinite(movementLockRemaining) ? movementLockRemaining : 0;
    this.mountedOnPlayerId = mountedOnPlayerId ?? null;
    this.moveX = moveX;
    this.moveZ = moveZ;
    this.yaw = yaw;
    this.pitch = pitch;
    this.scale = normalizePlayerScale(scale);
    this.avatar = {
      color: normalizeAvatarColor(avatar?.color),
      pattern: sanitizeAvatarPattern(avatar?.pattern),
    };
  }

  static createInitial(playerId) {
    return new PlayerState({
      playerId,
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      onGround: true,
      name: undefined,
      jumpRequested: false,
      jumpCooldownRemaining: 0,
      jetpackActive: false,
      parachuteActive: false,
      maxAirborneY: 0,
      dead: false,
      deadTimerRemaining: 0,
      movementLockRemaining: 0,
      mountedOnPlayerId: null,
      moveX: 0,
      moveZ: 0,
      yaw: 0,
      pitch: 0,
      scale: 1,
      avatar: {
        color: "#3c74d4",
        pattern: "stripes",
      },
    });
  }

  setName(rawName) {
    if (typeof rawName !== "string") {
      return;
    }
    this.name = rawName.slice(0, 32);
  }

  setAvatar(rawAvatar) {
    if (!rawAvatar || typeof rawAvatar !== "object") {
      return;
    }
    this.avatar = {
      color: normalizeAvatarColor(rawAvatar.color),
      pattern: sanitizeAvatarPattern(rawAvatar.pattern),
    };
  }

  setScale(rawScale) {
    this.scale = normalizePlayerScale(rawScale);
  }

  requestJump() {
    this.jumpRequested = true;
  }

  applyInput(input) {
    if (this.dead) {
      return;
    }

    this.yaw = normalizeAngle(input.yaw);
    this.pitch = clamp(input.pitch, -Math.PI / 2, Math.PI / 2);
    if (this.movementLockRemaining > 0) {
      this.moveX = 0;
      this.moveZ = 0;
      this.jumpRequested = false;
      this.jetpackActive = false;
      this.parachuteActive = false;
      return;
    }
    if (this.mountedOnPlayerId !== null) {
      this.moveX = 0;
      this.moveZ = 0;
      this.jumpRequested = false;
      this.jetpackActive = false;
      this.parachuteActive = false;
      return;
    }
    const localX = clamp(input.moveX, -1, 1);
    const localZ = clamp(input.moveZ, -1, 1);
    const normalized = normalizeStick(localX, localZ);
    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);

    this.moveX = normalized.x * cosYaw + normalized.z * sinYaw;
    this.moveZ = normalized.x * sinYaw - normalized.z * cosYaw;
    this.jetpackActive = Boolean(input.jetpackActive);
    this.parachuteActive = Boolean(input.parachuteActive);

    if (input.jumpRequested) {
      this.requestJump();
    }
  }

  simulateTick(dtSeconds, config) {
    if (this.dead) {
      this.movementLockRemaining = 0;
      this.mountedOnPlayerId = null;
      this.moveX = 0;
      this.moveZ = 0;
      this.jumpRequested = false;
      this.jetpackActive = false;
      this.parachuteActive = false;
      this.velocity.x = 0;
      this.velocity.y = 0;
      this.velocity.z = 0;
      this.deadTimerRemaining = Math.max(0, this.deadTimerRemaining - dtSeconds);
      if (this.deadTimerRemaining <= 0) {
        this.respawn(config.respawnPosition ?? { x: 0, y: 0, z: 0 });
      }
      return;
    }

    this.movementLockRemaining = Math.max(0, this.movementLockRemaining - dtSeconds);
    if (this.movementLockRemaining > 0) {
      this.velocity.x = 0;
      this.velocity.z = 0;
    }

    if (this.onGround) {
      this.maxAirborneY = this.position.y;
    }

    const control = this.onGround ? 1 : config.airControl;
    const movementSpeedMultiplier = getScaleMovementSpeedMultiplier(this.scale);
    const accelStep = config.maxAcceleration * movementSpeedMultiplier * control * dtSeconds;

    this.velocity.x += this.moveX * accelStep;
    this.velocity.z += this.moveZ * accelStep;

    const friction = this.onGround ? config.friction : config.airFriction;
    applyHorizontalFriction(this.velocity, friction * dtSeconds);

    clampHorizontalSpeed(this.velocity, (config.maxBumpSpeed ?? config.maxSpeed) * movementSpeedMultiplier);

    const cooldown = Math.max(0, this.jumpCooldownRemaining - dtSeconds);
    this.jumpCooldownRemaining = cooldown;

    if (this.jumpRequested && this.onGround && this.jumpCooldownRemaining <= 0) {
      this.velocity.y = config.jumpSpeed * getScaleJumpMultiplier(this.scale);
      this.onGround = false;
      this.jumpCooldownRemaining = config.jumpCooldownSeconds;
    }
    this.jumpRequested = false;

    if (this.jetpackActive && !this.onGround) {
      this.velocity.y += config.jetpackAcceleration * dtSeconds;
      this.velocity.y = Math.min(this.velocity.y, config.jetpackMaxRiseSpeed);
    }

    this.velocity.y -= config.gravity * dtSeconds;
    if (this.parachuteActive && !this.onGround && this.velocity.y < 0) {
      this.velocity.y = Math.max(this.velocity.y, -config.parachuteFallSpeed);
    }
    this.velocity.y = Math.max(this.velocity.y, -config.maxFallSpeed);
    this.position.x += this.velocity.x * dtSeconds;
    this.position.y += this.velocity.y * dtSeconds;
    this.position.z += this.velocity.z * dtSeconds;
    this.maxAirborneY = Math.max(this.maxAirborneY, this.position.y);
    this.onGround = false;

    this.enforceWorldBounds(config);
  }

  enforceWorldBounds(config) {
    const boundedX = clamp(this.position.x, -config.worldHalfExtent, config.worldHalfExtent);
    if (boundedX !== this.position.x) {
      this.position.x = boundedX;
      this.velocity.x = 0;
    }

    const boundedZ = clamp(this.position.z, -config.worldHalfExtent, config.worldHalfExtent);
    if (boundedZ !== this.position.z) {
      this.position.z = boundedZ;
      this.velocity.z = 0;
    }
  }

  respawn(position = { x: 0, y: 0, z: 0 }) {
    this.position.x = Number(position.x) || 0;
    this.position.y = Number(position.y) || 0;
    this.position.z = Number(position.z) || 0;
    this.velocity.x = 0;
    this.velocity.y = 0;
    this.velocity.z = 0;
    this.moveX = 0;
    this.moveZ = 0;
    this.jumpRequested = false;
    this.jumpCooldownRemaining = 0;
    this.jetpackActive = false;
    this.parachuteActive = false;
    this.maxAirborneY = this.position.y;
    this.dead = false;
    this.deadTimerRemaining = 0;
    this.movementLockRemaining = 0;
    this.mountedOnPlayerId = null;
    this.onGround = true;
  }

  lockMovement(seconds) {
    if (seconds <= 0 || !Number.isFinite(seconds)) {
      return;
    }
    this.movementLockRemaining = Math.max(this.movementLockRemaining, seconds);
  }

  kill(config) {
    if (this.dead) {
      return false;
    }

    this.mountedOnPlayerId = null;
    this.velocity.x = 0;
    this.velocity.y = 0;
    this.velocity.z = 0;
    this.moveX = 0;
    this.moveZ = 0;
    this.jumpRequested = false;
    this.jumpCooldownRemaining = 0;
    this.jetpackActive = false;
    this.parachuteActive = false;
    this.onGround = true;
    this.dead = true;
    this.deadTimerRemaining = config.deathDurationSeconds;
    this.movementLockRemaining = 0;
    return true;
  }

  resolveGroundContact(surfaceY, config) {
    const impactSpeed = this.velocity.y < 0 ? -this.velocity.y : 0;
    const fallDistance = this.maxAirborneY - surfaceY;

    this.position.y = surfaceY;
    if (this.velocity.y < 0) {
      this.velocity.y = 0;
    }
    this.onGround = true;
    this.maxAirborneY = surfaceY;

    return (
      fallDistance >= config.fatalFallMinHeight &&
      impactSpeed >= config.fatalLandingSpeed
    );
  }

  toJSON() {
    return {
      playerId: this.playerId,
      position: this.position,
      velocity: this.velocity,
      onGround: this.onGround,
      jetpackActive: this.jetpackActive,
      parachuteActive: this.parachuteActive,
      dead: this.dead,
      deadTimerRemaining: this.deadTimerRemaining,
      mountedOnPlayerId: this.mountedOnPlayerId,
      name: this.name,
      yaw: this.yaw,
      pitch: this.pitch,
      scale: this.scale,
      avatar: this.avatar,
    };
  }

  dismountFromPlayer() {
    if (this.mountedOnPlayerId === null) {
      return false;
    }
    this.mountedOnPlayerId = null;
    return true;
  }
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(min, Math.min(max, value));
}

function normalizeAngle(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const wrapped = ((value + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return wrapped;
}

function applyHorizontalFriction(velocity, amount) {
  const speed = Math.hypot(velocity.x, velocity.z);
  if (speed === 0) {
    return;
  }
  const reduced = Math.max(0, speed - amount);
  if (reduced === 0) {
    velocity.x = 0;
    velocity.z = 0;
    return;
  }
  const scale = reduced / speed;
  velocity.x *= scale;
  velocity.z *= scale;
}

function clampHorizontalSpeed(velocity, maxSpeed) {
  const horizontalSpeed = Math.hypot(velocity.x, velocity.z);
  if (horizontalSpeed <= maxSpeed) {
    return;
  }
  const scale = maxSpeed / horizontalSpeed;
  velocity.x *= scale;
  velocity.z *= scale;
}

function normalizeStick(x, z) {
  const length = Math.hypot(x, z);
  if (length <= 1 || length === 0) {
    return { x, z };
  }
  return { x: x / length, z: z / length };
}

function normalizeAvatarColor(rawColor) {
  if (typeof rawColor !== "string") {
    return "#3c74d4";
  }
  const trimmed = rawColor.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return "#3c74d4";
}

function normalizePlayerScale(rawScale) {
  if (!Number.isFinite(rawScale)) {
    return 1;
  }
  return clamp(rawScale, 0.1, 10);
}

function getScaleJumpMultiplier(rawScale) {
  const scale = normalizePlayerScale(rawScale);
  if (scale < 1) {
    return 1 + (1 - scale) * 0.25;
  }
  return Math.sqrt(scale);
}

function getScaleMovementSpeedMultiplier(rawScale) {
  const scale = normalizePlayerScale(rawScale);
  if (scale < 1) {
    return 0.8 + scale * 0.2;
  }
  return Math.sqrt(scale);
}

function sanitizeAvatarPattern(rawPattern) {
  if (rawPattern === "stripes" || rawPattern === "checker" || rawPattern === "none") {
    return rawPattern;
  }
  return "stripes";
}
