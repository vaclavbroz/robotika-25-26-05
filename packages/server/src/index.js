import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WorldState } from "./world-state.js";

const TICK_HZ = 20;
const tickMs = Math.round(1000 / TICK_HZ);
const SIM_DT_SECONDS = 1 / TICK_HZ;
const SNAPSHOT_INTERVAL_TICKS = TICK_HZ;
const INPUT_BUTTON_JUMP = 1 << 0;
const INPUT_BUTTON_FORWARD = 1 << 1;
const INPUT_BUTTON_BACKWARD = 1 << 2;
const INPUT_BUTTON_LEFT = 1 << 3;
const INPUT_BUTTON_RIGHT = 1 << 4;
const INPUT_BUTTON_JETPACK = 1 << 5;
const INPUT_BUTTON_PARACHUTE = 1 << 6;
const SIMULATION_CONFIG = {
  gravity: 24.0,
  jumpSpeed: 8.0,
  jumpCooldownSeconds: 0.35,
  deathDurationSeconds: 5.0,
  jetpackAcceleration: 34.0,
  jetpackMaxRiseSpeed: 9.5,
  parachuteFallSpeed: 5.2,
  groundY: 0,
  fatalFallMinHeight: 16.0,
  fatalLandingSpeed: 18.0,
  maxAcceleration: 55.0,
  maxSpeed: 9.0,
  maxBumpSpeed: 13.0,
  maxFallSpeed: 42.0,
  airControl: 0.35,
  friction: 16.0,
  airFriction: 2.0,
  worldHalfExtent: 248.0,
  respawnPosition: { x: 0, y: 0, z: 24 },
  playerCollisionRadius: 0.75,
  playerCollisionRestitution: 0.93,
  playerCollisionIterations: 3,
};
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const PORT = Number(process.env.PORT || 9005);
const REQUESTED_HOST = process.env.HOST || "0.0.0.0";
const CLIENT_PORT = Number(process.env.CLIENT_PORT || 8005);
const DEV_AUTO_RESTART = process.env.DEV_AUTO_RESTART === "1";
const DEV_RESTART_NOTICE_MS = Number(process.env.DEV_RESTART_NOTICE_MS || 1400);
const DEV_RESTART_SHUTDOWN_GRACE_MS = 250;
const QUIET_STARTUP_LOGS = process.env.QUIET_STARTUP_LOGS === "1";
const TEMPLE_BOT_ID = "bot-temple-guard";
const TEMPLE_BOT_POSITION = Object.freeze({ x: 0, y: 0, z: 11.6 });
const TEMPLE_BOT_AVATAR = Object.freeze({ color: "#000000", pattern: "none" });
const PILOT_BOT_ID = "bot-pilot-random";
const PILOT_BOT_NAME = "pilot";
const PILOT_BOT_PATTERNS = Object.freeze(["stripes", "checker"]);
const PILOT_BOT_SPAWN_RADIUS_MIN = 24;
const PILOT_BOT_SPAWN_RADIUS_MAX = 65;
const PILOT_BOT_PATROL_RADIUS_MIN = 24;
const PILOT_BOT_PATROL_RADIUS_MAX = 70;
const PILOT_BOT_DIRECTION_EPSILON = 0.45;
const PILOT_BOT_TURN_CHANCE = 0.018;
const PILOT_BOT_TURN_SPEED = 6.0;
const PILOT_BOT_TARGET_JITTER_DEG = Math.PI * 0.12;
const PILOT_BOT_MIN_STRIDE = 0.22;
const PILOT_BOT_MAX_STRIDE = 0.4;
const PILOT_BOT_MIN_SCALE = 0.1;
const PILOT_BOT_MAX_SCALE = 10;
const PILOT_BOT_IGNORE_PLAYER_SCALE_MAX = 0.3;
const PILOT_BOT_MOUNT_DURATION_TICKS = TICK_HZ * 60;
const PILOT_BOT_PLAYER_SCAN_INTERVAL_TICKS = TICK_HZ * 60 * 3;
const PILOT_BOT_TARGET_TTL_MIN_TICKS = 130;
const PILOT_BOT_TARGET_TTL_MAX_TICKS = 220;

const world = new WorldState();
const socketsByPlayerId = new Map();
const lastSentPlayerStateById = new Map();
const pilotBotState = {
  targetX: 0,
  targetZ: 0,
  ticksUntilTargetChange: 0,
  ticksUntilPlayerScan: 0,
  followPlayerId: null,
  mountedTicksRemaining: 0,
  orbitAngle: Math.random() * Math.PI * 2,
  orbitRadius: (PILOT_BOT_PATROL_RADIUS_MIN + PILOT_BOT_PATROL_RADIUS_MAX) / 2,
};
spawnTempleBot();
spawnPilotBot();
let lastSentPenguinState = "";
let lastSentBlocksState = "";
let lastSentMeteorStormEnabled = false;
let lastSentWeather = "";

const server = createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, tick: world.tick, players: world.getPlayerCount() }));
    return;
  }

  res.writeHead(404);
  res.end();
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  const upgrade = req.headers.upgrade;

  if (typeof key !== "string" || upgrade?.toLowerCase() !== "websocket") {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return;
  }

  const acceptKey = createHash("sha1").update(key + WS_GUID).digest("base64");
  const headers = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptKey}`,
    "\r\n",
  ];
  socket.write(headers.join("\r\n"));

  const connection = createConnection(socket);
  initPlayerSession(connection);
});

startServer();

const simulationTimer = setInterval(() => {
  updatePilotBot();
  world.simulateTick(SIM_DT_SECONDS, SIMULATION_CONFIG);
  enforceTempleBotState();
  broadcastReplicationUpdate();
  broadcastCollisionEvents();
}, tickMs);

let shuttingDown = false;

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

function shutdown(exitCode) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  clearInterval(simulationTimer);

  if (DEV_AUTO_RESTART) {
    broadcastJson({
      type: "serverRestarting",
      delayMs: DEV_RESTART_NOTICE_MS,
      message: "Server update in progress. Reconnecting soon.",
    });
    setTimeout(closeSocketsAndExit, DEV_RESTART_SHUTDOWN_GRACE_MS).unref();
    return;
  }

  closeSocketsAndExit();

  function closeSocketsAndExit() {
    for (const connection of socketsByPlayerId.values()) {
      connection.closed = true;
      if (!connection.socket.destroyed) {
        connection.socket.end();
        connection.socket.destroy();
      }
    }
    socketsByPlayerId.clear();
    lastSentPlayerStateById.clear();
    lastSentPenguinState = "";
    lastSentBlocksState = "";

    server.close(() => {
      process.exit(exitCode);
    });

    setTimeout(() => {
      process.exit(exitCode);
    }, 1000).unref();
  }
}

function initPlayerSession(connection) {
  const playerId = randomUUID();
  const playerState = world.createPlayer(playerId);
  playerState.respawn(SIMULATION_CONFIG.respawnPosition);
  socketsByPlayerId.set(playerId, connection);
  connection.playerId = playerId;

  const snapshot = world.createSnapshot();

  connection.sendJson({
    type: "welcome",
    playerId,
    tickRate: TICK_HZ,
    snapshot,
  });

  broadcastJson(
    {
      type: "spawn",
      playerId,
      state: playerState,
    },
    { excludePlayerId: playerId },
  );

  console.log(`[server] connected playerId=${playerId} players=${world.getPlayerCount()}`);
}

function spawnTempleBot() {
  const existingBot = world.getPlayer(TEMPLE_BOT_ID);
  if (!existingBot) {
    const createdBot = world.createPlayer(TEMPLE_BOT_ID);
    createdBot.setName("");
    createdBot.setAvatar(TEMPLE_BOT_AVATAR);
    createdBot.respawn(TEMPLE_BOT_POSITION);
    createdBot.onGround = true;
    return createdBot;
  }

  if (existingBot.dead) {
    existingBot.respawn(TEMPLE_BOT_POSITION);
    existingBot.onGround = true;
  }
  return existingBot;
}

function spawnPilotBot() {
  const existingBot = world.getPlayer(PILOT_BOT_ID);
  if (!existingBot) {
    const createdBot = world.createPlayer(PILOT_BOT_ID);
    createdBot.setName(PILOT_BOT_NAME);
    createdBot.setAvatar(makeRandomPilotBotAvatar());
    createdBot.setScale(randomPilotBotScale());
    createdBot.respawn(pickPilotBotSpawnPosition());
    createdBot.onGround = true;
    pilotBotState.followPlayerId = null;
    pilotBotState.ticksUntilPlayerScan = 0;
    pilotBotState.mountedTicksRemaining = 0;
    assignPilotBotTarget(createdBot);
    return createdBot;
  }

  if (existingBot.name !== PILOT_BOT_NAME) {
    existingBot.setName(PILOT_BOT_NAME);
  }
  return existingBot;
}

function updatePilotBot() {
  const pilotBot = world.getPlayer(PILOT_BOT_ID);
  if (!pilotBot) {
    spawnPilotBot();
    return;
  }

  if (pilotBot.dead) {
    pilotBot.setAvatar(makeRandomPilotBotAvatar());
    pilotBot.setName(PILOT_BOT_NAME);
    pilotBot.setScale(randomPilotBotScale());
    pilotBot.respawn(pickPilotBotSpawnPosition());
    pilotBot.onGround = true;
    pilotBotState.followPlayerId = null;
    pilotBotState.ticksUntilPlayerScan = 0;
    pilotBotState.mountedTicksRemaining = 0;
    assignPilotBotTarget(pilotBot);
    return;
  }

  if (pilotBot.name !== PILOT_BOT_NAME) {
    pilotBot.setName(PILOT_BOT_NAME);
  }

  if (
    !isValidPilotBotColor(pilotBot.avatar?.color) ||
    !isValidPilotBotPattern(pilotBot.avatar?.pattern)
  ) {
    pilotBot.setAvatar(makeRandomPilotBotAvatar());
    pilotBotState.followPlayerId = null;
    pilotBotState.mountedTicksRemaining = 0;
    assignPilotBotTarget(pilotBot);
  }

  if (pilotBot.mountedOnPlayerId) {
    pilotBotState.mountedTicksRemaining -= 1;
    if (pilotBotState.mountedTicksRemaining <= 0) {
      world.dismountPlayer(pilotBot.playerId);
      pilotBotState.followPlayerId = null;
      pilotBotState.mountedTicksRemaining = 0;
      pilotBotState.ticksUntilPlayerScan = PILOT_BOT_PLAYER_SCAN_INTERVAL_TICKS;
      assignPilotBotTarget(pilotBot);
      return;
    }
    pilotBot.moveX = 0;
    pilotBot.moveZ = 0;
    pilotBot.jumpRequested = false;
    pilotBot.jetpackActive = false;
    pilotBot.parachuteActive = false;
    pilotBotState.followPlayerId = pilotBot.mountedOnPlayerId;
    return;
  }

  if (pilotBotState.mountedTicksRemaining > 0) {
    pilotBotState.followPlayerId = null;
    pilotBotState.mountedTicksRemaining = 0;
    pilotBotState.ticksUntilPlayerScan = PILOT_BOT_PLAYER_SCAN_INTERVAL_TICKS;
    assignPilotBotTarget(pilotBot);
  }

  if (pilotBotState.ticksUntilPlayerScan > 0) {
    pilotBotState.ticksUntilPlayerScan -= 1;
  } else if (!pilotBotState.followPlayerId) {
    pilotBotState.followPlayerId = findNearestRealPlayerForPilotBot(pilotBot)?.playerId ?? null;
  }

  if (pilotBotState.followPlayerId) {
    const targetPlayer = world.getPlayer(pilotBotState.followPlayerId);
    if (
      !targetPlayer ||
      targetPlayer.dead ||
      !socketsByPlayerId.has(targetPlayer.playerId) ||
      isPlayerTooSmallForPilotBot(targetPlayer)
    ) {
      pilotBotState.followPlayerId = null;
      assignPilotBotTarget(pilotBot);
    } else if (movePilotBotTowardPlayer(pilotBot, targetPlayer)) {
      return;
    }
  }

  if (
    pilotBotState.ticksUntilTargetChange <= 0 ||
    Math.random() < PILOT_BOT_TURN_CHANCE
  ) {
    assignPilotBotTarget(pilotBot);
  }

  pilotBotState.ticksUntilTargetChange -= 1;

  movePilotBotTowardTarget(pilotBot);
}

function movePilotBotTowardTarget(pilotBot) {
  const targetX = pilotBotState.targetX;
  const targetZ = pilotBotState.targetZ;
  const dx = targetX - pilotBot.position.x;
  const dz = targetZ - pilotBot.position.z;
  const distance = Math.hypot(dx, dz);

  if (!Number.isFinite(dx) || !Number.isFinite(dz) || distance < PILOT_BOT_DIRECTION_EPSILON) {
    assignPilotBotTarget(pilotBot);
    pilotBot.moveX = 0;
    pilotBot.moveZ = 0;
    return;
  }

  const normalizedX = dx / distance;
  const normalizedZ = dz / distance;
  const stride = PILOT_BOT_MIN_STRIDE + Math.random() * (PILOT_BOT_MAX_STRIDE - PILOT_BOT_MIN_STRIDE);
  turnPilotBotToward(pilotBot, Math.atan2(normalizedX, -normalizedZ));
  pilotBot.moveX = Math.sin(pilotBot.yaw) * stride;
  pilotBot.moveZ = -Math.cos(pilotBot.yaw) * stride;
  pilotBot.moveX = clampPilotMovement(pilotBot.moveX);
  pilotBot.moveZ = clampPilotMovement(pilotBot.moveZ);
  pilotBot.jumpRequested = false;
  pilotBot.jetpackActive = false;
  pilotBot.parachuteActive = false;
}

function movePilotBotTowardPlayer(pilotBot, targetPlayer) {
  if (world.sitOnPlayer(pilotBot.playerId, targetPlayer.playerId)) {
    pilotBotState.followPlayerId = targetPlayer.playerId;
    pilotBotState.mountedTicksRemaining = PILOT_BOT_MOUNT_DURATION_TICKS;
    return true;
  }

  const dx = targetPlayer.position.x - pilotBot.position.x;
  const dz = targetPlayer.position.z - pilotBot.position.z;
  const distance = Math.hypot(dx, dz);
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || distance < PILOT_BOT_DIRECTION_EPSILON) {
    pilotBot.moveX = 0;
    pilotBot.moveZ = 0;
    return true;
  }

  const normalizedX = dx / distance;
  const normalizedZ = dz / distance;
  const stride = PILOT_BOT_MIN_STRIDE + Math.random() * (PILOT_BOT_MAX_STRIDE - PILOT_BOT_MIN_STRIDE);
  turnPilotBotToward(pilotBot, Math.atan2(normalizedX, -normalizedZ));
  pilotBot.moveX = clampPilotMovement(Math.sin(pilotBot.yaw) * stride);
  pilotBot.moveZ = clampPilotMovement(-Math.cos(pilotBot.yaw) * stride);
  pilotBot.jumpRequested = false;
  pilotBot.jetpackActive = false;
  pilotBot.parachuteActive = false;
  return true;
}

function assignPilotBotTarget(pilotBot) {
  const centerX = TEMPLE_BOT_POSITION.x;
  const centerZ = TEMPLE_BOT_POSITION.z;
  const currentX = Number.isFinite(pilotBot.position?.x) ? pilotBot.position.x : centerX;
  const currentZ = Number.isFinite(pilotBot.position?.z) ? pilotBot.position.z : centerZ;
  const currentAngle = Math.atan2(currentZ - centerZ, currentX - centerX);
  const orbitStep = (Math.random() * 0.55 + 0.35) * randomSignedOneOrMinusOne();
  const orbitAngle = currentAngle + orbitStep;
  pilotBotState.orbitAngle = orbitAngle;
  pilotBotState.orbitRadius = randomInRange(PILOT_BOT_PATROL_RADIUS_MIN, PILOT_BOT_PATROL_RADIUS_MAX);
  const finalAngle = orbitAngle + randomSignedOneOrMinusOne() * PILOT_BOT_TARGET_JITTER_DEG;
  let nextX = centerX + Math.cos(finalAngle) * pilotBotState.orbitRadius;
  let nextZ = centerZ + Math.sin(finalAngle) * pilotBotState.orbitRadius;

  if (!Number.isFinite(nextX)) {
    nextX = centerX;
  }
  if (!Number.isFinite(nextZ)) {
    nextZ = centerZ;
  }

  const halfExtent = Number.isFinite(SIMULATION_CONFIG.worldHalfExtent) ? SIMULATION_CONFIG.worldHalfExtent - 2 : 246;
  pilotBotState.targetX = clampPilotPosition(nextX, -halfExtent, halfExtent);
  pilotBotState.targetZ = clampPilotPosition(nextZ, -halfExtent, halfExtent);
  pilotBotState.ticksUntilTargetChange =
    PILOT_BOT_TARGET_TTL_MIN_TICKS + Math.floor(Math.random() * (PILOT_BOT_TARGET_TTL_MAX_TICKS - PILOT_BOT_TARGET_TTL_MIN_TICKS));
}

function pickPilotBotSpawnPosition() {
  const centerX = TEMPLE_BOT_POSITION.x;
  const centerZ = TEMPLE_BOT_POSITION.z;
  const radius = randomInRange(PILOT_BOT_SPAWN_RADIUS_MIN, PILOT_BOT_SPAWN_RADIUS_MAX);
  const angle = Math.random() * Math.PI * 2;
  const x = centerX + Math.cos(angle) * radius;
  const z = centerZ + Math.sin(angle) * radius;
  const halfExtent = Number.isFinite(SIMULATION_CONFIG.worldHalfExtent) ? SIMULATION_CONFIG.worldHalfExtent - 2 : 246;
  return {
    x: clampPilotPosition(x, -halfExtent, halfExtent),
    y: 0,
    z: clampPilotPosition(z, -halfExtent, halfExtent),
  };
}

function makeRandomPilotBotAvatar() {
  const color = randomHexColor();
  const pattern = PILOT_BOT_PATTERNS[Math.floor(Math.random() * PILOT_BOT_PATTERNS.length)];
  return { color, pattern };
}

function randomSignedOneOrMinusOne() {
  return Math.random() < 0.5 ? -1 : 1;
}

function randomPilotBotScale() {
  return randomInRange(PILOT_BOT_MIN_SCALE, PILOT_BOT_MAX_SCALE);
}

function turnPilotBotToward(pilotBot, targetYaw) {
  const currentYaw = Number.isFinite(pilotBot.yaw) ? pilotBot.yaw : targetYaw;
  pilotBot.yaw = rotateTowardsAngle(currentYaw, targetYaw, PILOT_BOT_TURN_SPEED * SIM_DT_SECONDS);
}

function findNearestRealPlayerForPilotBot(pilotBot) {
  let nearestPlayer = null;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const playerId of socketsByPlayerId.keys()) {
    const player = world.getPlayer(playerId);
    if (!player || player.dead) {
      continue;
    }
    if (isPlayerTooSmallForPilotBot(player)) {
      continue;
    }

    const dx = player.position.x - pilotBot.position.x;
    const dz = player.position.z - pilotBot.position.z;
    const distance = Math.hypot(dx, dz);
    if (!Number.isFinite(distance) || distance > nearestDistance) {
      continue;
    }

    nearestPlayer = player;
    nearestDistance = distance;
  }

  return nearestPlayer;
}

function isPlayerTooSmallForPilotBot(player) {
  const scale = Number(player?.scale);
  return Number.isFinite(scale) && scale <= PILOT_BOT_IGNORE_PLAYER_SCALE_MAX;
}

function clampPilotMovement(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(-1, Math.min(1, value));
}

function isValidPilotBotPattern(pattern) {
  return PILOT_BOT_PATTERNS.includes(pattern);
}

function isValidPilotBotColor(color) {
  return typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color);
}

function randomInRange(min, max) {
  return min + Math.random() * (max - min);
}

function rotateTowardsAngle(current, target, maxDelta) {
  const delta = Math.atan2(Math.sin(target - current), Math.cos(target - current));
  if (Math.abs(delta) <= maxDelta) {
    return target;
  }
  return current + Math.sign(delta) * maxDelta;
}

function clampPilotPosition(value, min, max) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(min, Math.min(max, value));
}

function randomHexColor() {
  const value = Math.floor(Math.random() * 0xffffff);
  return `#${value.toString(16).padStart(6, "0")}`;
}

function enforceTempleBotState() {
  let bot = world.getPlayer(TEMPLE_BOT_ID);
  if (!bot) {
    bot = spawnTempleBot();
    if (!bot) {
      return;
    }
  }

  if (bot.name !== "") {
    bot.setName("");
  }
  if (bot.avatar.color !== TEMPLE_BOT_AVATAR.color || bot.avatar.pattern !== TEMPLE_BOT_AVATAR.pattern) {
    bot.setAvatar(TEMPLE_BOT_AVATAR);
  }
  if (bot.dead) {
    bot.respawn(TEMPLE_BOT_POSITION);
    bot.onGround = true;
  }
}

function cleanupPlayerSession(connection) {
  if (connection.closed) {
    return;
  }

  connection.closed = true;
  const { playerId } = connection;
  if (!playerId) {
    return;
  }

  const removedPlayer = world.removePlayer(playerId);
  socketsByPlayerId.delete(playerId);

  if (removedPlayer) {
    broadcastJson({ type: "despawn", playerId }, { excludePlayerId: playerId });
    lastSentPlayerStateById.delete(playerId);
    console.log(`[server] disconnected playerId=${playerId} players=${world.getPlayerCount()}`);
  }
}

function broadcastReplicationUpdate() {
  if (world.tick % SNAPSHOT_INTERVAL_TICKS === 0) {
    const snapshot = world.createSnapshot();
    for (const state of snapshot.players) {
      if (!state || typeof state.playerId !== "string") {
        continue;
      }
      lastSentPlayerStateById.set(state.playerId, JSON.stringify(state));
    }
    lastSentPenguinState = JSON.stringify(snapshot.penguin);
    lastSentBlocksState = JSON.stringify(snapshot.blocks);
    lastSentMeteorStormEnabled = snapshot.meteorStormEnabled;
    lastSentWeather = snapshot.weather ?? "";
    broadcastJson({
      type: "snapshot",
      tick: snapshot.tick,
      players: snapshot.players,
      blocks: snapshot.blocks,
      penguin: snapshot.penguin,
      meteorStormEnabled: snapshot.meteorStormEnabled,
      weather: snapshot.weather,
      meteorImpacts: snapshot.meteorImpacts,
    });
    return;
  }

  const changedPlayers = [];
  for (const [playerId, player] of world.players) {
    const serializedState = JSON.stringify(player);
    if (serializedState === lastSentPlayerStateById.get(playerId)) {
      continue;
    }
    lastSentPlayerStateById.set(playerId, serializedState);
    changedPlayers.push(player);
  }

  const penguinState = world.penguin.toJSON();
  const serializedPenguinState = JSON.stringify(penguinState);
  const penguinChanged = serializedPenguinState !== lastSentPenguinState;
  if (penguinChanged) {
    lastSentPenguinState = serializedPenguinState;
  }

  const blocksState = world.serializeBlocks();
  const serializedBlocksState = JSON.stringify(blocksState);
  const blocksChanged = serializedBlocksState !== lastSentBlocksState;
  if (blocksChanged) {
    lastSentBlocksState = serializedBlocksState;
  }

  const meteorStormEnabled = world.meteorStormEnabled === true;
  const meteorStormChanged = meteorStormEnabled !== lastSentMeteorStormEnabled;
  if (meteorStormChanged) {
    lastSentMeteorStormEnabled = meteorStormEnabled;
  }

  const weather = typeof world.weather === "string" ? world.weather : "";
  const weatherChanged = weather !== lastSentWeather;
  if (weatherChanged) {
    lastSentWeather = weather;
  }

  if (
    changedPlayers.length === 0 &&
    !penguinChanged &&
    !blocksChanged &&
    !meteorStormChanged &&
    !weatherChanged &&
    world.recentMeteorImpacts.length === 0
  ) {
    return;
  }

  broadcastJson({
    type: "delta",
    tick: world.tick,
    players: changedPlayers,
    blocks: blocksChanged ? blocksState : undefined,
    penguin: penguinState,
    weather,
    meteorStormEnabled,
    meteorImpacts: world.serializeMeteorImpacts(),
  });
}

function broadcastCollisionEvents() {
  if (!Array.isArray(world.recentCollisions) || world.recentCollisions.length === 0) {
    return;
  }

  broadcastJson({
    type: "collisions",
    tick: world.tick,
    collisions: world.recentCollisions.slice(0, 24),
  });
}

function broadcastJson(payload, options = {}) {
  const encoded = JSON.stringify(payload);
  for (const [playerId, connection] of socketsByPlayerId) {
    if (options.excludePlayerId && playerId === options.excludePlayerId) {
      continue;
    }
    connection.sendText(encoded);
  }
}

function createConnection(socket) {
  const connection = {
    socket,
    buffer: Buffer.alloc(0),
    closed: false,
    playerId: null,
    sendJson(payload) {
      this.sendText(JSON.stringify(payload));
    },
    sendText(text) {
      if (this.closed || socket.destroyed) {
        return;
      }
      socket.write(encodeFrame(Buffer.from(text, "utf8"), 0x1));
    },
  };

  socket.on("data", (chunk) => {
    if (connection.closed) {
      return;
    }
    connection.buffer = Buffer.concat([connection.buffer, chunk]);
    consumeFrames(connection, (opcode, payload) => onFrame(connection, opcode, payload));
  });

  socket.on("error", (error) => {
    console.error(`[server] socket error playerId=${connection.playerId ?? "unknown"} ${error.message}`);
  });

  socket.on("close", () => cleanupPlayerSession(connection));
  socket.on("end", () => cleanupPlayerSession(connection));
  return connection;
}

function onFrame(connection, opcode, payload) {
  if (opcode === 0x8) {
    connection.socket.end(encodeFrame(payload, 0x8));
    cleanupPlayerSession(connection);
    return;
  }

  if (opcode === 0x9) {
    connection.socket.write(encodeFrame(payload, 0xA));
    return;
  }

  if (opcode !== 0x1) {
    return;
  }

  let message;
  try {
    message = JSON.parse(payload.toString("utf8"));
  } catch {
    connection.sendJson({ type: "error", code: "bad_json" });
    return;
  }

  if (!message || typeof message !== "object") {
    connection.sendJson({ type: "error", code: "bad_message" });
    return;
  }

  if (message.type === "hello") {
    const player = world.getPlayer(connection.playerId);
    if (player) {
      player.setName(message.name);
      player.setAvatar(message.avatar);
      player.setScale(message.scale);
    }
    return;
  }

  if (message.type === "jump") {
    const player = world.getPlayer(connection.playerId);
    if (player) {
      player.requestJump();
    }
    return;
  }

  if (message.type === "input") {
    const player = world.getPlayer(connection.playerId);
    if (!player) {
      return;
    }

    player.applyInput(parseInputMessage(message));
    return;
  }

  if (message.type === "interact") {
    if (message.action === "togglePenguinPickup") {
      world.togglePenguinPickup(connection.playerId);
      return;
    }

    if (message.action === "angerPenguin") {
      world.angerPenguin(connection.playerId);
      return;
    }

    if (message.action === "placeBlock") {
      world.placeBlock(connection.playerId, message.x, message.y, message.z);
      return;
    }

    if (message.action === "destroyBlock") {
      world.destroyBlock(connection.playerId, message.x, message.y, message.z);
      return;
    }

    if (message.action === "toggleMeteorStorm") {
      world.toggleMeteorStorm();
      return;
    }

    if (message.action === "summonMeteorStrike") {
      world.summonMeteorStrikeForPlayer(connection.playerId, SIMULATION_CONFIG);
      return;
    }

    if (message.action === "sitOnPlayer") {
      if (typeof message.targetPlayerId === "string") {
        world.sitOnPlayer(connection.playerId, message.targetPlayerId);
      }
      return;
    }

    if (message.action === "dismountPlayer") {
      world.dismountPlayer(connection.playerId);
      return;
    }
  }
}

function parseInputMessage(message) {
  const buttonsBitmask =
    typeof message.buttonsBitmask === "number" && Number.isInteger(message.buttonsBitmask)
      ? message.buttonsBitmask
      : 0;

  const forward = (buttonsBitmask & INPUT_BUTTON_FORWARD) !== 0 ? 1 : 0;
  const backward = (buttonsBitmask & INPUT_BUTTON_BACKWARD) !== 0 ? 1 : 0;
  const left = (buttonsBitmask & INPUT_BUTTON_LEFT) !== 0 ? 1 : 0;
  const right = (buttonsBitmask & INPUT_BUTTON_RIGHT) !== 0 ? 1 : 0;

  return {
    moveX: right - left,
    moveZ: forward - backward,
    yaw: typeof message.yaw === "number" ? message.yaw : 0,
    pitch: typeof message.pitch === "number" ? message.pitch : 0,
    jumpRequested: (buttonsBitmask & INPUT_BUTTON_JUMP) !== 0,
    jetpackActive: (buttonsBitmask & INPUT_BUTTON_JETPACK) !== 0,
    parachuteActive: (buttonsBitmask & INPUT_BUTTON_PARACHUTE) !== 0,
  };
}

function consumeFrames(connection, onMessage) {
  let offset = 0;
  const { buffer } = connection;

  while (offset + 2 <= buffer.length) {
    const byte1 = buffer[offset];
    const byte2 = buffer[offset + 1];
    const fin = (byte1 & 0x80) !== 0;
    const opcode = byte1 & 0x0f;
    const masked = (byte2 & 0x80) !== 0;

    if (!fin || !masked) {
      connection.sendJson({ type: "error", code: "protocol_violation" });
      connection.socket.end();
      connection.closed = true;
      return;
    }

    let payloadLength = byte2 & 0x7f;
    let headerBytes = 2;

    if (payloadLength === 126) {
      if (offset + 4 > buffer.length) {
        break;
      }
      payloadLength = buffer.readUInt16BE(offset + 2);
      headerBytes = 4;
    } else if (payloadLength === 127) {
      if (offset + 10 > buffer.length) {
        break;
      }
      const lengthBig = buffer.readBigUInt64BE(offset + 2);
      if (lengthBig > BigInt(Number.MAX_SAFE_INTEGER)) {
        connection.sendJson({ type: "error", code: "payload_too_large" });
        connection.socket.end();
        connection.closed = true;
        return;
      }
      payloadLength = Number(lengthBig);
      headerBytes = 10;
    }

    const frameTotal = headerBytes + 4 + payloadLength;
    if (offset + frameTotal > buffer.length) {
      break;
    }

    const maskStart = offset + headerBytes;
    const payloadStart = maskStart + 4;
    const maskingKey = buffer.subarray(maskStart, payloadStart);
    const payload = Buffer.from(buffer.subarray(payloadStart, payloadStart + payloadLength));

    for (let i = 0; i < payload.length; i += 1) {
      payload[i] ^= maskingKey[i % 4];
    }

    onMessage(opcode, payload);
    offset += frameTotal;
  }

  connection.buffer = buffer.subarray(offset);
}

function encodeFrame(payload, opcode) {
  const payloadLength = payload.length;

  if (payloadLength < 126) {
    const header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = payloadLength;
    return Buffer.concat([header, payload]);
  }

  if (payloadLength < 65536) {
    const header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(payloadLength, 2);
    return Buffer.concat([header, payload]);
  }

  const header = Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(payloadLength), 2);
  return Buffer.concat([header, payload]);
}

function resolveLanIpv4() {
  const interfaces = networkInterfaces();
  const preferred = [];
  const others = [];

  for (const entries of Object.values(interfaces)) {
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      if (!entry || entry.internal || entry.family !== "IPv4") {
        continue;
      }
      if (
        entry.address.startsWith("192.168.") ||
        entry.address.startsWith("10.") ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(entry.address)
      ) {
        preferred.push(entry.address);
      } else {
        others.push(entry.address);
      }
    }
  }

  return preferred[0] || others[0] || null;
}

function resolveClientHostForStartupUrl() {
  if (process.env.PUBLIC_CLIENT_HOST) {
    return process.env.PUBLIC_CLIENT_HOST;
  }

  const fromFile = readExternalIpFromSetupFile();
  if (fromFile) {
    return fromFile;
  }

  const lanIp = resolveLanIpv4();
  return lanIp || "127.0.0.1";
}

function startServer() {
  const hostsToTry = REQUESTED_HOST === "0.0.0.0" ? [REQUESTED_HOST, "127.0.0.1"] : [REQUESTED_HOST];
  listenOnHost(hostsToTry, 0);
}

function listenOnHost(hostsToTry, index) {
  const host = hostsToTry[index];
  if (!host) {
    console.error(`[server] failed to listen on port ${PORT}`);
    process.exit(1);
  }

  const onError = (error) => {
    server.off("listening", onListening);

    const canRetryOnLocalhost =
      host === "0.0.0.0" &&
      index + 1 < hostsToTry.length &&
      (error.code === "EPERM" || error.code === "EACCES" || error.code === "EADDRNOTAVAIL");

    if (canRetryOnLocalhost) {
      console.warn(`[server] listen on ${host}:${PORT} failed (${error.code}), retrying on 127.0.0.1`);
      listenOnHost(hostsToTry, index + 1);
      return;
    }

    console.error(`[server] failed to listen on ${host}:${PORT}: ${error.message}`);
    process.exit(1);
  };

  const onListening = () => {
    server.off("error", onError);
    if (!QUIET_STARTUP_LOGS) {
      console.log(`[server] websocket gateway listening on ws://${host}:${PORT} (${TICK_HZ} Hz sim)`);
      const clientHost = resolveClientHostForStartupUrl();
      console.log(`[server] client url http://${clientHost}:${CLIENT_PORT}`);
    }
  };

  server.once("error", onError);
  server.once("listening", onListening);
  server.listen(PORT, host);
}

function readExternalIpFromSetupFile() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultPath = path.resolve(scriptDir, "../../../../.ip");
  const configuredPath = process.env.EXTERNAL_IP_FILE || defaultPath;

  if (!existsSync(configuredPath)) {
    return null;
  }

  try {
    const raw = readFileSync(configuredPath, "utf8");
    const value = raw.split(/\r?\n/)[0]?.trim();
    return value || null;
  } catch {
    return null;
  }
}
