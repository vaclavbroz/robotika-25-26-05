import * as THREE from "three";
import {
  BLOCK_SIZE,
  BUILD_PLATFORMS,
  HALF_BLOCK_SIZE,
  PLATFORM_THICKNESS,
  getPlatformBaseBlockY,
  getPlatformBounds,
  getPlatformForXZ,
  makeBlockKey,
} from "../../shared/src/building-config.js";

const WORLD_SIZE = 500;
const TERRAIN_SEGMENTS = 220;
const PLAYER_HEIGHT = 1.55;
const AVATAR_BALL_RADIUS = 0.75;
const AVATAR_LABEL_Y = 1.15;
const GROUND_CONTACT_VISUAL_BIAS = 0.03;
const PENGUIN_BODY_RADIUS = 0.58;
const LABEL_PIXELS_TO_WORLD_X = 1.9 / 384;
const LABEL_PIXELS_TO_WORLD_Y = 0.48 / 96;
const AVATAR_PATTERNS = new Set(["stripes", "checker", "none"]);
const DEFAULT_AVATAR_COLOR = "#3c74d4";
const DEFAULT_AVATAR_PATTERN = "stripes";
const MAX_PITCH = THREE.MathUtils.degToRad(75);
const FACE_PITCH_UP_BIAS = THREE.MathUtils.degToRad(4);
const LOOK_AHEAD_DISTANCE = 16.0;
const THIRD_PERSON_CAMERA_DISTANCE = 6.4;
const THIRD_PERSON_FRONT_DISTANCE = 4.2;
const THIRD_PERSON_CAMERA_HEIGHT = 2.2;
const INPUT_SEND_HZ = 20;
const INPUT_SEND_DT = 1 / INPUT_SEND_HZ;
const INTERPOLATION_BACK_TICKS = 2;
const INPUT_BUTTON_JUMP = 1 << 0;
const INPUT_BUTTON_FORWARD = 1 << 1;
const INPUT_BUTTON_BACKWARD = 1 << 2;
const INPUT_BUTTON_LEFT = 1 << 3;
const INPUT_BUTTON_RIGHT = 1 << 4;
const INPUT_BUTTON_JETPACK = 1 << 5;
const INPUT_BUTTON_PARACHUTE = 1 << 6;
const PENGUIN_PICKUP_DISTANCE = 3.1;
const PENGUIN_HELD_OFFSET_FORWARD = 1.15;
const PENGUIN_HELD_OFFSET_UP = 0.46;
const PLAYER_MOUNT_EXTRA_DISTANCE = 1.35;
const PLAYER_RAYCAST_MAX_DISTANCE = 3.8;
const PENGUIN_EXPLOSION_FLASH_SECONDS = 0.28;
const DEBUG_NET = new URLSearchParams(window.location.search).get("debugNet") === "1";
const WS_PORT = parsePort(import.meta.env.VITE_WS_PORT, 9005);
const CROSSHAIR_GRID_SIZE = 7;
const CROSSHAIR_REFERENCE_X = 3;
const CROSSHAIR_REFERENCE_Y = 3;
const METEOR_BODY_RADIUS = 3.4;
const METEOR_TRAIL_INTERVAL = 0.015;
const WEATHER_STATE_CLEAR = "clear";
const WEATHER_STATE_RAIN = "rain";
const WEATHER_STATE_SNOW = "snow";
const WEATHER_RAIN_PARTICLE_COUNT = 180;
const WEATHER_SNOW_PARTICLE_COUNT = 110;
const WEATHER_EFFECT_RADIUS = 34;
const WEATHER_EFFECT_HEIGHT = 24;
const WEATHER_EFFECT_RESPAWN_MARGIN = 8;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87c9ff);
scene.fog = new THREE.Fog(0x87c9ff, 80, 420);

const camera = new THREE.PerspectiveCamera(
  75,
  window.innerWidth / window.innerHeight,
  0.1,
  1000,
);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const ambient = new THREE.HemisphereLight(0xe8f0ff, 0x344022, 0.62);
scene.add(ambient);

const sun = new THREE.DirectionalLight(0xfff2d9, 1.1);
sun.position.set(140, 220, 100);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -150;
sun.shadow.camera.right = 150;
sun.shadow.camera.top = 150;
sun.shadow.camera.bottom = -150;
scene.add(sun);

const bounce = new THREE.DirectionalLight(0xbfd2ff, 0.28);
bounce.position.set(-120, 80, -130);
scene.add(bounce);

const terrainGeometry = new THREE.PlaneGeometry(
  WORLD_SIZE,
  WORLD_SIZE,
  TERRAIN_SEGMENTS,
  TERRAIN_SEGMENTS,
);
terrainGeometry.rotateX(-Math.PI / 2);

const terrainPosition = terrainGeometry.attributes.position;
for (let i = 0; i < terrainPosition.count; i += 1) {
  const x = terrainPosition.getX(i);
  const z = terrainPosition.getZ(i);
  terrainPosition.setY(i, terrainHeight(x, z));
}
terrainGeometry.computeVertexNormals();
const terrainDetailTexture = createTerrainDetailTexture(renderer);

const terrainMaterial = new THREE.MeshStandardMaterial({
  color: 0xff8533,
  map: terrainDetailTexture,
  bumpMap: terrainDetailTexture,
  bumpScale: 0.1,
  roughness: 0.88,
  metalness: 0.02,
});

const terrain = new THREE.Mesh(terrainGeometry, terrainMaterial);
terrain.receiveShadow = true;
scene.add(terrain);

const buildScene = createBuildScene();
createSpawnTemple();

const mrPenguin = createMrPenguin();

const skyDome = new THREE.Mesh(
  new THREE.SphereGeometry(900, 32, 16),
  new THREE.MeshBasicMaterial({
    color: 0x94d6ff,
    side: THREE.BackSide,
  }),
);
scene.add(skyDome);

const keys = {
  forward: false,
  backward: false,
  left: false,
  right: false,
  alt: false,
  altGraph: false,
  shift: false,
  jump: false,
  parachute: false,
};

const player = {
  position: new THREE.Vector3(0, PLAYER_HEIGHT + terrainHeight(0, 0), 0),
  courseYaw: 0,
  pitch: 0,
};

const audio = {
  context: null,
};

const net = {
  socket: null,
  connected: false,
  connecting: false,
  nickname: "pilot",
  avatarColor: DEFAULT_AVATAR_COLOR,
  avatarPattern: DEFAULT_AVATAR_PATTERN,
  avatarScale: 1,
  playerId: null,
  tickRate: INPUT_SEND_HZ,
  interpolationDelayMs: (INTERPOLATION_BACK_TICKS / INPUT_SEND_HZ) * 1000,
  inputSeq: 0,
  inputAccumulator: 0,
  jumpQueued: false,
  playersById: new Map(),
  samplesByPlayerId: new Map(),
  playerAvatarsById: new Map(),
  blocksByKey: new Map(),
  weather: WEATHER_STATE_CLEAR,
  meteorStormEnabled: false,
  penguinState: null,
  penguinSamples: [],
  latestServerTick: 0,
  lastStateAtMs: 0,
  sentInputs: 0,
  recvStates: 0,
  lastDebugLogAtMs: 0,
  reconnectTimer: null,
  restartExpectedUntilMs: 0,
  reconnectEnabled: false,
};

const cameraMode = {
  index: 0,
};

const penguinFx = {
  particles: [],
};

const meteorFx = {
  activeMeteors: [],
  trailParticles: [],
  impactParticles: [],
  seenImpactIds: new Set(),
  spawnTimer: 0.04,
};

const weatherFx = createWeatherFx();

const settingsState = {
  open: false,
  editingCrosshair: false,
  openAfterPointerUnlock: false,
  crosshairPixels: createDefaultCrosshairPixels(),
  drawValue: 1,
  pointerDrawing: false,
};

const cameraTarget = new THREE.Vector3();
const lookDirection = new THREE.Vector3();
const rollDelta = new THREE.Vector3();
const rollAxis = new THREE.Vector3();
const rollQuat = new THREE.Quaternion();
const pointerNdc = new THREE.Vector2();
const raycaster = new THREE.Raycaster();
let dragLookActive = false;
let hasEverCapturedPointer = false;

const help = document.getElementById("help");
const helpTitle = document.getElementById("help-title");
const helpText = document.getElementById("help-text");
const crosshairCanvas = document.getElementById("crosshair");
const deathOverlay = document.getElementById("death-overlay");
const threatOverlay = document.getElementById("threat-overlay");
const devOverlay = document.getElementById("dev-overlay");
const devOverlayTitle = document.getElementById("dev-overlay-title");
const devOverlayText = document.getElementById("dev-overlay-text");
const weatherChipValue = document.getElementById("weather-chip-value");
const settingsOverlay = document.getElementById("settings-overlay");
const settingsTitle = document.getElementById("settings-title");
const settingsHome = document.getElementById("settings-home");
const editCrosshairButton = document.getElementById("edit-crosshair-btn");
const crosshairEditor = document.getElementById("crosshair-editor");
const crosshairEditorCanvas = document.getElementById("crosshair-editor-canvas");
const crosshairBackButton = document.getElementById("crosshair-back-btn");
const crosshairClearButton = document.getElementById("crosshair-clear-btn");
const nickInput = document.getElementById("nick-input");
const connectButton = document.getElementById("connect-btn");
const colorInput = document.getElementById("color-input");
const patternSelect = document.getElementById("pattern-select");
const scaleInput = document.getElementById("scale-input");
const scaleNumberInput = document.getElementById("scale-number-input");
const scaleOutput = document.getElementById("scale-output");
const avatarPreviewCanvas = document.getElementById("avatar-preview-canvas");
const CLIENT_UPDATE_OVERLAY_DEBOUNCE_MS = 160;

const onKey = (pressed) => (event) => {
  const target = event.target;
  const isTypingTarget =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target?.isContentEditable === true;

  keys.alt = event.altKey;
  keys.altGraph = Boolean(event.getModifierState?.("AltGraph") || (event.ctrlKey && event.altKey));
  if (keys.altGraph || event.code === "AltRight") {
    keys.parachute = false;
  }

  const eventKey = typeof event.key === "string" ? event.key.toLowerCase() : "";
  if (
    pressed &&
    (event.code === "KeyZ" || eventKey === "z") &&
    (event.getModifierState?.("AltGraph") || (event.ctrlKey && event.altKey))
  ) {
    event.preventDefault();
    requestMeteorStrike();
    return;
  }

  if (event.code === "KeyN" && pressed && !isTypingTarget) {
    event.preventDefault();
    handleEscapePressed();
    return;
  }

  if (settingsState.open) {
    return;
  }

  switch (event.code) {
    case "KeyW":
      keys.forward = pressed;
      break;
    case "KeyS":
      keys.backward = pressed;
      break;
    case "KeyA":
      keys.left = pressed;
      break;
    case "KeyD":
      keys.right = pressed;
      break;
    case "Space":
      if (pressed) {
        if (tryDismountIfSeated()) {
          return;
        }
        keys.jump = true;
        net.jumpQueued = true;
        return;
      }
      keys.jump = false;
      break;
    case "ShiftLeft":
    case "ShiftRight":
      keys.shift = pressed;
      break;
    case "AltLeft":
    case "AltRight":
      keys.alt = pressed;
      if (pressed) {
        keys.parachute = false;
      }
      break;
    case "ControlLeft":
    case "ControlRight":
      keys.parachute = pressed && !keys.altGraph && !keys.alt;
      break;
    case "KeyL":
      if (pressed) togglePointerLock();
      break;
    case "KeyE":
      if (pressed) tryTogglePenguinPickup();
      break;
    case "F5":
      if (pressed) {
        event.preventDefault();
        cycleCameraMode();
      }
      break;
    default:
      break;
  }
};

document.addEventListener("keydown", onKey(true));
document.addEventListener("keyup", onKey(false));

function lockPointer() {
  if (!net.connected || settingsState.open) {
    return;
  }
  ensureAudioContext();
  renderer.domElement.requestPointerLock();
}

function unlockPointer() {
  if (document.pointerLockElement === renderer.domElement) {
    document.exitPointerLock();
  }
}

function togglePointerLock() {
  if (document.pointerLockElement === renderer.domElement) {
    unlockPointer();
  } else {
    lockPointer();
  }
}

help.addEventListener("click", lockPointer);
if (connectButton) {
  connectButton.addEventListener("click", startConnectFromUi);
}
if (nickInput) {
  nickInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      startConnectFromUi();
    }
  });
}
if (colorInput) {
  colorInput.addEventListener("input", onAvatarOptionsChanged);
}
if (patternSelect) {
  patternSelect.addEventListener("change", onAvatarOptionsChanged);
}
if (scaleInput) {
  scaleInput.addEventListener("input", () => onScaleInputChanged(scaleInput.value));
}
if (scaleNumberInput) {
  scaleNumberInput.addEventListener("input", () => onScaleInputChanged(scaleNumberInput.value));
}
if (editCrosshairButton) {
  editCrosshairButton.addEventListener("click", openCrosshairEditor);
}
if (crosshairBackButton) {
  crosshairBackButton.addEventListener("click", showSettingsHome);
}
if (crosshairClearButton) {
  crosshairClearButton.addEventListener("click", () => {
    settingsState.crosshairPixels = createEmptyCrosshairPixels();
    persistCrosshairPixels();
    renderCrosshair();
    renderCrosshairEditor();
  });
}
if (crosshairEditorCanvas instanceof HTMLCanvasElement) {
  crosshairEditorCanvas.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });
  crosshairEditorCanvas.addEventListener("mousedown", onCrosshairEditorPointerDown);
  window.addEventListener("mousemove", onCrosshairEditorPointerMove);
  window.addEventListener("mouseup", stopCrosshairDrawing);
}

document.addEventListener("pointerlockchange", () => {
  const locked = document.pointerLockElement === renderer.domElement;
  if (locked) {
    hasEverCapturedPointer = true;
    document.body.classList.add("playing");
    document.body.classList.remove("mouse-free");
    setHelpStatus("Mouse captured. Press Esc or L to release.", "Playing");
    return;
  }

  document.body.classList.remove("playing");
  if (settingsState.openAfterPointerUnlock) {
    settingsState.openAfterPointerUnlock = false;
    openSettings();
    return;
  }
  if (hasEverCapturedPointer) {
    document.body.classList.add("mouse-free");
    setHelpStatus("Mouse released. Click panel or press L to capture again.", "Mouse Free");
  }
});

document.addEventListener("mousemove", (event) => {
  if (isLocalPlayerDead()) {
    dragLookActive = false;
    return;
  }

  const pointerLocked = document.pointerLockElement === renderer.domElement;
  if (!pointerLocked && !dragLookActive) return;

  const sensitivity = 0.0022;
  player.courseYaw += event.movementX * sensitivity;
  player.pitch -= event.movementY * sensitivity;
  player.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, player.pitch));
});

renderer.domElement.addEventListener("mousedown", (event) => {
  if (settingsState.open) {
    return;
  }

  if (isLocalPlayerDead()) {
    dragLookActive = false;
    return;
  }

  const pointerLocked = document.pointerLockElement === renderer.domElement;
  if (event.button === 0 && document.pointerLockElement !== renderer.domElement) {
    dragLookActive = true;
    return;
  }

  if (event.button === 0 && pointerLocked) {
    tryDestroyBuildBlock(event);
    return;
  }

  if (event.button === 2) {
    event.preventDefault();
    if (tryAngerPenguinFromPointer(event)) {
      return;
    }
    if (trySitOnPlayerFromPointer(event)) {
      return;
    }
    tryPlaceBuildBlock(event);
  }
});

renderer.domElement.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

window.addEventListener("mouseup", () => {
  dragLookActive = false;
});

window.addEventListener("blur", () => {
  resetMovementKeys();
  dragLookActive = false;
  net.jumpQueued = false;
  keys.alt = false;
  keys.altGraph = false;
  stopCrosshairDrawing();
});

const clock = new THREE.Clock();
initConnectUi();
initSettingsUi();
initDevNotifications();

function animate() {
  requestAnimationFrame(animate);

  const dt = Math.min(clock.getDelta(), 0.05);
  sendInputTicks(dt);
  syncLocalPlayerFromServer();
  syncRenderedPlayersFromServer();
  updateMrPenguin(dt);
  updatePenguinExplosionFx(dt);
  updateMeteors(dt);
  updateMeteorParticles(dt);
  updateWeatherFx(dt);
  updateNetDebug();
  updateDeathOverlay();
  updateThreatOverlay();

  lookDirection.set(
    Math.sin(player.courseYaw) * Math.cos(player.pitch),
    Math.sin(player.pitch),
    -Math.cos(player.courseYaw) * Math.cos(player.pitch),
  );
  updateLocalPlayerAvatar();
  updateCamera();
  camera.lookAt(cameraTarget);

  renderer.render(scene, camera);
}

animate();

function connectToServer() {
  clearReconnectTimer();
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const host = window.location.hostname || "127.0.0.1";
  const url = `${protocol}://${host}:${WS_PORT}`;

  setHelpStatus(`Connecting as ${net.nickname} to ${url}...`, "Connecting");
  net.connecting = true;
  updateConnectUi();
  const socket = new WebSocket(url);
  net.socket = socket;

  socket.addEventListener("open", () => {
    net.connected = true;
    net.connecting = false;
    net.reconnectEnabled = true;
    net.restartExpectedUntilMs = 0;
    updateConnectUi();
    socket.send(
      JSON.stringify({
        type: "hello",
        name: net.nickname,
        avatar: {
          color: net.avatarColor,
          pattern: net.avatarPattern,
        },
        scale: net.avatarScale,
      }),
    );
    hideDevOverlay();
    setHelpStatus("Connected. Click panel or press L to capture mouse.", "Connected");
  });

  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    onServerMessage(message);
  });

  socket.addEventListener("close", () => {
    const reconnectExpected = isReconnectExpected();
    net.connected = false;
    net.connecting = false;
    net.playerId = null;
    net.playersById.clear();
    net.samplesByPlayerId.clear();
    net.blocksByKey.clear();
    applyWeatherState(WEATHER_STATE_CLEAR);
    net.meteorStormEnabled = false;
    clearRenderedMeteors();
    meteorFx.seenImpactIds.clear();
    clearRenderedBlocks();
    net.penguinState = null;
    net.penguinSamples = [];
    mrPenguin.root.visible = false;
    updateDeathOverlay();
    updateThreatOverlay();
    for (const playerId of net.playerAvatarsById.keys()) {
      removePlayerAvatar(playerId);
    }
    document.body.classList.remove("connected");
    document.body.classList.remove("playing");
    updateConnectUi();
    if (reconnectExpected && net.reconnectEnabled) {
      showDevOverlay("Server Restarting", "Server update in progress. Reconnecting soon.");
      scheduleReconnect(Math.max(250, net.restartExpectedUntilMs - performance.now()));
      setHelpStatus("Server restart in progress. Reconnecting soon.", "Reconnecting");
      return;
    }
    setHelpStatus("Disconnected from server.", "Disconnected");
  });

  socket.addEventListener("error", () => {
    net.connecting = false;
    updateConnectUi();
    if (!isReconnectExpected()) {
      setHelpStatus(`Connection error. Ensure server is running on port ${WS_PORT}.`, "Connection Error");
    }
  });
}

function onServerMessage(message) {
  if (!message || typeof message !== "object") {
    return;
  }

  if (message.type === "welcome") {
    net.playerId = message.playerId;
    if (typeof message.tickRate === "number" && Number.isFinite(message.tickRate) && message.tickRate > 0) {
      net.tickRate = message.tickRate;
      net.interpolationDelayMs = (INTERPOLATION_BACK_TICKS / net.tickRate) * 1000;
    }
    net.playersById.clear();
    net.samplesByPlayerId.clear();
    net.penguinState = null;
    net.penguinSamples = [];
    for (const playerId of net.playerAvatarsById.keys()) {
      removePlayerAvatar(playerId);
    }

    const snapshotPlayers = Array.isArray(message.snapshot?.players) ? message.snapshot.players : [];
    applyServerPlayerStates(snapshotPlayers, message.snapshot?.tick, { replaceAll: true });
    applyServerBlocks(message.snapshot?.blocks, { replaceAll: true });
    applyServerPenguinState(message.snapshot?.penguin, message.snapshot?.tick, { replaceAll: true });
    applyWeatherState(message.snapshot?.weather);
    applyMeteorStormState(message.snapshot?.meteorStormEnabled);
    applyMeteorImpacts(message.snapshot?.meteorImpacts);
    return;
  }

  if (message.type === "spawn") {
    if (message.state && typeof message.state.playerId === "string") {
      applyServerPlayerStates([message.state], message.tick);
    }
    return;
  }

  if (message.type === "despawn" && typeof message.playerId === "string") {
    net.playersById.delete(message.playerId);
    net.samplesByPlayerId.delete(message.playerId);
    removePlayerAvatar(message.playerId);
    return;
  }

  if (message.type === "snapshot") {
    const nextPlayers = Array.isArray(message.players) ? message.players : [];
    applyServerPlayerStates(nextPlayers, message.tick, { replaceAll: true });
    applyServerBlocks(message.blocks, { replaceAll: true });
    applyServerPenguinState(message.penguin, message.tick, { replaceAll: true });
    applyWeatherState(message.weather);
    applyMeteorStormState(message.meteorStormEnabled);
    applyMeteorImpacts(message.meteorImpacts);
    return;
  }

  if (message.type === "delta") {
    const nextPlayers = Array.isArray(message.players) ? message.players : [];
    applyServerPlayerStates(nextPlayers, message.tick);
    applyServerBlocks(message.blocks);
    applyServerPenguinState(message.penguin, message.tick);
    applyWeatherState(message.weather);
    applyMeteorStormState(message.meteorStormEnabled);
    applyMeteorImpacts(message.meteorImpacts);
    return;
  }

  if (message.type === "state") {
    const nextPlayers = Array.isArray(message.players) ? message.players : [];
    applyServerPlayerStates(nextPlayers, message.tick);
    applyServerBlocks(message.blocks);
    applyServerPenguinState(message.penguin, message.tick);
    applyWeatherState(message.weather);
    applyMeteorStormState(message.meteorStormEnabled);
    applyMeteorImpacts(message.meteorImpacts);
    return;
  }

  if (message.type === "collisions") {
    handleCollisionAudio(message.collisions);
    return;
  }

  if (message.type === "serverRestarting") {
    const delayMs = Number(message.delayMs);
    net.restartExpectedUntilMs = performance.now() + (Number.isFinite(delayMs) ? Math.max(250, delayMs) : 1400);
    showDevOverlay("Server Restarting", message.message || "Server update in progress. Reconnecting soon.");
  }
}

function applyServerPlayerStates(playerStates, tick, options = {}) {
  const replaceAll = options.replaceAll === true;
  const now = performance.now();

  if (replaceAll) {
    net.playersById.clear();
  }

  for (const state of playerStates) {
    if (!state || typeof state.playerId !== "string") {
      continue;
    }
    net.playersById.set(state.playerId, state);
    pushSample(state.playerId, state, tick, now);
  }

  if (typeof tick === "number" && Number.isFinite(tick)) {
    net.latestServerTick = Math.max(net.latestServerTick, tick);
  }

  if (replaceAll) {
    for (const playerId of net.samplesByPlayerId.keys()) {
      if (!net.playersById.has(playerId)) {
        net.samplesByPlayerId.delete(playerId);
      }
    }
    for (const playerId of net.playerAvatarsById.keys()) {
      if (!net.playersById.has(playerId)) {
        removePlayerAvatar(playerId);
      }
    }
  }

  net.lastStateAtMs = now;
  net.recvStates += 1;
}

function applyServerBlocks(blocks, options = {}) {
  if (!Array.isArray(blocks)) {
    if (options.replaceAll === true) {
      net.blocksByKey.clear();
      clearRenderedBlocks();
    }
    return;
  }

  const nextBlocksByKey = new Map();
  for (const block of blocks) {
    if (!block || typeof block !== "object") {
      continue;
    }

    const x = Number(block.x);
    const y = Number(block.y);
    const z = Number(block.z);
    if (![x, y, z].every(Number.isInteger)) {
      continue;
    }

    nextBlocksByKey.set(makeBlockKey(x, y, z), { x, y, z });
  }

  net.blocksByKey = nextBlocksByKey;
  syncRenderedBlocks();
}

function applyMeteorStormState(enabled) {
  if (typeof enabled !== "boolean") {
    return;
  }
  if (net.meteorStormEnabled !== enabled) {
    setHelpStatus(
      enabled
        ? "Meteor storm started."
        : "Meteor storm stopped.",
      "Meteor Storm",
    );
  }
  net.meteorStormEnabled = enabled;
  if (!enabled) {
    clearRenderedMeteors();
  }
}

function applyWeatherState(rawState) {
  net.weather = sanitizeWeatherState(rawState);
  updateWeatherChip();
}

function sanitizeWeatherState(rawState) {
  if (rawState === WEATHER_STATE_RAIN || rawState === WEATHER_STATE_SNOW) {
    return rawState;
  }
  return WEATHER_STATE_CLEAR;
}

function updateWeatherChip() {
  if (weatherChipValue) {
    weatherChipValue.textContent = weatherLabelForState(net.weather);
  }
  document.body.classList.toggle("weather-rain", net.weather === WEATHER_STATE_RAIN);
  document.body.classList.toggle("weather-snow", net.weather === WEATHER_STATE_SNOW);
}

function weatherLabelForState(state) {
  if (state === WEATHER_STATE_RAIN) {
    return "Dest";
  }
  if (state === WEATHER_STATE_SNOW) {
    return "Snih";
  }
  return "Jasno";
}

function createWeatherFx() {
  const group = new THREE.Group();
  scene.add(group);
  return {
    group,
    particles: [],
    mode: WEATHER_STATE_CLEAR,
    elapsed: 0,
    rainGeometry: new THREE.CylinderGeometry(0.014, 0.014, 1.4, 5),
    rainMaterial: new THREE.MeshBasicMaterial({
      color: 0xb8d8ff,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    }),
    snowGeometry: new THREE.SphereGeometry(0.075, 6, 6),
    snowMaterial: new THREE.MeshStandardMaterial({
      color: 0xf8fbff,
      emissive: 0xdfeeff,
      emissiveIntensity: 0.18,
      roughness: 0.95,
      metalness: 0,
    }),
    scratchColor: new THREE.Color(),
  };
}

function updateWeatherFx(dt) {
  weatherFx.elapsed += dt;
  const nextMode = sanitizeWeatherState(net.weather);
  syncWeatherFxMode(nextMode);
  updateWeatherAtmosphere(nextMode, dt);
  if (nextMode === WEATHER_STATE_CLEAR) {
    return;
  }

  const centerX = player.position.x;
  const centerY = player.position.y;
  const centerZ = player.position.z;
  for (const particle of weatherFx.particles) {
    if (particle.kind === WEATHER_STATE_RAIN) {
      particle.mesh.position.y -= particle.speed * dt;
      particle.mesh.position.x += particle.driftX * dt;
      particle.mesh.position.z += particle.driftZ * dt;
    } else {
      const sway = Math.sin((weatherFx.elapsed * particle.swaySpeed) + particle.swayOffset) * particle.swayAmount;
      particle.mesh.position.y -= particle.speed * dt;
      particle.mesh.position.x += (particle.driftX + sway) * dt;
      particle.mesh.position.z += (particle.driftZ + (sway * 0.35)) * dt;
      particle.mesh.rotation.x += 0.5 * dt;
      particle.mesh.rotation.z += 0.35 * dt;
    }

    if (shouldRecycleWeatherParticle(particle, centerX, centerY, centerZ)) {
      resetWeatherParticle(particle, centerX, centerY, centerZ);
    }
  }
}

function syncWeatherFxMode(mode) {
  if (weatherFx.mode === mode) {
    return;
  }

  clearWeatherParticles();
  weatherFx.mode = mode;
  weatherFx.group.visible = mode !== WEATHER_STATE_CLEAR;

  const targetCount =
    mode === WEATHER_STATE_RAIN
      ? WEATHER_RAIN_PARTICLE_COUNT
      : mode === WEATHER_STATE_SNOW
        ? WEATHER_SNOW_PARTICLE_COUNT
        : 0;

  for (let i = 0; i < targetCount; i += 1) {
    const particle = createWeatherParticle(mode);
    weatherFx.particles.push(particle);
  }
}

function createWeatherParticle(kind) {
  const mesh =
    kind === WEATHER_STATE_RAIN
      ? new THREE.Mesh(weatherFx.rainGeometry, weatherFx.rainMaterial)
      : new THREE.Mesh(weatherFx.snowGeometry, weatherFx.snowMaterial);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  if (kind === WEATHER_STATE_RAIN) {
    mesh.rotation.z = 0.08;
  }
  weatherFx.group.add(mesh);
  const particle = {
    kind,
    mesh,
    speed: 0,
    driftX: 0,
    driftZ: 0,
    swaySpeed: 0,
    swayOffset: Math.random() * Math.PI * 2,
    swayAmount: 0,
  };
  resetWeatherParticle(particle, player.position.x, player.position.y, player.position.z);
  return particle;
}

function clearWeatherParticles() {
  for (const particle of weatherFx.particles) {
    weatherFx.group.remove(particle.mesh);
  }
  weatherFx.particles.length = 0;
}

function resetWeatherParticle(particle, centerX, centerY, centerZ) {
  const x = centerX + randomWeatherRange(-WEATHER_EFFECT_RADIUS, WEATHER_EFFECT_RADIUS);
  const z = centerZ + randomWeatherRange(-WEATHER_EFFECT_RADIUS, WEATHER_EFFECT_RADIUS);
  const groundY = terrainHeight(x, z);
  const y = Math.max(groundY + 5, centerY + 7 + Math.random() * WEATHER_EFFECT_HEIGHT);

  particle.mesh.position.set(x, y, z);
  if (particle.kind === WEATHER_STATE_RAIN) {
    particle.speed = 25 + Math.random() * 10;
    particle.driftX = -1.8 + Math.random() * 1.2;
    particle.driftZ = 0.25 + Math.random() * 0.8;
    particle.mesh.scale.setScalar(0.85 + Math.random() * 0.55);
  } else {
    particle.speed = 2.4 + Math.random() * 1.7;
    particle.driftX = -0.7 + Math.random() * 1.4;
    particle.driftZ = -0.45 + Math.random() * 0.9;
    particle.swaySpeed = 1.2 + Math.random() * 1.6;
    particle.swayAmount = 0.45 + Math.random() * 0.65;
    particle.mesh.scale.setScalar(0.8 + Math.random() * 0.8);
  }
}

function shouldRecycleWeatherParticle(particle, centerX, centerY, centerZ) {
  const x = particle.mesh.position.x;
  const y = particle.mesh.position.y;
  const z = particle.mesh.position.z;
  if (Math.abs(x - centerX) > WEATHER_EFFECT_RADIUS + WEATHER_EFFECT_RESPAWN_MARGIN) {
    return true;
  }
  if (Math.abs(z - centerZ) > WEATHER_EFFECT_RADIUS + WEATHER_EFFECT_RESPAWN_MARGIN) {
    return true;
  }
  if (y > centerY + WEATHER_EFFECT_HEIGHT + WEATHER_EFFECT_RESPAWN_MARGIN) {
    return true;
  }
  return y < terrainHeight(x, z) - 0.5;
}

function randomWeatherRange(min, max) {
  return min + (Math.random() * (max - min));
}

function updateWeatherAtmosphere(mode, dt) {
  const visuals = getWeatherVisuals(mode);
  const lerpAlpha = 1 - Math.exp(-dt * 2.4);

  weatherFx.scratchColor.setHex(visuals.background);
  scene.background.lerp(weatherFx.scratchColor, lerpAlpha);
  scene.fog.color.lerp(weatherFx.scratchColor, lerpAlpha);

  weatherFx.scratchColor.setHex(visuals.sky);
  skyDome.material.color.lerp(weatherFx.scratchColor, lerpAlpha);

  weatherFx.scratchColor.setHex(visuals.terrain);
  terrainMaterial.color.lerp(weatherFx.scratchColor, lerpAlpha);

  ambient.intensity = THREE.MathUtils.lerp(ambient.intensity, visuals.ambient, lerpAlpha);
  sun.intensity = THREE.MathUtils.lerp(sun.intensity, visuals.sun, lerpAlpha);
  bounce.intensity = THREE.MathUtils.lerp(bounce.intensity, visuals.bounce, lerpAlpha);
}

function getWeatherVisuals(mode) {
  if (mode === WEATHER_STATE_RAIN) {
    return {
      background: 0x6f89a6,
      sky: 0x7895b4,
      terrain: 0xd37645,
      ambient: 0.5,
      sun: 0.64,
      bounce: 0.17,
    };
  }
  if (mode === WEATHER_STATE_SNOW) {
    return {
      background: 0xc5d6e8,
      sky: 0xdeebfb,
      terrain: 0xf0a671,
      ambient: 0.76,
      sun: 0.92,
      bounce: 0.3,
    };
  }
  return {
    background: 0x87c9ff,
    sky: 0x94d6ff,
    terrain: 0xff8533,
    ambient: 0.62,
    sun: 1.1,
    bounce: 0.28,
  };
}

function applyMeteorImpacts(impacts) {
  if (!Array.isArray(impacts) || impacts.length === 0) {
    return;
  }

  for (const impact of impacts) {
    if (!impact || typeof impact.impactId !== "string" || meteorFx.seenImpactIds.has(impact.impactId)) {
      continue;
    }

    meteorFx.seenImpactIds.add(impact.impactId);
    spawnMeteorImpactFx(
      Number(impact.x) || 0,
      Number(impact.y) || 0,
      Number(impact.z) || 0,
      Number(impact.intensity) || 1,
    );
  }
}

function pushSample(playerId, state, tick, nowMs) {
  const position = state?.position;
  if (!position) {
    return;
  }

  const sample = {
    tick: Number.isFinite(tick) ? tick : net.latestServerTick,
    atMs: nowMs,
    x: Number(position.x) || 0,
    y: Number(position.y) || 0,
    z: Number(position.z) || 0,
    yaw: Number(state?.yaw) || 0,
  };

  let samples = net.samplesByPlayerId.get(playerId);
  if (!samples) {
    samples = [];
    net.samplesByPlayerId.set(playerId, samples);
  }

  const last = samples[samples.length - 1];
  if (last && last.tick === sample.tick) {
    samples[samples.length - 1] = sample;
  } else {
    samples.push(sample);
  }

  if (samples.length > 40) {
    samples.splice(0, samples.length - 40);
  }
}

function applyServerPenguinState(state, tick, options = {}) {
  if (!state || state.kind !== "penguin" || !state.position) {
    if (options.replaceAll === true) {
      net.penguinState = null;
      net.penguinSamples = [];
      mrPenguin.root.visible = false;
      updateThreatOverlay();
    }
    return;
  }

  net.penguinState = state;
  pushPenguinSample(state, tick, performance.now());
  mrPenguin.root.visible = true;
  updateThreatOverlay();
}

function pushPenguinSample(state, tick, nowMs) {
  const position = state.position;
  const sample = {
    tick: Number.isFinite(tick) ? tick : net.latestServerTick,
    atMs: nowMs,
    x: Number(position.x) || 0,
    y: Number(position.y) || 0,
    z: Number(position.z) || 0,
    yaw: Number(state.yaw) || 0,
    state: sanitizePenguinState(state.state),
    stateTimer: Number(state.stateTimer) || 0,
  };

  const samples = net.penguinSamples;
  const last = samples[samples.length - 1];
  if (last && last.tick === sample.tick) {
    samples[samples.length - 1] = sample;
  } else {
    samples.push(sample);
  }

  if (samples.length > 40) {
    samples.splice(0, samples.length - 40);
  }
}

function sanitizePenguinState(rawState) {
  if (
    rawState === "walk" ||
    rawState === "held" ||
    rawState === "inflating" ||
    rawState === "exploded" ||
    rawState === "chase"
  ) {
    return rawState;
  }
  return "idle";
}

function sendInputTicks(frameDt) {
  if (!net.connected || !net.socket || net.socket.readyState !== WebSocket.OPEN) {
    return;
  }

  net.inputAccumulator += frameDt;
  while (net.inputAccumulator >= INPUT_SEND_DT) {
    net.inputAccumulator -= INPUT_SEND_DT;
    if (isLocalMeteorStrikeActive()) {
      net.jumpQueued = false;
      continue;
    }

    const buttonsBitmask = buildButtonsBitmask();
    net.inputSeq += 1;
    net.socket.send(
      JSON.stringify({
        type: "input",
        seq: net.inputSeq,
        buttonsBitmask,
        yaw: player.courseYaw,
        pitch: player.pitch,
      }),
    );
    net.sentInputs += 1;
    net.jumpQueued = false;
  }
}

function buildButtonsBitmask() {
  if (settingsState.open) {
    return 0;
  }

  if (isLocalMeteorStrikeActive()) {
    return 0;
  }

  let mask = 0;
  if (net.jumpQueued) mask |= INPUT_BUTTON_JUMP;
  if (keys.forward) mask |= INPUT_BUTTON_FORWARD;
  if (keys.backward) mask |= INPUT_BUTTON_BACKWARD;
  if (keys.left) mask |= INPUT_BUTTON_LEFT;
  if (keys.right) mask |= INPUT_BUTTON_RIGHT;
  if (keys.shift && keys.jump) mask |= INPUT_BUTTON_JETPACK;
  if (keys.parachute) mask |= INPUT_BUTTON_PARACHUTE;
  return mask;
}

function tryTogglePenguinPickup() {
  if (!net.connected || !net.socket || net.socket.readyState !== WebSocket.OPEN) {
    return;
  }

  const penguinState = net.penguinState;
  if (!penguinState) {
    return;
  }

  if (penguinState.heldByPlayerId && penguinState.heldByPlayerId !== net.playerId) {
    return;
  }

  const playerState = net.playersById.get(net.playerId);
  const playerPosition = playerState?.position;
  const penguinPosition = penguinState.position;
  if (!penguinState.heldByPlayerId && playerPosition && penguinPosition) {
    const dx = (Number(penguinPosition.x) || 0) - (Number(playerPosition.x) || 0);
    const dz = (Number(penguinPosition.z) || 0) - (Number(playerPosition.z) || 0);
    if (Math.hypot(dx, dz) > PENGUIN_PICKUP_DISTANCE) {
      return;
    }
  }

  net.socket.send(
    JSON.stringify({
      type: "interact",
      action: "togglePenguinPickup",
    }),
  );
}

function tryAngerPenguinFromPointer(event) {
  if (!net.connected || !net.socket || net.socket.readyState !== WebSocket.OPEN) {
    return false;
  }

  if (!mrPenguin.clickTargets || mrPenguin.clickTargets.length === 0) {
    return false;
  }

  setPointerNdcFromEvent(event);
  raycaster.setFromCamera(pointerNdc, camera);
  raycaster.far = 120;
  const hits = raycaster.intersectObjects(mrPenguin.clickTargets, false);
  if (hits.length === 0) {
    return false;
  }

  net.socket.send(
    JSON.stringify({
      type: "interact",
      action: "angerPenguin",
    }),
  );
  return true;
}

function tryPlaceBuildBlock(event) {
  if (!net.connected || !net.socket || net.socket.readyState !== WebSocket.OPEN) {
    return false;
  }

  const target = getBuildInteractionTarget(event);
  if (!target) {
    return false;
  }

  const placement = getBlockPlacementFromTarget(target);
  if (!placement) {
    return false;
  }

  net.socket.send(
    JSON.stringify({
      type: "interact",
      action: "placeBlock",
      x: placement.x,
      y: placement.y,
      z: placement.z,
    }),
  );
  return true;
}

function trySitOnPlayerFromPointer(event) {
  if (!net.connected || !net.socket || net.socket.readyState !== WebSocket.OPEN || !net.playerId) {
    return false;
  }

  const targetPlayerId = getPlayerIdFromPointer(event);
  if (typeof targetPlayerId !== "string") {
    return false;
  }

  const selfState = net.playersById.get(net.playerId);
  const targetState = net.playersById.get(targetPlayerId);
  if (!selfState || !targetState || targetState.dead === true) {
    return false;
  }

  const selfPosition = selfState.position;
  const targetPosition = targetState.position;
  const selfX = Number(selfPosition?.x);
  const selfY = Number(selfPosition?.y);
  const selfZ = Number(selfPosition?.z);
  const targetX = Number(targetPosition?.x);
  const targetY = Number(targetPosition?.y);
  const targetZ = Number(targetPosition?.z);
  if (![selfX, selfY, selfZ, targetX, targetY, targetZ].every(Number.isFinite)) {
    return false;
  }

  if (Math.hypot(targetX - selfX, targetY - selfY, targetZ - selfZ) > getPlayerMountDistance(selfState, targetState)) {
    return false;
  }

  net.socket.send(
    JSON.stringify({
      type: "interact",
      action: "sitOnPlayer",
      targetPlayerId,
    }),
  );
  return true;
}

function tryDismountIfSeated() {
  if (
    !net.connected ||
    !net.socket ||
    net.socket.readyState !== WebSocket.OPEN ||
    !net.playerId
  ) {
    return false;
  }

  const selfState = net.playersById.get(net.playerId);
  if (typeof selfState?.mountedOnPlayerId !== "string") {
    return false;
  }

  net.socket.send(
    JSON.stringify({
      type: "interact",
      action: "dismountPlayer",
    }),
  );
  return true;
}

function getPlayerIdFromPointer(event) {
  if (!net.playerId) {
    return null;
  }

  const avatarMeshes = getPlayerAvatarClickMeshes();
  if (avatarMeshes.length === 0) {
    return null;
  }

  setPointerNdcFromEvent(event);
  raycaster.setFromCamera(pointerNdc, camera);
  raycaster.far = PLAYER_RAYCAST_MAX_DISTANCE;
  const hits = raycaster.intersectObjects(avatarMeshes, false);
  for (const hit of hits) {
    const targetPlayerId = hit.object?.userData?.playerId;
    if (typeof targetPlayerId === "string" && targetPlayerId !== net.playerId && targetPlayerId !== "__local__") {
      return targetPlayerId;
    }
  }
  return null;
}

function getPlayerAvatarClickMeshes() {
  const clickMeshes = [];
  for (const [playerId, avatar] of net.playerAvatarsById) {
    if (playerId === net.playerId || playerId === "__local__") {
      continue;
    }
    if (!avatar?.clickMeshes?.length) {
      continue;
    }
    for (const mesh of avatar.clickMeshes) {
      clickMeshes.push(mesh);
    }
  }
  return clickMeshes;
}

function tryDestroyBuildBlock(event) {
  if (!net.connected || !net.socket || net.socket.readyState !== WebSocket.OPEN) {
    return false;
  }

  const target = getBuildInteractionTarget(event);
  if (!target || target.kind !== "block") {
    return false;
  }

  net.socket.send(
    JSON.stringify({
      type: "interact",
      action: "destroyBlock",
      x: target.block.x,
      y: target.block.y,
      z: target.block.z,
    }),
  );
  return true;
}

function toggleMeteorStorm() {
  if (!net.connected || !net.socket || net.socket.readyState !== WebSocket.OPEN) {
    return;
  }

  net.socket.send(
    JSON.stringify({
      type: "interact",
      action: "toggleMeteorStorm",
    }),
  );
}

function isLocalMeteorStrikeActive() {
  const selfState = net.playerId ? net.playersById.get(net.playerId) : null;
  return (
    Boolean(selfState) &&
    typeof selfState.movementLockRemaining === "number" &&
    selfState.movementLockRemaining > 0
  );
}

function requestMeteorStrike() {
  if (!net.connected || !net.socket || net.socket.readyState !== WebSocket.OPEN || !net.playerId) {
    return;
  }

  if (isLocalMeteorStrikeActive()) {
    return;
  }

  const playerState = net.playersById.get(net.playerId);
  const position = playerState?.position;
  if (!position || !Number.isFinite(Number(position.x)) || !Number.isFinite(Number(position.z))) {
    return;
  }

  keys.forward = false;
  keys.backward = false;
  keys.left = false;
  keys.right = false;
  keys.shift = false;
  keys.jump = false;
  keys.parachute = false;
  keys.alt = false;
  keys.altGraph = false;
  net.jumpQueued = false;
  setHelpStatus("Meteor strike requested.");

  net.socket.send(
    JSON.stringify({
      type: "interact",
      action: "summonMeteorStrike",
    }),
  );
}

function setPointerNdcFromEvent(event) {
  const pointerLocked = document.pointerLockElement === renderer.domElement;
  if (pointerLocked) {
    pointerNdc.set(0, 0);
    return;
  }

  const rect = renderer.domElement.getBoundingClientRect();
  const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  const ny = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
  pointerNdc.set(nx, ny);
}

function getBuildInteractionTarget(event) {
  setPointerNdcFromEvent(event);
  raycaster.setFromCamera(pointerNdc, camera);
  raycaster.far = 10;

  const hits = raycaster.intersectObjects(buildScene.interactTargets, false);
  for (const hit of hits) {
    const kind = hit.object.userData.buildKind;
    if (kind === "block" && hit.object.userData.block) {
      return { kind, block: hit.object.userData.block, face: hit.face?.normal?.clone() ?? null };
    }
    if (kind === "platform" && hit.object.userData.platform) {
      return { kind, platform: hit.object.userData.platform, point: hit.point.clone(), face: hit.face?.normal?.clone() ?? null };
    }
  }

  return null;
}

function getBlockPlacementFromTarget(target) {
  if (target.kind === "block") {
    const normal = target.face;
    if (!normal) {
      return null;
    }

    return {
      x: target.block.x + Math.round(normal.x),
      y: target.block.y + Math.round(normal.y),
      z: target.block.z + Math.round(normal.z),
    };
  }

  if (target.kind === "platform") {
    const platform = target.platform;
    if (!target.face || target.face.y < 0.5) {
      return null;
    }

    const point = target.point;
    const x = Math.round(point.x);
    const z = Math.round(point.z);
    if (!getPlatformForXZ(x, z, HALF_BLOCK_SIZE)) {
      return null;
    }

    return {
      x,
      y: getPlatformBaseBlockY(platform),
      z,
    };
  }

  return null;
}

function cycleCameraMode() {
  cameraMode.index = (cameraMode.index + 1) % 3;
  updateLocalPlayerAvatar();

  if (cameraMode.index === 0) {
    setHelpStatus("First person view.", "Camera");
    return;
  }

  if (cameraMode.index === 1) {
    setHelpStatus("Third person back view.", "Camera");
    return;
  }

  setHelpStatus("Third person front view.", "Camera");
}

function syncLocalPlayerFromServer() {
  if (!net.playerId) {
    return;
  }
  const authoritative = net.playersById.get(net.playerId);
  const sample = sampleInterpolatedPosition(net.playerId);
  if (!sample && !authoritative?.position) {
    if (DEBUG_NET && net.connected) {
      const now = performance.now();
      if (net.lastStateAtMs > 0 && now - net.lastStateAtMs > 2000) {
        setHelpStatus("Connected, but no fresh state updates from server (>2s).");
      }
    }
    return;
  }

  const x = sample ? sample.x : Number(authoritative.position.x) || 0;
  const z = sample ? sample.z : Number(authoritative.position.z) || 0;
  const y = sample ? sample.y : Number(authoritative.position.y) || 0;
  const terrainY = terrainBaseForSphereAt(x, z, AVATAR_BALL_RADIUS);
  const worldY = terrainY + Math.max(0, y);
  player.position.set(x, worldY + getScaledPlayerHeight(), z);
}

function syncRenderedPlayersFromServer() {
  for (const [playerId, state] of net.playersById) {
    if (playerId === net.playerId) {
      continue;
    }

    const sample = sampleInterpolatedPosition(playerId);
    const position = sample ?? state?.position;
    if (!position) {
      continue;
    }

    const x = Number(position.x) || 0;
    const y = Number(position.y) || 0;
    const z = Number(position.z) || 0;
    const terrainY = terrainBaseForSphereAt(x, z, AVATAR_BALL_RADIUS);
    const worldY = terrainY + Math.max(0, y);
    const avatar = getOrCreatePlayerAvatar(playerId);
    const avatarScale = applyAvatarScale(avatar, state);
    avatar.root.position.set(x, worldY + (AVATAR_BALL_RADIUS * avatarScale), z);
    updateAvatarRolling(avatar);
    const yaw = Number(sample?.yaw ?? state?.yaw) || 0;
    const pitch = Number(state?.pitch) || 0;
    avatar.face.rotation.set(
      THREE.MathUtils.clamp(pitch, -MAX_PITCH, MAX_PITCH) + FACE_PITCH_UP_BIAS,
      -yaw,
      0,
      "YXZ",
    );
    updateAvatarEquipment(avatar, state, yaw);
    applyAvatarAppearance(avatar, state?.avatar);
    updateAvatarLabel(avatar, state?.name);
  }
}

function updateLocalPlayerAvatar() {
  if (!net.playerId) {
    removePlayerAvatar("__local__");
    return;
  }

  if (cameraMode.index === 0) {
    removePlayerAvatar("__local__");
    return;
  }

  const state = net.playersById.get(net.playerId);
  if (!state) {
    return;
  }

  const avatar = getOrCreatePlayerAvatar("__local__");
  avatar.root.visible = true;
  const avatarScale = applyAvatarScale(avatar, state);
  avatar.root.position.set(
    player.position.x,
    player.position.y - getScaledPlayerHeight() + (AVATAR_BALL_RADIUS * avatarScale),
    player.position.z,
  );
  updateAvatarRolling(avatar);
  avatar.face.rotation.set(
    THREE.MathUtils.clamp(Number(state.pitch) || 0, -MAX_PITCH, MAX_PITCH) + FACE_PITCH_UP_BIAS,
    -(Number(state.yaw) || 0),
    0,
    "YXZ",
  );
  updateAvatarEquipment(avatar, state);
  applyAvatarAppearance(avatar, state.avatar);
  updateAvatarLabel(avatar, state.name);
}

function updateAvatarEquipment(avatar, state, visualYaw = Number(state?.yaw) || 0) {
  if (!avatar) {
    return;
  }

  const dead = state?.dead === true;
  const jetpackVisible = state?.jetpackActive === true && !dead;
  const parachuteVisible = state?.parachuteActive === true && !dead;
  const yaw = visualYaw;

  if (avatar.jetpack) {
    avatar.jetpack.visible = jetpackVisible;
    avatar.jetpack.position.set(-Math.sin(yaw) * 0.62, 0.02, Math.cos(yaw) * 0.62);
    avatar.jetpack.rotation.set(0, -yaw, 0);
  }
  if (avatar.parachute) {
    avatar.parachute.visible = parachuteVisible;
  }
}

function updateCamera() {
  const headPosition = cameraTarget.copy(player.position);

  if (cameraMode.index === 0) {
    camera.position.copy(headPosition);
    cameraTarget.copy(camera.position).addScaledVector(lookDirection, LOOK_AHEAD_DISTANCE);
    return;
  }

  const orbitDirection = lookDirection.clone();
  if (orbitDirection.lengthSq() < 1e-6) {
    orbitDirection.set(0, 0, -1);
  } else {
    orbitDirection.normalize();
  }

  const playerScale = getLocalPlayerVisualScale();
  const cameraScale = Math.max(0.35, playerScale);
  const baseDistance = cameraMode.index === 1 ? THIRD_PERSON_CAMERA_DISTANCE : -THIRD_PERSON_FRONT_DISTANCE;
  const distance = baseDistance * cameraScale;
  camera.position.copy(headPosition).addScaledVector(orbitDirection, -distance);
  camera.position.y += THIRD_PERSON_CAMERA_HEIGHT * cameraScale;
  const minCameraY = terrainBaseForSphereAt(camera.position.x, camera.position.z, 0.2) + 0.6 * cameraScale;
  camera.position.y = Math.max(camera.position.y, minCameraY);
  cameraTarget.copy(headPosition);
}

function getLocalPlayerVisualScale() {
  const state = net.playerId ? net.playersById.get(net.playerId) : null;
  return normalizePlayerVisualScale(state?.scale);
}

function getScaledPlayerHeight() {
  return PLAYER_HEIGHT * getLocalPlayerVisualScale();
}

function createBuildScene() {
  const root = new THREE.Group();
  scene.add(root);

  const platformMaterial = new THREE.MeshStandardMaterial({
    color: 0xb8c1cc,
    roughness: 0.74,
    metalness: 0.12,
  });
  const platformEdgeMaterial = new THREE.MeshStandardMaterial({
    color: 0x8f99a8,
    roughness: 0.8,
    metalness: 0.16,
  });
  const blockMaterial = new THREE.MeshStandardMaterial({
    color: 0x8a9098,
    roughness: 0.92,
    metalness: 0.02,
  });

  const platformGroup = new THREE.Group();
  root.add(platformGroup);
  const blockGroup = new THREE.Group();
  root.add(blockGroup);

  const interactTargets = [];
  for (const platform of BUILD_PLATFORMS) {
    const terrainY = terrainHeight(platform.x, platform.z);
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(platform.width, PLATFORM_THICKNESS, platform.depth),
      platformMaterial,
    );
    body.castShadow = true;
    body.receiveShadow = true;
    body.position.set(platform.x, terrainY + platform.topY - PLATFORM_THICKNESS * 0.5, platform.z);
    body.userData.buildKind = "platform";
    body.userData.platform = platform;
    platformGroup.add(body);
    interactTargets.push(body);

    const trim = new THREE.Mesh(
      new THREE.BoxGeometry(platform.width + 0.18, 0.14, platform.depth + 0.18),
      platformEdgeMaterial,
    );
    trim.castShadow = true;
    trim.receiveShadow = true;
    trim.position.set(platform.x, terrainY + platform.topY + 0.07, platform.z);
    platformGroup.add(trim);
  }

  return {
    root,
    platformGroup,
    blockGroup,
    interactTargets,
    blockMaterial,
    blockMeshesByKey: new Map(),
  };
}

function syncRenderedBlocks() {
  const nextKeys = new Set(net.blocksByKey.keys());

  for (const [key, mesh] of buildScene.blockMeshesByKey) {
    if (nextKeys.has(key)) {
      continue;
    }
    buildScene.blockGroup.remove(mesh);
    disposeMesh(mesh);
    buildScene.blockMeshesByKey.delete(key);
    const index = buildScene.interactTargets.indexOf(mesh);
    if (index >= 0) {
      buildScene.interactTargets.splice(index, 1);
    }
  }

  for (const [key, block] of net.blocksByKey) {
    let mesh = buildScene.blockMeshesByKey.get(key);
    if (!mesh) {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(BLOCK_SIZE, BLOCK_SIZE, BLOCK_SIZE), buildScene.blockMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.buildKind = "block";
      buildScene.blockGroup.add(mesh);
      buildScene.blockMeshesByKey.set(key, mesh);
      buildScene.interactTargets.push(mesh);
    }

    mesh.position.set(block.x, terrainHeight(block.x, block.z) + block.y, block.z);
    mesh.userData.block = block;
  }
}

function clearRenderedBlocks() {
  for (const [key, mesh] of buildScene.blockMeshesByKey) {
    buildScene.blockGroup.remove(mesh);
    disposeMesh(mesh);
    buildScene.blockMeshesByKey.delete(key);
  }
  buildScene.interactTargets = buildScene.interactTargets.filter((target) => target.userData.buildKind !== "block");
}

function updateMeteors(dt) {
  if (net.meteorStormEnabled) {
    meteorFx.spawnTimer -= dt;
    while (meteorFx.spawnTimer <= 0) {
      meteorFx.spawnTimer += 0.05 + Math.random() * 0.06;
      spawnLocalMeteor();
    }
  }

  for (let i = meteorFx.activeMeteors.length - 1; i >= 0; i -= 1) {
    const meteor = meteorFx.activeMeteors[i];
    meteor.position.addScaledVector(meteor.velocity, dt);
    meteor.mesh.position.copy(meteor.position);
    meteor.mesh.rotation.x += dt * 5.8;
    meteor.mesh.rotation.y += dt * 4.1;
    meteor.trailAccumulator += dt;
    if (meteor.trailAccumulator >= METEOR_TRAIL_INTERVAL) {
      meteor.trailAccumulator = 0;
      spawnMeteorTrailParticle(meteor.position.x, meteor.position.y, meteor.position.z);
      spawnMeteorTrailParticle(meteor.position.x, meteor.position.y, meteor.position.z);
      spawnMeteorTrailParticle(meteor.position.x, meteor.position.y, meteor.position.z);
    }

    const groundY = terrainHeight(meteor.position.x, meteor.position.z);
    if (meteor.position.y > groundY) {
      continue;
    }

    const impactX = Number.isFinite(meteor.impactX) ? meteor.impactX : meteor.position.x;
    const impactZ = Number.isFinite(meteor.impactZ) ? meteor.impactZ : meteor.position.z;
    spawnMeteorImpactFx(impactX, terrainHeight(impactX, impactZ), impactZ, 2);

    scene.remove(meteor.mesh);
    disposeMesh(meteor.mesh);
    meteor.mesh.material.dispose();
    meteorFx.activeMeteors.splice(i, 1);
  }
}

function clearRenderedMeteors() {
  for (const meteor of meteorFx.activeMeteors) {
    scene.remove(meteor.mesh);
    disposeMesh(meteor.mesh);
    meteor.mesh.material.dispose();
  }
  meteorFx.activeMeteors = [];
}

function spawnLocalMeteor(target = null, options = {}) {
  const isLocalTarget = options.localTarget === true;
  const explicitTarget = target && Number.isFinite(target.x) && Number.isFinite(target.z)
    ? { x: target.x, z: target.z }
    : pickLocalMeteorTarget();
  const startY = 68 + Math.random() * 24;
  const startX = explicitTarget.x - (isLocalTarget ? (Math.random() - 0.5) * 2.2 : (Math.random() - 0.5) * 10);
  const startZ = explicitTarget.z - (isLocalTarget ? (Math.random() - 0.5) * 2.2 : (Math.random() - 0.5) * 10);
  const start = new THREE.Vector3(startX, startY, startZ);
  const end = new THREE.Vector3(explicitTarget.x, terrainHeight(explicitTarget.x, explicitTarget.z), explicitTarget.z);
  const direction = end.clone().sub(start).normalize();
  const speed = 28 + Math.random() * 7;

  const mesh = new THREE.Mesh(
    new THREE.IcosahedronGeometry(METEOR_BODY_RADIUS, 1),
    new THREE.MeshStandardMaterial({
      color: 0x5b3821,
      emissive: 0xff7a2f,
      emissiveIntensity: 1.15,
      roughness: 0.9,
      metalness: 0.02,
    }),
  );
  mesh.castShadow = true;
  mesh.position.copy(start);
  scene.add(mesh);

  meteorFx.activeMeteors.push({
    mesh,
    position: start,
    velocity: direction.multiplyScalar(speed),
    trailAccumulator: 0,
    localTarget: isLocalTarget,
    impactX: explicitTarget.x,
    impactZ: explicitTarget.z,
  });
}

function pickLocalMeteorTarget() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const x = (Math.random() - 0.5) * 420;
    const z = (Math.random() - 0.5) * 420;
    if (x >= -18 && x <= 18 && z >= -15 && z <= 15) {
      continue;
    }
    return { x, z };
  }
  return { x: 120, z: 120 };
}

function disposeMesh(mesh) {
  if (mesh.geometry) {
    mesh.geometry.dispose();
  }
}

function getOrCreatePlayerAvatar(playerId) {
  const existing = net.playerAvatarsById.get(playerId);
  if (existing) {
    return existing;
  }

  const root = new THREE.Group();
  const ball = new THREE.Group();
  root.add(ball);

  const bodyGeometry = new THREE.SphereGeometry(AVATAR_BALL_RADIUS, 28, 22);
  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.42,
    metalness: 0.08,
  });
  const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
  body.castShadow = true;
  ball.add(body);

  const face = new THREE.Group();
  root.add(face);

  const eyeGeometry = new THREE.SphereGeometry(0.1, 16, 14);
  const eyeMaterial = new THREE.MeshStandardMaterial({
    color: 0xf6fbff,
    emissive: 0x93cfff,
    emissiveIntensity: 0.65,
    roughness: 0.18,
    metalness: 0.02,
  });
  const leftEye = new THREE.Mesh(eyeGeometry, eyeMaterial);
  leftEye.position.set(-0.23, 0.13, -AVATAR_BALL_RADIUS + 0.03);
  const rightEye = leftEye.clone();
  rightEye.position.x = 0.23;
  face.add(leftEye, rightEye);

  const mouthGeometry = new THREE.BoxGeometry(0.34, 0.07, 0.028);
  const mouthMaterial = new THREE.MeshStandardMaterial({ color: 0xc77b82, roughness: 0.28, metalness: 0.02 });
  const mouth = new THREE.Mesh(mouthGeometry, mouthMaterial);
  mouth.position.set(0, -0.2, -AVATAR_BALL_RADIUS + 0.043);
  mouth.rotation.z = 0.05;
  face.add(mouth);

  const toothGeometry = new THREE.BoxGeometry(0.05, 0.07, 0.025);
  const toothMaterial = new THREE.MeshStandardMaterial({ color: 0xf8fbff, roughness: 0.2, metalness: 0.01 });
  const leftTooth = new THREE.Mesh(toothGeometry, toothMaterial);
  leftTooth.position.set(-0.07, -0.19, -AVATAR_BALL_RADIUS + 0.052);
  leftTooth.rotation.z = 0.1;
  const midTooth = leftTooth.clone();
  midTooth.position.x = 0;
  midTooth.rotation.z = 0;
  const rightTooth = leftTooth.clone();
  rightTooth.position.x = 0.07;
  rightTooth.rotation.z = -0.1;
  face.add(leftTooth, midTooth, rightTooth);

  const browGeometry = new THREE.BoxGeometry(0.2, 0.03, 0.03);
  const browMaterial = new THREE.MeshStandardMaterial({ color: 0x101010, roughness: 0.45, metalness: 0.02 });
  const leftBrow = new THREE.Mesh(browGeometry, browMaterial);
  leftBrow.position.set(-0.23, 0.27, -AVATAR_BALL_RADIUS + 0.045);
  leftBrow.rotation.z = -0.55;
  const rightBrow = leftBrow.clone();
  rightBrow.position.x = 0.23;
  rightBrow.rotation.z = 0.55;
  face.add(leftBrow, rightBrow);

  const label = createAvatarLabelSprite();
  label.position.set(0, AVATAR_LABEL_Y, 0);
  root.add(label);

  const jetpack = createAvatarJetpack();
  root.add(jetpack);

  const parachute = createAvatarParachute();
  root.add(parachute);

  const clickMeshes = [];
  root.traverse((node) => {
    if (!node || (node.isMesh !== true && node.isSprite !== true)) {
      return;
    }
    if (node === label) {
      return;
    }
    node.userData.playerId = playerId;
    node.userData.clickTarget = true;
    clickMeshes.push(node);
  });

  scene.add(root);
  const avatar = {
    root,
    ball,
    face,
    jetpack,
    parachute,
    bodyMaterial,
    label,
    labelTexture: label.material.map,
    labelCanvas: label.userData.labelCanvas,
    labelCtx: label.userData.labelCtx,
    labelName: "",
    clickMeshes,
    visualScale: 1,
    appearanceKey: "",
    bodyPatternTexture: null,
    rollingReady: false,
  };
  net.playerAvatarsById.set(playerId, avatar);
  return avatar;
}

function createMrPenguin() {
  const root = new THREE.Group();
  root.position.set(4, 0, -6);
  root.visible = false;

  const sway = new THREE.Group();
  root.add(sway);

  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: 0x181b22,
    roughness: 0.72,
    metalness: 0.04,
  });
  const bellyMaterial = new THREE.MeshStandardMaterial({
    color: 0xf7fbff,
    roughness: 0.5,
    metalness: 0.01,
  });
  const beakMaterial = new THREE.MeshStandardMaterial({
    color: 0xff9a2f,
    roughness: 0.46,
    metalness: 0.02,
  });
  const footMaterial = new THREE.MeshStandardMaterial({
    color: 0xffa63a,
    roughness: 0.58,
    metalness: 0.02,
  });
  const eyeMaterial = new THREE.MeshStandardMaterial({
    color: 0x121212,
    roughness: 0.28,
    metalness: 0.04,
  });

  const body = new THREE.Mesh(new THREE.SphereGeometry(PENGUIN_BODY_RADIUS, 24, 20), bodyMaterial);
  body.castShadow = true;
  body.scale.set(0.82, 0.96, 0.82);
  sway.add(body);

  const belly = new THREE.Mesh(new THREE.SphereGeometry(PENGUIN_BODY_RADIUS * 0.72, 20, 16), bellyMaterial);
  belly.castShadow = true;
  belly.position.set(0, -0.01, 0.26);
  belly.scale.set(0.76, 0.92, 0.42);
  sway.add(belly);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.43, 24, 20), bodyMaterial);
  head.castShadow = true;
  head.position.set(0, 0.62, 0.1);
  sway.add(head);

  const faceMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.26,
    metalness: 0.01,
  });
  const face = new THREE.Mesh(new THREE.SphereGeometry(0.28, 20, 18), faceMaterial);
  face.castShadow = true;
  face.position.set(0, 0.58, 0.3);
  face.scale.set(0.96, 0.9, 0.58);
  sway.add(face);

  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.28, 5), beakMaterial);
  beak.castShadow = true;
  beak.position.set(0, 0.56, 0.49);
  beak.rotation.x = Math.PI / 2;
  sway.add(beak);

  const eyeWhiteMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.2,
    metalness: 0.02,
  });
  const eyeWhiteGeometry = new THREE.SphereGeometry(0.072, 14, 12);
  const leftEyeWhite = new THREE.Mesh(eyeWhiteGeometry, eyeWhiteMaterial);
  leftEyeWhite.position.set(-0.11, 0.64, 0.465);
  leftEyeWhite.scale.set(1.02, 1.02, 0.82);
  const rightEyeWhite = leftEyeWhite.clone();
  rightEyeWhite.position.x = 0.11;

  const eyeGeometry = new THREE.SphereGeometry(0.022, 12, 10);
  const leftEye = new THREE.Mesh(eyeGeometry, eyeMaterial);
  leftEye.position.set(-0.11, 0.64, 0.525);
  const rightEye = leftEye.clone();
  rightEye.position.x = 0.11;
  sway.add(leftEyeWhite, rightEyeWhite, leftEye, rightEye);

  const blushMaterial = new THREE.MeshStandardMaterial({
    color: 0xffa0b1,
    roughness: 0.4,
    metalness: 0.01,
    transparent: true,
    opacity: 0.82,
  });
  const blushGeometry = new THREE.SphereGeometry(0.055, 12, 10);
  const leftBlush = new THREE.Mesh(blushGeometry, blushMaterial);
  leftBlush.position.set(-0.2, 0.51, 0.41);
  leftBlush.scale.set(1.05, 0.62, 0.26);
  const rightBlush = leftBlush.clone();
  rightBlush.position.x = 0.22;
  sway.add(leftBlush, rightBlush);

  const wingGeometry = new THREE.SphereGeometry(0.2, 16, 14);
  const leftWing = new THREE.Mesh(wingGeometry, bodyMaterial);
  leftWing.castShadow = true;
  leftWing.position.set(-0.38, 0.0, 0.04);
  leftWing.scale.set(0.3, 1.02, 0.58);
  leftWing.rotation.z = 0.58;
  const rightWing = leftWing.clone();
  rightWing.position.x = 0.46;
  rightWing.rotation.z = -0.58;
  sway.add(leftWing, rightWing);

  const footGeometry = new THREE.SphereGeometry(0.12, 14, 12);
  const leftFoot = new THREE.Mesh(footGeometry, footMaterial);
  leftFoot.castShadow = true;
  leftFoot.position.set(-0.12, -0.52, 0.12);
  leftFoot.scale.set(0.96, 0.28, 1.45);
  const rightFoot = leftFoot.clone();
  rightFoot.position.x = 0.12;
  sway.add(leftFoot, rightFoot);

  const tuftMaterial = new THREE.MeshStandardMaterial({
    color: 0x22262e,
    roughness: 0.72,
    metalness: 0.02,
  });
  const leftTuft = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.12, 3, 6), tuftMaterial);
  leftTuft.position.set(-0.045, 1.03, 0.02);
  leftTuft.rotation.z = 0.32;
  const midTuft = leftTuft.clone();
  midTuft.position.x = 0;
  midTuft.rotation.z = 0;
  const rightTuft = leftTuft.clone();
  rightTuft.position.x = 0.05;
  rightTuft.rotation.z = -0.32;
  sway.add(leftTuft, midTuft, rightTuft);

  const label = createAvatarLabelSprite();
  label.position.set(0, 1.36, 0);
  root.add(label);

  scene.add(root);

  const initialYaw = 0;
  root.rotation.y = initialYaw;

  const penguinLabel = {
    label,
    labelTexture: label.material.map,
    labelCanvas: label.userData.labelCanvas,
    labelCtx: label.userData.labelCtx,
    labelName: "",
  };
  updateAvatarLabel(penguinLabel, "Mr. Penguin");

  return {
    root,
    sway,
    label,
    body,
    head,
    face,
    belly,
    beak,
    bodyMaterial,
    bellyMaterial,
    faceMaterial,
    blushMaterial,
    leftEyeWhite,
    rightEyeWhite,
    leftEye,
    rightEye,
    leftWing,
    rightWing,
    leftFoot,
    rightFoot,
    phase: Math.random() * Math.PI * 2,
    blink: Math.random() * 1.5,
    lastX: root.position.x,
    lastZ: root.position.z,
    previousState: "idle",
    clickTargets: [
      body,
      belly,
      head,
      face,
      beak,
      leftEyeWhite,
      rightEyeWhite,
      leftEye,
      rightEye,
      leftBlush,
      rightBlush,
      leftWing,
      rightWing,
      leftFoot,
      rightFoot,
    ],
  };
}

function createAvatarJetpack() {
  const group = new THREE.Group();
  group.visible = false;
  group.position.set(0, 0.02, 0.62);

  const frameMaterial = new THREE.MeshStandardMaterial({
    color: 0x2c3442,
    roughness: 0.72,
    metalness: 0.22,
  });
  const tankMaterial = new THREE.MeshStandardMaterial({
    color: 0xdbe6f4,
    roughness: 0.34,
    metalness: 0.7,
    emissive: 0x244a62,
    emissiveIntensity: 0.16,
  });
  const accentMaterial = new THREE.MeshStandardMaterial({
    color: 0xff7043,
    roughness: 0.46,
    metalness: 0.18,
    emissive: 0x6f2616,
    emissiveIntensity: 0.22,
  });
  const nozzleMaterial = new THREE.MeshStandardMaterial({
    color: 0x565f6f,
    roughness: 0.42,
    metalness: 0.6,
  });
  const glowMaterial = new THREE.MeshStandardMaterial({
    color: 0xfff1b8,
    emissive: 0xff9d2f,
    emissiveIntensity: 0.85,
    roughness: 0.3,
    metalness: 0.02,
  });

  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.92, 0.2), frameMaterial);
  spine.castShadow = true;
  spine.position.set(0, 0.02, 0.02);
  group.add(spine);

  const upperPlate = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.16, 0.24), frameMaterial);
  upperPlate.castShadow = true;
  upperPlate.position.set(0, 0.28, 0.03);
  group.add(upperPlate);

  const lowerPlate = upperPlate.clone();
  lowerPlate.position.y = -0.26;
  group.add(lowerPlate);

  const core = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.4, 0.22), accentMaterial);
  core.castShadow = true;
  core.position.set(0, 0.02, 0.09);
  group.add(core);

  const ventGeometry = new THREE.BoxGeometry(0.18, 0.045, 0.04);
  for (const ventY of [-0.08, 0.02, 0.12]) {
    const vent = new THREE.Mesh(ventGeometry, frameMaterial);
    vent.castShadow = true;
    vent.position.set(0, ventY, 0.22);
    group.add(vent);
  }

  const tankGeometry = new THREE.CapsuleGeometry(0.12, 0.5, 6, 14);
  const leftTank = new THREE.Mesh(tankGeometry, tankMaterial);
  leftTank.castShadow = true;
  leftTank.rotation.z = Math.PI;
  leftTank.position.set(-0.31, 0.03, -0.02);
  const rightTank = leftTank.clone();
  rightTank.position.x = 0.28;
  group.add(leftTank, rightTank);

  const tankBandGeometry = new THREE.BoxGeometry(0.1, 0.76, 0.06);
  const leftBand = new THREE.Mesh(tankBandGeometry, frameMaterial);
  leftBand.castShadow = true;
  leftBand.position.set(-0.31, 0.03, 0.11);
  const rightBand = leftBand.clone();
  rightBand.position.x = 0.31;
  group.add(leftBand, rightBand);

  const strapGeometry = new THREE.BoxGeometry(0.82, 0.08, 0.08);
  const strapMaterial = new THREE.MeshStandardMaterial({ color: 0x202734, roughness: 0.84, metalness: 0.06 });
  const topStrap = new THREE.Mesh(strapGeometry, strapMaterial);
  topStrap.castShadow = true;
  topStrap.position.set(0, 0.21, 0.12);
  const bottomStrap = topStrap.clone();
  bottomStrap.position.y = -0.18;
  group.add(topStrap, bottomStrap);

  const hoseCurveLeft = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.16, -0.08, 0.15),
    new THREE.Vector3(-0.22, -0.2, 0.14),
    new THREE.Vector3(-0.24, -0.28, 0.05),
  ]);
  const hoseGeometry = new THREE.TubeGeometry(hoseCurveLeft, 14, 0.026, 8, false);
  const hoseMaterial = new THREE.MeshStandardMaterial({ color: 0x1a1f29, roughness: 0.9, metalness: 0.04 });
  const leftHose = new THREE.Mesh(hoseGeometry, hoseMaterial);
  leftHose.castShadow = true;
  const rightHose = leftHose.clone();
  rightHose.scale.x = -1;
  group.add(leftHose, rightHose);

  const nozzleOuterGeometry = new THREE.CylinderGeometry(0.08, 0.11, 0.22, 14);
  const leftNozzle = new THREE.Mesh(nozzleOuterGeometry, nozzleMaterial);
  leftNozzle.castShadow = true;
  leftNozzle.position.set(-0.28, -0.33, 0.02);
  const rightNozzle = leftNozzle.clone();
  rightNozzle.position.x = 0.28;
  group.add(leftNozzle, rightNozzle);

  const nozzleInnerGeometry = new THREE.CylinderGeometry(0.045, 0.065, 0.16, 12);
  const leftNozzleInner = new THREE.Mesh(nozzleInnerGeometry, frameMaterial);
  leftNozzleInner.castShadow = true;
  leftNozzleInner.position.set(-0.28, -0.35, 0.02);
  const rightNozzleInner = leftNozzleInner.clone();
  rightNozzleInner.position.x = 0.28;
  group.add(leftNozzleInner, rightNozzleInner);

  const glowGeometry = new THREE.SphereGeometry(0.05, 10, 8);
  const leftGlow = new THREE.Mesh(glowGeometry, glowMaterial);
  leftGlow.position.set(-0.28, -0.46, 0.02);
  const rightGlow = leftGlow.clone();
  rightGlow.position.x = 0.28;
  group.add(leftGlow, rightGlow);

  const finGeometry = new THREE.BoxGeometry(0.08, 0.3, 0.02);
  const leftFin = new THREE.Mesh(finGeometry, accentMaterial);
  leftFin.castShadow = true;
  leftFin.position.set(-0.42, -0.02, 0.02);
  leftFin.rotation.z = -0.28;
  const rightFin = leftFin.clone();
  rightFin.position.x = 0.42;
  rightFin.rotation.z = 0.28;
  group.add(leftFin, rightFin);

  return group;
}

function createAvatarParachute() {
  const group = new THREE.Group();
  group.visible = false;
  group.position.set(0, 2.45, 0);

  const canopyGeometry = new THREE.SphereGeometry(1.55, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2.15);
  const canopyMaterial = new THREE.MeshStandardMaterial({
    color: 0xff5a48,
    roughness: 0.64,
    metalness: 0.03,
    side: THREE.DoubleSide,
  });
  const canopy = new THREE.Mesh(canopyGeometry, canopyMaterial);
  canopy.castShadow = true;
  canopy.receiveShadow = true;
  canopy.position.y = -0.12;
  group.add(canopy);

  const capGeometry = new THREE.SphereGeometry(0.2, 12, 10);
  const capMaterial = new THREE.MeshStandardMaterial({ color: 0xfde6c8, roughness: 0.7, metalness: 0.04 });
  const cap = new THREE.Mesh(capGeometry, capMaterial);
  cap.castShadow = true;
  cap.position.set(0, -0.08, 0);
  group.add(cap);

  const cordMaterial = new THREE.LineBasicMaterial({ color: 0xf7f0e4, transparent: true, opacity: 0.92 });
  const anchors = [
    [-0.95, 0.1, -0.2],
    [0.95, 0.1, -0.2],
    [-0.72, 0.1, 0.62],
    [0.72, 0.1, 0.62],
  ];
  for (const [x, y, z] of anchors) {
    const points = [new THREE.Vector3(x, y, z), new THREE.Vector3(x * 0.12, -2.18, z * 0.12)];
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const line = new THREE.Line(geometry, cordMaterial);
    group.add(line);
  }

  return group;
}

function createSpawnTemple() {
  const root = new THREE.Group();
  const spawnX = 0;
  const spawnZ = 0;
  const baseY = terrainHeight(spawnX, spawnZ) + 0.12;
  root.position.set(spawnX, baseY, spawnZ);

  const marbleMaterial = new THREE.MeshStandardMaterial({
    color: 0xf7f7f2,
    roughness: 0.62,
    metalness: 0.02,
  });
  const marbleShadeMaterial = new THREE.MeshStandardMaterial({
    color: 0xe6e5dc,
    roughness: 0.68,
    metalness: 0.02,
  });
  const accentMaterial = new THREE.MeshStandardMaterial({
    color: 0xd8d2c3,
    roughness: 0.74,
    metalness: 0.01,
  });

  const podium = new THREE.Mesh(new THREE.BoxGeometry(28, 1.8, 22), marbleShadeMaterial);
  podium.receiveShadow = true;
  podium.castShadow = true;
  podium.position.y = 0.9;
  root.add(podium);

  const innerPodium = new THREE.Mesh(new THREE.BoxGeometry(22, 0.9, 16), marbleMaterial);
  innerPodium.receiveShadow = true;
  innerPodium.castShadow = true;
  innerPodium.position.y = 2.1;
  root.add(innerPodium);

  const stairGeometry = new THREE.BoxGeometry(12, 0.36, 2.3);
  for (let i = 0; i < 4; i += 1) {
    const stair = new THREE.Mesh(stairGeometry, marbleMaterial);
    stair.receiveShadow = true;
    stair.castShadow = true;
    stair.position.set(0, 0.18 + i * 0.36, 9.6 - i * 1.55);
    stair.scale.x = 1 + i * 0.18;
    root.add(stair);
  }

  const columnGeometry = new THREE.CylinderGeometry(0.66, 0.78, 8.6, 18, 1);
  const capitalGeometry = new THREE.CylinderGeometry(0.96, 0.82, 0.52, 18, 1);
  const baseGeometry = new THREE.CylinderGeometry(0.9, 1.02, 0.38, 18, 1);
  const columnXs = [-8.2, -4.1, 0, 4.1, 8.2];
  const sideZs = [-5.9, 5.9];

  for (const x of columnXs) {
    for (const z of sideZs) {
      if (x === 0 && z === 5.9) {
        continue;
      }
      addTempleColumn(root, x, 6.75, z, columnGeometry, capitalGeometry, baseGeometry, marbleMaterial, accentMaterial);
    }
  }

  const sideXs = [-10.1, 10.1];
  const sideColumnsZ = [-2.95, 0, 2.95];
  for (const x of sideXs) {
    for (const z of sideColumnsZ) {
      addTempleColumn(root, x, 6.75, z, columnGeometry, capitalGeometry, baseGeometry, marbleMaterial, accentMaterial);
    }
  }

  const architrave = new THREE.Mesh(new THREE.BoxGeometry(23.6, 1.2, 14.2), marbleMaterial);
  architrave.castShadow = true;
  architrave.receiveShadow = true;
  architrave.position.y = 11.2;
  root.add(architrave);

  const frieze = new THREE.Mesh(new THREE.BoxGeometry(24.6, 0.78, 15.2), accentMaterial);
  frieze.castShadow = true;
  frieze.receiveShadow = true;
  frieze.position.y = 12.15;
  root.add(frieze);

  const frontPediment = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 7.2, 24.8, 3, 1), marbleMaterial);
  frontPediment.rotation.z = Math.PI / 2;
  frontPediment.rotation.y = Math.PI / 2;
  frontPediment.position.set(0, 13.45, 7.45);
  frontPediment.castShadow = true;
  root.add(frontPediment);

  const backPediment = frontPediment.clone();
  backPediment.position.z = -7.45;
  root.add(backPediment);

  const roofLeft = new THREE.Mesh(new THREE.BoxGeometry(12.8, 0.56, 15), marbleShadeMaterial);
  roofLeft.position.set(-3.35, 14.35, 0);
  roofLeft.rotation.z = -0.34;
  roofLeft.castShadow = true;
  roofLeft.receiveShadow = true;
  root.add(roofLeft);

  const roofRight = roofLeft.clone();
  roofRight.position.x = 3.35;
  roofRight.rotation.z = 0.34;
  root.add(roofRight);

  const rearWall = new THREE.Mesh(new THREE.BoxGeometry(15.6, 6.2, 0.7), marbleShadeMaterial);
  rearWall.position.set(0, 6.2, -5.45);
  rearWall.castShadow = true;
  rearWall.receiveShadow = true;
  root.add(rearWall);

  const altar = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.1, 3.2), marbleMaterial);
  altar.position.set(0, 3.15, -0.5);
  altar.castShadow = true;
  altar.receiveShadow = true;
  root.add(altar);

  const brazierGeometry = new THREE.CylinderGeometry(0.58, 0.8, 0.75, 16);
  for (const x of [-5.8, 5.8]) {
    const brazier = new THREE.Mesh(brazierGeometry, accentMaterial);
    brazier.position.set(x, 3.2, 6.6);
    brazier.castShadow = true;
    brazier.receiveShadow = true;
    root.add(brazier);

    const fire = new THREE.Mesh(
      new THREE.ConeGeometry(0.34, 0.9, 7),
      new THREE.MeshStandardMaterial({
        color: 0xfff0c7,
        emissive: 0xffd27a,
        emissiveIntensity: 0.85,
        roughness: 0.42,
      }),
    );
    fire.position.set(x, 3.95, 6.6);
    fire.castShadow = true;
    root.add(fire);
  }

  scene.add(root);
}

function addTempleColumn(
  root,
  x,
  y,
  z,
  columnGeometry,
  capitalGeometry,
  baseGeometry,
  shaftMaterial,
  accentMaterial,
) {
  const shaft = new THREE.Mesh(columnGeometry, shaftMaterial);
  shaft.position.set(x, y, z);
  shaft.castShadow = true;
  shaft.receiveShadow = true;
  root.add(shaft);

  const capital = new THREE.Mesh(capitalGeometry, accentMaterial);
  capital.position.set(x, y + 4.55, z);
  capital.castShadow = true;
  capital.receiveShadow = true;
  root.add(capital);

  const base = new THREE.Mesh(baseGeometry, accentMaterial);
  base.position.set(x, y - 4.5, z);
  base.castShadow = true;
  base.receiveShadow = true;
  root.add(base);
}

function updateMrPenguin(dt) {
  const sample = sampleInterpolatedPenguin();
  const authoritative = net.penguinState;
  if (!sample && !authoritative?.position) {
    mrPenguin.root.visible = false;
    return;
  }

  const x = sample ? sample.x : Number(authoritative.position.x) || 0;
  const z = sample ? sample.z : Number(authoritative.position.z) || 0;
  const y = sample ? sample.y : Number(authoritative.position.y) || 0;
  const yaw = sample ? sample.yaw : Number(authoritative.yaw) || 0;
  const state = sample?.state ?? sanitizePenguinState(authoritative?.state);
  const stateTimer = Number(authoritative?.stateTimer) || 0;
  const held = typeof authoritative?.heldByPlayerId === "string";
  const holderId = authoritative?.heldByPlayerId;
  const inflating = state === "inflating";
  const exploded = state === "exploded";
  const chasing = state === "chase";
  const explosionFlash = exploded && stateTimer > 5 - PENGUIN_EXPLOSION_FLASH_SECONDS;
  if (state === "exploded" && mrPenguin.previousState !== "exploded") {
    spawnPenguinExplosionFx(x, y, z);
  }
  mrPenguin.previousState = state;

  const dx = x - mrPenguin.lastX;
  const dz = z - mrPenguin.lastZ;
  mrPenguin.lastX = x;
  mrPenguin.lastZ = z;
  const horizontalSpeed = dt > 0 ? Math.hypot(dx, dz) / dt : 0;
  const walking = !held && !inflating && !exploded && (state === "walk" || chasing || horizontalSpeed > 0.2);

  if (held && typeof holderId === "string") {
    const holderState = net.playersById.get(holderId);
    const holderSample = sampleInterpolatedPosition(holderId);
    const holderPosition = holderId === net.playerId
      ? { x: player.position.x, y: player.position.y - PLAYER_HEIGHT, z: player.position.z }
      : holderSample ?? holderState?.position;

    if (holderPosition) {
      const holderX = Number(holderPosition.x) || 0;
      const holderY = holderId === net.playerId
        ? Number(holderPosition.y) || 0
        : terrainBaseForSphereAt(holderX, Number(holderPosition.z) || 0, AVATAR_BALL_RADIUS) +
          Math.max(0, Number(holderPosition.y) || 0) +
          AVATAR_BALL_RADIUS;
      const holderZ = Number(holderPosition.z) || 0;
      const holderYaw = Number(holderState?.yaw) || yaw;
      mrPenguin.root.position.x = holderX + Math.sin(holderYaw) * PENGUIN_HELD_OFFSET_FORWARD;
      mrPenguin.root.position.z = holderZ - Math.cos(holderYaw) * PENGUIN_HELD_OFFSET_FORWARD;
      mrPenguin.root.position.y = holderY + PENGUIN_HELD_OFFSET_UP;
      mrPenguin.root.rotation.y = holderYaw;
    } else {
      mrPenguin.root.position.x = x;
      mrPenguin.root.position.z = z;
      mrPenguin.root.rotation.y = yaw;
      mrPenguin.root.position.y = y + PENGUIN_BODY_RADIUS;
    }
  } else {
    mrPenguin.root.position.x = x;
    mrPenguin.root.position.z = z;
    mrPenguin.root.rotation.y = yaw;
    const groundY = terrainBaseForSphereAt(x, z, PENGUIN_BODY_RADIUS);
    mrPenguin.root.position.y = groundY + Math.max(0, y) + PENGUIN_BODY_RADIUS + 0.08;
  }
  mrPenguin.root.visible = !exploded || explosionFlash;

  mrPenguin.phase += dt * (walking ? 9.2 : 2.2);
  const walkCycle = Math.sin(mrPenguin.phase);
  const inflateProgress = inflating ? THREE.MathUtils.clamp(1 - stateTimer / 1.2, 0, 1) : 0;
  const bounce = inflating
    ? Math.sin(mrPenguin.phase * 3.6) * 0.045
    : walking
      ? Math.abs(walkCycle) * 0.075
      : Math.sin(mrPenguin.phase * 0.55) * 0.024;
  const swayAngle = inflating
    ? Math.sin(mrPenguin.phase * 3.1) * 0.1
    : walking
      ? walkCycle * 0.12
      : Math.sin(mrPenguin.phase * 0.35) * 0.025;
  mrPenguin.sway.position.y = bounce;
  mrPenguin.sway.rotation.z = swayAngle + (held ? Math.sin(mrPenguin.phase * 1.8) * 0.05 : 0);
  const bodyScale = explosionFlash ? 1.95 : 1 + inflateProgress * 0.7;
  mrPenguin.body.scale.set(0.82 * bodyScale, 0.96 * bodyScale, 0.82 * bodyScale);
  mrPenguin.head.scale.set(bodyScale, bodyScale, bodyScale);
  mrPenguin.face.scale.set(0.96 * bodyScale, 0.9 * bodyScale, 0.58 * bodyScale);
  mrPenguin.belly.scale.set(0.76 * bodyScale, (held ? 0.96 : 0.92) * bodyScale, (held ? 0.46 : 0.42) * bodyScale);
  mrPenguin.leftWing.rotation.z = inflating
    ? 1.15 + Math.sin(mrPenguin.phase * 4.5) * 0.06
    : held
      ? 0.95 + Math.sin(mrPenguin.phase * 1.5) * 0.08
      : 0.58 + (walking ? walkCycle * 0.22 : 0.12);
  mrPenguin.rightWing.rotation.z = inflating
    ? -1.15 - Math.sin(mrPenguin.phase * 4.5) * 0.06
    : held
      ? -0.95 - Math.sin(mrPenguin.phase * 1.5) * 0.08
      : -0.58 - (walking ? walkCycle * 0.22 : 0.12);
  mrPenguin.leftFoot.position.z = 0.16 + (walking ? walkCycle * 0.075 : 0);
  mrPenguin.rightFoot.position.z = 0.16 - (walking ? walkCycle * 0.075 : 0);
  mrPenguin.blink -= dt;
  const blinkScale = mrPenguin.blink <= 0 ? 0.14 : 1;
  const eyeWhiteScale = inflating || chasing ? 1.35 : held ? 1.26 : 1.02;
  const pupilWidth = inflating ? 0.3 : held ? 0.42 : chasing ? 0.5 : 1;
  const pupilHeight = inflating ? blinkScale * 0.35 : held ? blinkScale * 0.5 : chasing ? blinkScale * 0.7 : blinkScale;
  if (mrPenguin.blink <= -0.12) {
    mrPenguin.blink = 2.2 + Math.random() * 2.4;
  }
  mrPenguin.bodyMaterial.color.set(inflating || explosionFlash ? 0xe55353 : chasing ? 0x5f1616 : 0x181b22);
  mrPenguin.bodyMaterial.emissive.set(inflating || explosionFlash ? 0xa31212 : chasing ? 0x280606 : 0x000000);
  mrPenguin.bodyMaterial.emissiveIntensity = inflating ? 0.9 : explosionFlash ? 1.35 : chasing ? 0.38 : 0;
  mrPenguin.bellyMaterial.color.set(inflating || explosionFlash ? 0xffb0b0 : 0xf7fbff);
  mrPenguin.faceMaterial.color.set(inflating || explosionFlash ? 0xffd6d6 : 0xffffff);
  mrPenguin.blushMaterial.opacity = inflating || chasing ? 0.28 : 0.82;
  mrPenguin.leftEyeWhite.scale.set(eyeWhiteScale, eyeWhiteScale, 0.82);
  mrPenguin.rightEyeWhite.scale.set(eyeWhiteScale, eyeWhiteScale, 0.82);
  mrPenguin.leftEye.scale.set(pupilWidth, pupilHeight, pupilWidth);
  mrPenguin.rightEye.scale.set(pupilWidth, pupilHeight, pupilWidth);
  mrPenguin.beak.scale.set(inflating ? 1.15 : held ? 1.05 : 1, held ? 0.92 : 1, inflating ? 1.28 : held ? 1.16 : 1);
  mrPenguin.beak.rotation.x = Math.PI / 2 + (inflating ? 0.18 : held ? 0.12 : chasing ? 0.08 : 0);
}

function spawnPenguinExplosionFx(x, y, z) {
  for (let i = 0; i < 28; i += 1) {
    const particle = new THREE.Mesh(
      new THREE.SphereGeometry(0.08 + Math.random() * 0.08, 8, 8),
      new THREE.MeshStandardMaterial({
        color: i % 3 === 0 ? 0xfff3c4 : i % 3 === 1 ? 0xff6b6b : 0x2b1b1b,
        emissive: i % 3 === 0 ? 0xffc85a : 0x9e1c1c,
        emissiveIntensity: 0.9,
        roughness: 0.42,
      }),
    );
    particle.position.set(
      x + (Math.random() - 0.5) * 0.6,
      terrainBaseForSphereAt(x, z, PENGUIN_BODY_RADIUS) + Math.max(0, y) + PENGUIN_BODY_RADIUS + 0.35,
      z + (Math.random() - 0.5) * 0.6,
    );
    particle.castShadow = true;
    scene.add(particle);
    penguinFx.particles.push({
      mesh: particle,
      velocity: new THREE.Vector3(
        (Math.random() - 0.5) * 7.5,
        2.2 + Math.random() * 3.8,
        (Math.random() - 0.5) * 7.5,
      ),
      life: 0.7 + Math.random() * 0.4,
      age: 0,
    });
  }
}

function updatePenguinExplosionFx(dt) {
  if (penguinFx.particles.length === 0) {
    return;
  }

  for (let i = penguinFx.particles.length - 1; i >= 0; i -= 1) {
    const particle = penguinFx.particles[i];
    particle.age += dt;
    if (particle.age >= particle.life) {
      scene.remove(particle.mesh);
      particle.mesh.geometry.dispose();
      particle.mesh.material.dispose();
      penguinFx.particles.splice(i, 1);
      continue;
    }

    particle.velocity.y -= 10 * dt;
    particle.mesh.position.addScaledVector(particle.velocity, dt);
    const scale = 1 - particle.age / particle.life;
    particle.mesh.scale.setScalar(Math.max(0.08, scale));
    particle.mesh.material.opacity = scale;
    particle.mesh.material.transparent = true;
  }
}

function spawnMeteorTrailParticle(x, y, z) {
  const particle = new THREE.Mesh(
    new THREE.SphereGeometry(0.24 + Math.random() * 0.18, 7, 7),
    new THREE.MeshStandardMaterial({
      color: Math.random() > 0.5 ? 0xffd588 : 0xff7b36,
      emissive: 0xff7a2f,
      emissiveIntensity: 1.6,
      roughness: 0.52,
      transparent: true,
      opacity: 0.96,
    }),
  );
  particle.position.set(
    x + (Math.random() - 0.5) * 1.1,
    y + (Math.random() - 0.5) * 1.1,
    z + (Math.random() - 0.5) * 1.1,
  );
  scene.add(particle);
  meteorFx.trailParticles.push({
    mesh: particle,
    velocity: new THREE.Vector3((Math.random() - 0.5) * 1.8, -1.2 - Math.random() * 2.1, (Math.random() - 0.5) * 1.8),
    age: 0,
    life: 0.42 + Math.random() * 0.24,
  });
}

function spawnMeteorImpactFx(x, y, z, intensity) {
  const baseY = terrainHeight(x, z) + y;
  const count = 60 + Math.round(intensity * 18);

  for (let i = 0; i < count; i += 1) {
    const hot = i % 3 === 0;
    const particle = new THREE.Mesh(
      new THREE.SphereGeometry(hot ? 0.28 : 0.22, 8, 8),
      new THREE.MeshStandardMaterial({
        color: hot ? 0xffd37a : 0x4f2f1f,
        emissive: hot ? 0xff8c3a : 0x2a1208,
        emissiveIntensity: hot ? 1.6 : 0.55,
        roughness: 0.58,
        transparent: true,
        opacity: 1,
      }),
    );
    particle.position.set(
      x + (Math.random() - 0.5) * 1.8,
      baseY + 0.6 + Math.random() * 1.1,
      z + (Math.random() - 0.5) * 1.8,
    );
    particle.castShadow = true;
    scene.add(particle);
    meteorFx.impactParticles.push({
      mesh: particle,
      velocity: new THREE.Vector3(
        (Math.random() - 0.5) * (10.5 + intensity * 2.2),
        5.8 + Math.random() * (7.4 + intensity * 1.2),
        (Math.random() - 0.5) * (10.5 + intensity * 2.2),
      ),
      age: 0,
      life: 1 + Math.random() * 0.6,
    });
  }
}

function updateMeteorParticles(dt) {
  updateMeteorParticleSet(meteorFx.trailParticles, dt, {
    gravity: 1.4,
    minScale: 0.14,
  });
  updateMeteorParticleSet(meteorFx.impactParticles, dt, {
    gravity: 11.5,
    minScale: 0.08,
  });
}

function updateMeteorParticleSet(particles, dt, options) {
  if (particles.length === 0) {
    return;
  }

  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const particle = particles[i];
    particle.age += dt;
    if (particle.age >= particle.life) {
      scene.remove(particle.mesh);
      particle.mesh.geometry.dispose();
      particle.mesh.material.dispose();
      particles.splice(i, 1);
      continue;
    }

    particle.velocity.y -= options.gravity * dt;
    particle.mesh.position.addScaledVector(particle.velocity, dt);
    const scale = Math.max(options.minScale, 1 - particle.age / particle.life);
    particle.mesh.scale.setScalar(scale);
    particle.mesh.material.opacity = scale;
  }
}

function updateAvatarRolling(avatar) {
  if (!avatar.rollingReady) {
    avatar.rollingReady = true;
    avatar.lastX = avatar.root.position.x;
    avatar.lastZ = avatar.root.position.z;
    return;
  }

  const dx = avatar.root.position.x - avatar.lastX;
  const dz = avatar.root.position.z - avatar.lastZ;
  avatar.lastX = avatar.root.position.x;
  avatar.lastZ = avatar.root.position.z;

  rollDelta.set(dx, 0, dz);
  const distance = rollDelta.length();
  if (distance <= 1e-6) {
    return;
  }

  rollAxis.set(rollDelta.z, 0, -rollDelta.x).normalize();
  const visualScale = Number.isFinite(avatar.visualScale) ? avatar.visualScale : 1;
  const ballRadius = AVATAR_BALL_RADIUS * Math.max(0.1, visualScale);
  const angle = distance / ballRadius;
  rollQuat.setFromAxisAngle(rollAxis, angle);
  avatar.ball.quaternion.premultiply(rollQuat);
}

function handleCollisionAudio(rawCollisions) {
  if (!Array.isArray(rawCollisions) || rawCollisions.length === 0) {
    return;
  }

  const context = ensureAudioContext();
  if (!context || context.state !== "running") {
    return;
  }

  const listenerX = player.position.x;
  const listenerY = player.position.y;
  const listenerZ = player.position.z;
  const maxDistance = 36;

  for (const collision of rawCollisions) {
    if (!collision || typeof collision !== "object") {
      continue;
    }

    const x = Number(collision.x) || 0;
    const y = Number(collision.y) || 0;
    const z = Number(collision.z) || 0;
    const intensity = Number(collision.intensity) || 0;
    if (intensity <= 0) {
      continue;
    }

    const distance = Math.hypot(x - listenerX, y - listenerY, z - listenerZ);
    if (distance > maxDistance) {
      continue;
    }

    const distanceGain = THREE.MathUtils.clamp(1 - distance / maxDistance, 0, 1);
    const gain = THREE.MathUtils.clamp(distanceGain * distanceGain * (0.08 + intensity * 0.065), 0, 0.42);
    if (gain <= 0.001) {
      continue;
    }

    playCollisionClick(context, gain, intensity);
  }
}

function ensureAudioContext() {
  if (!audio.context) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      return null;
    }
    audio.context = new AudioCtx();
  }

  if (audio.context.state === "suspended") {
    audio.context.resume().catch(() => {});
  }

  return audio.context;
}

function playCollisionClick(context, gainAmount, intensity) {
  const now = context.currentTime;
  const duration = 0.055;
  const oscillator = context.createOscillator();
  const gainNode = context.createGain();
  const highpass = context.createBiquadFilter();
  const pitch = 220 + Math.min(420, intensity * 120);

  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(pitch, now);
  oscillator.frequency.exponentialRampToValueAtTime(Math.max(90, pitch * 0.58), now + duration);

  highpass.type = "highpass";
  highpass.frequency.setValueAtTime(110, now);

  gainNode.gain.setValueAtTime(0.0001, now);
  gainNode.gain.exponentialRampToValueAtTime(gainAmount, now + 0.006);
  gainNode.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  oscillator.connect(highpass);
  highpass.connect(gainNode);
  gainNode.connect(context.destination);

  oscillator.start(now);
  oscillator.stop(now + duration + 0.01);
}

function applyAvatarAppearance(avatar, rawAvatarStyle) {
  const colorHex = normalizeAvatarColor(rawAvatarStyle?.color);
  const pattern = sanitizeAvatarPattern(rawAvatarStyle?.pattern);
  const key = `${colorHex}|${pattern}`;
  if (avatar.appearanceKey === key) {
    return;
  }
  avatar.appearanceKey = key;

  if (avatar.bodyPatternTexture) {
    avatar.bodyPatternTexture.dispose();
    avatar.bodyPatternTexture = null;
  }

  const texture = createAvatarBodyTexture(colorHex, pattern);
  avatar.bodyPatternTexture = texture;
  avatar.bodyMaterial.color.set(0xffffff);
  avatar.bodyMaterial.map = texture;
  avatar.bodyMaterial.needsUpdate = true;
}

function applyAvatarScale(avatar, state) {
  const scale = normalizePlayerVisualScale(state?.scale);
  if (avatar.visualScale !== scale) {
    avatar.visualScale = scale;
    avatar.root.scale.setScalar(scale);
  }
  return scale;
}

function createAvatarBodyTexture(colorHex, pattern) {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }

  const base = new THREE.Color(colorHex);
  const dark = base.clone().multiplyScalar(0.42);
  const light = base.clone().lerp(new THREE.Color(0xffffff), 0.16);
  ctx.fillStyle = `#${base.getHexString()}`;
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = `#${dark.getHexString()}`;
  if (pattern === "stripes") {
    const stripe = 14;
    for (let x = 0; x < size; x += stripe * 2) {
      ctx.fillRect(x, 0, stripe, size);
    }
    ctx.fillStyle = `#${light.getHexString()}`;
    for (let x = stripe; x < size; x += stripe * 2) {
      ctx.fillRect(x, 0, Math.max(2, Math.floor(stripe * 0.24)), size);
    }
  } else if (pattern === "checker") {
    const cell = 14;
    for (let y = 0; y < size; y += cell) {
      for (let x = 0; x < size; x += cell) {
        if (((x / cell) + (y / cell)) % 2 === 0) {
          ctx.fillRect(x, y, cell, cell);
        }
      }
    }
    ctx.strokeStyle = `#${light.getHexString()}`;
    ctx.lineWidth = 1;
    for (let n = 0; n <= size; n += cell) {
      ctx.beginPath();
      ctx.moveTo(n, 0);
      ctx.lineTo(n, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, n);
      ctx.lineTo(size, n);
      ctx.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1.4, 1.4);
  return texture;
}

function updateAvatarLabel(avatar, rawName) {
  const hasName = typeof rawName === "string" && rawName.trim().length > 0;
  if (!hasName) {
    avatar.label.visible = false;
    avatar.labelName = "";
    return;
  }

  const safeName = sanitizeNickname(rawName);
  avatar.label.visible = true;
  if (avatar.labelName === safeName) {
    return;
  }
  avatar.labelName = safeName;

  const ctx = avatar.labelCtx;
  const canvas = avatar.labelCanvas;
  if (!ctx || !canvas) {
    return;
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = "bold 60px Segoe UI";
  const textWidth = ctx.measureText(safeName).width;
  const boxWidth = Math.max(120, Math.min(canvas.width - 8, Math.ceil(textWidth + 40)));
  const boxHeight = 92;
  const boxX = Math.floor((canvas.width - boxWidth) * 0.5);
  const boxY = Math.floor((canvas.height - boxHeight) * 0.5);

  drawRoundRect(ctx, boxX, boxY, boxWidth, boxHeight, 14);
  ctx.fillStyle = "rgba(7, 12, 20, 0.72)";
  ctx.fill();
  ctx.strokeStyle = "rgba(210, 232, 255, 0.7)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#f3f8ff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(safeName, canvas.width / 2, canvas.height / 2);
  avatar.label.scale.set(boxWidth * LABEL_PIXELS_TO_WORLD_X, boxHeight * LABEL_PIXELS_TO_WORLD_Y, 1);
  avatar.labelTexture.needsUpdate = true;
}

function createAvatarLabelSprite() {
  const canvas = document.createElement("canvas");
  canvas.width = 384;
  canvas.height = 96;
  const ctx = canvas.getContext("2d");
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(1.9, 0.48, 1);
  sprite.renderOrder = 3;
  sprite.userData.labelCanvas = canvas;
  sprite.userData.labelCtx = ctx;
  return sprite;
}

function normalizePlayerVisualScale(rawScale) {
  const scale = Number(rawScale);
  if (!Number.isFinite(scale)) {
    return 1;
  }
  return THREE.MathUtils.clamp(scale, 0.1, 10);
}

function formatPlayerScale(scale) {
  if (scale >= 1) {
    return `${Number(scale.toFixed(1))}x`;
  }
  return `1/${Number((1 / scale).toFixed(1))}x`;
}

function getPlayerMountDistance(a, b) {
  return getPlayerCollisionRadius(a) + getPlayerCollisionRadius(b) + PLAYER_MOUNT_EXTRA_DISTANCE;
}

function getPlayerCollisionRadius(state) {
  return AVATAR_BALL_RADIUS * normalizePlayerVisualScale(state?.scale);
}

function removePlayerAvatar(playerId) {
  const avatar = net.playerAvatarsById.get(playerId);
  if (!avatar) {
    return;
  }

  scene.remove(avatar.root);
  avatar.root.traverse((node) => {
    if (node.geometry) {
      node.geometry.dispose();
    }
    if (node.material) {
      if (Array.isArray(node.material)) {
        for (const material of node.material) {
          if (material.map) {
            material.map.dispose();
          }
          material.dispose();
        }
      } else {
        if (node.material.map) {
          node.material.map.dispose();
        }
        node.material.dispose();
      }
    }
  });
  if (avatar.labelTexture) {
    avatar.labelTexture.dispose();
  }
  net.playerAvatarsById.delete(playerId);
}

function sampleInterpolatedPosition(playerId) {
  const samples = net.samplesByPlayerId.get(playerId);
  if (!samples || samples.length < 2) {
    return null;
  }

  const renderAtMs = performance.now() - net.interpolationDelayMs;
  if (renderAtMs <= samples[0].atMs) {
    return samples[0];
  }

  const lastSample = samples[samples.length - 1];
  if (renderAtMs >= lastSample.atMs) {
    return lastSample;
  }

  for (let i = 1; i < samples.length; i += 1) {
    const current = samples[i];
    if (renderAtMs > current.atMs) {
      continue;
    }
    const previous = samples[i - 1];
    const spanMs = Math.max(1, current.atMs - previous.atMs);
    const alpha = THREE.MathUtils.clamp((renderAtMs - previous.atMs) / spanMs, 0, 1);
    return {
      x: THREE.MathUtils.lerp(previous.x, current.x, alpha),
      y: THREE.MathUtils.lerp(previous.y, current.y, alpha),
      z: THREE.MathUtils.lerp(previous.z, current.z, alpha),
      yaw: previous.yaw +
        Math.atan2(Math.sin(current.yaw - previous.yaw), Math.cos(current.yaw - previous.yaw)) * alpha,
    };
  }

  return lastSample;
}

function sampleInterpolatedPenguin() {
  const samples = net.penguinSamples;
  if (!samples || samples.length < 2) {
    return samples?.[0] ?? null;
  }

  const renderAtMs = performance.now() - net.interpolationDelayMs;
  if (renderAtMs <= samples[0].atMs) {
    return samples[0];
  }

  const lastSample = samples[samples.length - 1];
  if (renderAtMs >= lastSample.atMs) {
    return lastSample;
  }

  for (let i = 1; i < samples.length; i += 1) {
    const current = samples[i];
    if (renderAtMs > current.atMs) {
      continue;
    }
    const previous = samples[i - 1];
    const spanMs = Math.max(1, current.atMs - previous.atMs);
    const alpha = THREE.MathUtils.clamp((renderAtMs - previous.atMs) / spanMs, 0, 1);
    const yawDelta = Math.atan2(Math.sin(current.yaw - previous.yaw), Math.cos(current.yaw - previous.yaw));
    return {
      x: THREE.MathUtils.lerp(previous.x, current.x, alpha),
      y: THREE.MathUtils.lerp(previous.y, current.y, alpha),
      z: THREE.MathUtils.lerp(previous.z, current.z, alpha),
      yaw: previous.yaw + yawDelta * alpha,
      state: alpha < 0.5 ? previous.state : current.state,
    };
  }

  return lastSample;
}

function setHelpStatus(text, title = "Click to Play") {
  const nextText = text;
  const nextTitle = title;

  if (helpTitle) {
    helpTitle.textContent = nextTitle;
  }
  if (helpText) {
    helpText.textContent = nextText;
  }
}

function initSettingsUi() {
  const savedCrosshair = window.localStorage.getItem("hra.crosshairPixels");
  if (typeof savedCrosshair === "string") {
    settingsState.crosshairPixels = parseCrosshairPixels(savedCrosshair);
  }

  renderCrosshair();
  renderCrosshairEditor();
  updateSettingsUi();
}

function handleEscapePressed() {
  if (!net.connected) {
    return;
  }

  if (settingsState.open) {
    if (settingsState.editingCrosshair) {
      showSettingsHome();
      return;
    }
    closeSettings();
    return;
  }

  const pointerLocked = document.pointerLockElement === renderer.domElement;
  if (pointerLocked) {
    settingsState.openAfterPointerUnlock = true;
    unlockPointer();
    return;
  }

  openSettings();
}

function openSettings() {
  settingsState.open = true;
  resetMovementKeys();
  dragLookActive = false;
  updateSettingsUi();
}

function closeSettings() {
  settingsState.open = false;
  settingsState.editingCrosshair = false;
  settingsState.openAfterPointerUnlock = false;
  stopCrosshairDrawing();
  updateSettingsUi();
  setHelpStatus("Mouse released. Click panel or press L to capture again.", "Mouse Free");
}

function openCrosshairEditor() {
  settingsState.editingCrosshair = true;
  updateSettingsUi();
  renderCrosshairEditor();
}

function showSettingsHome() {
  settingsState.editingCrosshair = false;
  stopCrosshairDrawing();
  updateSettingsUi();
}

function updateSettingsUi() {
  document.body.classList.toggle("settings-open", settingsState.open);

  if (settingsOverlay) {
    settingsOverlay.hidden = !settingsState.open;
  }
  if (settingsTitle) {
    settingsTitle.textContent = settingsState.editingCrosshair ? "Edit CrossHair" : "Settings";
  }
  if (settingsHome) {
    settingsHome.hidden = settingsState.editingCrosshair;
  }
  if (crosshairEditor) {
    crosshairEditor.hidden = !settingsState.editingCrosshair;
  }
}

function createEmptyCrosshairPixels() {
  return Array.from({ length: CROSSHAIR_GRID_SIZE * CROSSHAIR_GRID_SIZE }, () => 0);
}

function createDefaultCrosshairPixels() {
  const pixels = createEmptyCrosshairPixels();
  const centerIndex = (CROSSHAIR_REFERENCE_Y * CROSSHAIR_GRID_SIZE) + CROSSHAIR_REFERENCE_X;
  if (centerIndex >= 0 && centerIndex < pixels.length) {
    pixels[centerIndex] = 1;
  }
  return pixels;
}

function parseCrosshairPixels(rawValue) {
  try {
    const parsed = JSON.parse(rawValue);
    if (!Array.isArray(parsed) || parsed.length !== CROSSHAIR_GRID_SIZE * CROSSHAIR_GRID_SIZE) {
      return createDefaultCrosshairPixels();
    }
    return parsed.map((value) => (value ? 1 : 0));
  } catch {
    return createDefaultCrosshairPixels();
  }
}

function persistCrosshairPixels() {
  window.localStorage.setItem("hra.crosshairPixels", JSON.stringify(settingsState.crosshairPixels));
}

function renderCrosshair() {
  if (!(crosshairCanvas instanceof HTMLCanvasElement)) {
    return;
  }

  const ctx = crosshairCanvas.getContext("2d");
  if (!ctx) {
    return;
  }

  const { width, height } = crosshairCanvas;
  ctx.clearRect(0, 0, width, height);
  const cellSize = Math.floor(Math.min(width, height) / CROSSHAIR_GRID_SIZE);
  const drawSize = cellSize * CROSSHAIR_GRID_SIZE;
  const offsetX = Math.floor((width - drawSize) / 2);
  const offsetY = Math.floor((height - drawSize) / 2);

  ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
  ctx.shadowColor = "rgba(255, 255, 255, 0.55)";
  ctx.shadowBlur = 10;
  for (let y = 0; y < CROSSHAIR_GRID_SIZE; y += 1) {
    for (let x = 0; x < CROSSHAIR_GRID_SIZE; x += 1) {
      if (!settingsState.crosshairPixels[(y * CROSSHAIR_GRID_SIZE) + x]) {
        continue;
      }
      ctx.fillRect(offsetX + (x * cellSize), offsetY + (y * cellSize), cellSize, cellSize);
    }
  }
}

function renderCrosshairEditor() {
  if (!(crosshairEditorCanvas instanceof HTMLCanvasElement)) {
    return;
  }

  const ctx = crosshairEditorCanvas.getContext("2d");
  if (!ctx) {
    return;
  }

  const { width, height } = crosshairEditorCanvas;
  const cellSize = width / CROSSHAIR_GRID_SIZE;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#07101b";
  ctx.fillRect(0, 0, width, height);

  for (let y = 0; y < CROSSHAIR_GRID_SIZE; y += 1) {
    for (let x = 0; x < CROSSHAIR_GRID_SIZE; x += 1) {
      const filled = settingsState.crosshairPixels[(y * CROSSHAIR_GRID_SIZE) + x] === 1;
      if (filled) {
        ctx.fillStyle = "#f5fbff";
        ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
      } else if (x === CROSSHAIR_REFERENCE_X && y === CROSSHAIR_REFERENCE_Y) {
        ctx.fillStyle = "#39d353";
        ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
      }
      ctx.strokeStyle = "rgba(170, 208, 255, 0.18)";
      ctx.strokeRect(x * cellSize, y * cellSize, cellSize, cellSize);
    }
  }
}

function onCrosshairEditorPointerDown(event) {
  if (!(crosshairEditorCanvas instanceof HTMLCanvasElement)) {
    return;
  }

  if (event.button !== 0 && event.button !== 2) {
    return;
  }

  event.preventDefault();
  settingsState.pointerDrawing = true;
  settingsState.drawValue = event.button === 2 ? 0 : 1;
  applyCrosshairEditorPointer(event);
}

function onCrosshairEditorPointerMove(event) {
  if (!settingsState.pointerDrawing) {
    return;
  }
  applyCrosshairEditorPointer(event);
}

function stopCrosshairDrawing() {
  settingsState.pointerDrawing = false;
}

function applyCrosshairEditorPointer(event) {
  if (!(crosshairEditorCanvas instanceof HTMLCanvasElement)) {
    return;
  }

  const rect = crosshairEditorCanvas.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) {
    return;
  }

  const x = Math.floor(((event.clientX - rect.left) / rect.width) * CROSSHAIR_GRID_SIZE);
  const y = Math.floor(((event.clientY - rect.top) / rect.height) * CROSSHAIR_GRID_SIZE);
  const index = (y * CROSSHAIR_GRID_SIZE) + x;
  if (index < 0 || index >= settingsState.crosshairPixels.length) {
    return;
  }

  if (settingsState.crosshairPixels[index] === settingsState.drawValue) {
    return;
  }

  settingsState.crosshairPixels[index] = settingsState.drawValue;
  persistCrosshairPixels();
  renderCrosshair();
  renderCrosshairEditor();
}

function resetMovementKeys() {
  keys.forward = false;
  keys.backward = false;
  keys.left = false;
  keys.right = false;
  keys.alt = false;
  keys.altGraph = false;
  keys.shift = false;
  keys.jump = false;
  keys.parachute = false;
  net.jumpQueued = false;
}

function updateThreatOverlay() {
  if (!threatOverlay) {
    return;
  }

  if (isLocalPlayerDead()) {
    threatOverlay.hidden = true;
    return;
  }

  const targeted =
    typeof net.playerId === "string" &&
    net.penguinState?.state === "chase" &&
    net.penguinState?.angerTargetPlayerId === net.playerId;

  threatOverlay.hidden = !targeted;
}

function updateDeathOverlay() {
  if (!deathOverlay) {
    return;
  }

  deathOverlay.hidden = !isLocalPlayerDead();
}

function isLocalPlayerDead() {
  if (!net.playerId) {
    return false;
  }

  return net.playersById.get(net.playerId)?.dead === true;
}

function initConnectUi() {
  const savedNickname = window.localStorage.getItem("hra.nickname");
  const savedAvatarColor = window.localStorage.getItem("hra.avatarColor");
  const savedAvatarPattern = window.localStorage.getItem("hra.avatarPattern");
  const savedAvatarScale = window.localStorage.getItem("hra.avatarScale");
  if (typeof savedNickname === "string" && savedNickname.trim() !== "") {
    net.nickname = sanitizeNickname(savedNickname);
  }
  if (typeof savedAvatarColor === "string") {
    net.avatarColor = normalizeAvatarColor(savedAvatarColor);
  }
  if (typeof savedAvatarPattern === "string") {
    net.avatarPattern = sanitizeAvatarPattern(savedAvatarPattern);
  }
  if (typeof savedAvatarScale === "string") {
    net.avatarScale = normalizePlayerVisualScale(savedAvatarScale);
  }
  if (nickInput) {
    nickInput.value = net.nickname;
  }
  if (colorInput) {
    colorInput.value = net.avatarColor;
  }
  if (patternSelect) {
    patternSelect.value = net.avatarPattern;
  }
  syncScaleInputs(net.avatarScale);
  renderAvatarPreview(net.avatarColor, net.avatarPattern);
  updateConnectUi();
  updateWeatherChip();
  setHelpStatus(
    "Enter nickname and connect. Then click panel or press L to capture mouse. SPACE jumps (and dismounts when seated), SHIFT + SPACE uses jetpack, CTRL opens parachute while falling. Left click breaks blocks, right click seats on player or places blocks. N opens settings, AltGr + Z calls a meteor on your position.",
    "Ready",
  );
}

function startConnectFromUi() {
  if (net.connected || net.connecting) {
    return;
  }
  net.reconnectEnabled = true;
  ensureAudioContext();
  net.nickname = sanitizeNickname(nickInput?.value);
  net.avatarColor = normalizeAvatarColor(colorInput?.value);
  net.avatarPattern = sanitizeAvatarPattern(patternSelect?.value);
  net.avatarScale = normalizePlayerVisualScale(scaleNumberInput?.value ?? scaleInput?.value);
  renderAvatarPreview(net.avatarColor, net.avatarPattern);
  if (nickInput) {
    nickInput.value = net.nickname;
  }
  if (colorInput) {
    colorInput.value = net.avatarColor;
  }
  if (patternSelect) {
    patternSelect.value = net.avatarPattern;
  }
  syncScaleInputs(net.avatarScale);
  window.localStorage.setItem("hra.nickname", net.nickname);
  window.localStorage.setItem("hra.avatarColor", net.avatarColor);
  window.localStorage.setItem("hra.avatarPattern", net.avatarPattern);
  window.localStorage.setItem("hra.avatarScale", String(net.avatarScale));
  connectToServer();
}

function onScaleInputChanged(rawValue) {
  net.avatarScale = normalizePlayerVisualScale(rawValue);
  syncScaleInputs(net.avatarScale);
}

function syncScaleInputs(scale) {
  const normalizedScale = normalizePlayerVisualScale(scale);
  const value = String(Number(normalizedScale.toFixed(1)));
  if (scaleInput) {
    scaleInput.value = value;
  }
  if (scaleNumberInput) {
    scaleNumberInput.value = value;
  }
  if (scaleOutput) {
    scaleOutput.value = formatPlayerScale(normalizedScale);
    scaleOutput.textContent = formatPlayerScale(normalizedScale);
  }
}

function initDevNotifications() {
  if (!import.meta.hot) {
    return;
  }

  let clientUpdateOverlayTimer = null;
  import.meta.hot.on("dev:client-update-pending", (data) => {
    clearTimeout(clientUpdateOverlayTimer);
    clientUpdateOverlayTimer = setTimeout(() => {
      const delayMs = Number(data?.delayMs);
      const seconds = Math.max(1, Math.round((Number.isFinite(delayMs) ? delayMs : 1400) / 100) / 10);
      showDevOverlay("Client Updating", `Client changes detected. Reloading this tab in about ${seconds}s.`);
    }, CLIENT_UPDATE_OVERLAY_DEBOUNCE_MS);
  });
}

function showDevOverlay(title, text) {
  unlockPointer();
  if (devOverlayTitle) {
    devOverlayTitle.textContent = title;
  }
  if (devOverlayText) {
    devOverlayText.textContent = text;
  }
  if (devOverlay) {
    devOverlay.hidden = false;
  }
}

function hideDevOverlay() {
  if (devOverlay) {
    devOverlay.hidden = true;
  }
}

function scheduleReconnect(delayMs) {
  if (!net.reconnectEnabled) {
    return;
  }

  clearReconnectTimer();
  net.reconnectTimer = window.setTimeout(() => {
    net.reconnectTimer = null;
    if (!net.connected && !net.connecting) {
      connectToServer();
    }
  }, delayMs);
}

function clearReconnectTimer() {
  if (net.reconnectTimer !== null) {
    window.clearTimeout(net.reconnectTimer);
    net.reconnectTimer = null;
  }
}

function isReconnectExpected() {
  return net.restartExpectedUntilMs > performance.now();
}

function onAvatarOptionsChanged() {
  const color = normalizeAvatarColor(colorInput?.value);
  const pattern = sanitizeAvatarPattern(patternSelect?.value);
  renderAvatarPreview(color, pattern);
}

function renderAvatarPreview(colorHex, pattern) {
  if (!(avatarPreviewCanvas instanceof HTMLCanvasElement)) {
    return;
  }

  const ctx = avatarPreviewCanvas.getContext("2d");
  if (!ctx) {
    return;
  }

  const size = avatarPreviewCanvas.width;
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.5, size * 0.5 - 1, 0, Math.PI * 2);
  ctx.clip();

  const base = new THREE.Color(colorHex);
  const dark = base.clone().multiplyScalar(0.42);
  const light = base.clone().lerp(new THREE.Color(0xffffff), 0.16);

  ctx.fillStyle = `#${base.getHexString()}`;
  ctx.fillRect(0, 0, size, size);

  if (pattern === "stripes") {
    const stripe = 10;
    ctx.fillStyle = `#${dark.getHexString()}`;
    for (let x = 0; x < size; x += stripe * 2) {
      ctx.fillRect(x, 0, stripe, size);
    }
    ctx.fillStyle = `#${light.getHexString()}`;
    for (let x = stripe; x < size; x += stripe * 2) {
      ctx.fillRect(x, 0, 2, size);
    }
  } else if (pattern === "checker") {
    const cell = 9;
    ctx.fillStyle = `#${dark.getHexString()}`;
    for (let y = 0; y < size; y += cell) {
      for (let x = 0; x < size; x += cell) {
        if (((x / cell) + (y / cell)) % 2 === 0) {
          ctx.fillRect(x, y, cell, cell);
        }
      }
    }
  }

  const gloss = ctx.createRadialGradient(size * 0.34, size * 0.28, 2, size * 0.34, size * 0.28, size * 0.46);
  gloss.addColorStop(0, "rgba(255,255,255,0.42)");
  gloss.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gloss;
  ctx.fillRect(0, 0, size, size);

  ctx.restore();
}

function updateConnectUi() {
  document.body.classList.toggle("connected", net.connected);
  const disabled = net.connected || net.connecting;
  if (nickInput) {
    nickInput.disabled = disabled;
  }
  if (colorInput) {
    colorInput.disabled = disabled;
  }
  if (patternSelect) {
    patternSelect.disabled = disabled;
  }
  if (scaleInput) {
    scaleInput.disabled = disabled;
  }
  if (scaleNumberInput) {
    scaleNumberInput.disabled = disabled;
  }
  if (connectButton) {
    connectButton.disabled = disabled;
    connectButton.textContent = net.connecting ? "Connecting..." : "Connect";
  }
}

function updateNetDebug() {
  if (!DEBUG_NET) {
    return;
  }

  const now = performance.now();
  if (now - net.lastDebugLogAtMs < 1000) {
    return;
  }
  net.lastDebugLogAtMs = now;

  const stateAgeMs = net.lastStateAtMs > 0 ? Math.round(now - net.lastStateAtMs) : -1;
  console.debug(
    "[client][net]",
    `connected=${net.connected}`,
    `inputsSent=${net.sentInputs}`,
    `statesRecv=${net.recvStates}`,
    `stateAgeMs=${stateAgeMs}`,
  );
}

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

function terrainHeight(x, z) {
  const distanceFromCenter = Math.hypot(x, z);
  const centerRadius = WORLD_SIZE * 0.2;
  const transition = WORLD_SIZE * 0.25;
  const t = THREE.MathUtils.clamp((distanceFromCenter - centerRadius) / transition, 0, 1);
  const roughness = smoothstep(t);

  const mountains = fbm(x * 0.01, z * 0.01, 4, 2.0, 0.5) * (3.0 + roughness * 5.2);
  const hills = fbm(x * 0.03, z * 0.03, 3, 2.1, 0.55) * (0.95 + roughness * 1.1);
  const ripples = fbm(x * 0.085, z * 0.085, 2, 2.0, 0.5) * 0.08;

  return mountains + hills + ripples;
}

function terrainBaseForSphereAt(x, z, radius) {
  let requiredCenterY = terrainHeight(x, z) + radius;

  const rings = [
    { scale: 0.5, samples: 8 },
    { scale: 0.95, samples: 12 },
  ];

  for (const ring of rings) {
    const d = radius * ring.scale;
    const centerLift = Math.sqrt(Math.max(0, radius * radius - d * d));
    for (let i = 0; i < ring.samples; i += 1) {
      const angle = (i / ring.samples) * Math.PI * 2;
      const sx = x + Math.cos(angle) * d;
      const sz = z + Math.sin(angle) * d;
      const h = terrainHeight(sx, sz);
      requiredCenterY = Math.max(requiredCenterY, h + centerLift);
    }
  }

  return requiredCenterY - radius - GROUND_CONTACT_VISUAL_BIAS;
}

function fbm(x, z, octaves, lacunarity, gain) {
  let sum = 0;
  let amp = 1;
  let freq = 1;

  for (let i = 0; i < octaves; i += 1) {
    sum += amp * valueNoise(x * freq, z * freq);
    freq *= lacunarity;
    amp *= gain;
  }

  return sum;
}

function valueNoise(x, z) {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = x - x0;
  const tz = z - z0;

  const u = smoothstep(tx);
  const v = smoothstep(tz);

  const n00 = rand2(x0, z0);
  const n10 = rand2(x0 + 1, z0);
  const n01 = rand2(x0, z0 + 1);
  const n11 = rand2(x0 + 1, z0 + 1);

  const nx0 = THREE.MathUtils.lerp(n00, n10, u);
  const nx1 = THREE.MathUtils.lerp(n01, n11, u);
  return THREE.MathUtils.lerp(nx0, nx1, v) * 2 - 1;
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function rand2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function sanitizeNickname(rawName) {
  if (typeof rawName !== "string") {
    return "pilot";
  }
  const cleaned = rawName.replace(/\s+/g, " ").trim().slice(0, 20);
  return cleaned.length > 0 ? cleaned : "pilot";
}

function normalizeAvatarColor(rawColor) {
  if (typeof rawColor !== "string") {
    return DEFAULT_AVATAR_COLOR;
  }
  const trimmed = rawColor.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return DEFAULT_AVATAR_COLOR;
}

function sanitizeAvatarPattern(rawPattern) {
  if (typeof rawPattern !== "string") {
    return DEFAULT_AVATAR_PATTERN;
  }
  return AVATAR_PATTERNS.has(rawPattern) ? rawPattern : DEFAULT_AVATAR_PATTERN;
}

function parsePort(value, fallback) {
  const parsed = Number(value);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return fallback;
}

function drawRoundRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width * 0.5, height * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function createTerrainDetailTexture(rendererInstance) {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }

  ctx.fillStyle = "#8aac70";
  ctx.fillRect(0, 0, size, size);

  // Macro checker gives better motion perception than fine noise alone.
  const macro = 32;
  for (let y = 0; y < size; y += macro) {
    for (let x = 0; x < size; x += macro) {
      const even = ((x / macro) + (y / macro)) % 2 === 0;
      ctx.fillStyle = even ? "rgba(120, 152, 96, 0.22)" : "rgba(86, 120, 68, 0.22)";
      ctx.fillRect(x, y, macro, macro);
    }
  }

  for (let i = 0; i < 3600; i += 1) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const shade = 112 + Math.floor(Math.random() * 72);
    ctx.fillStyle = `rgb(${shade - 22}, ${shade}, ${shade - 28})`;
    ctx.fillRect(x, y, 1, 1);
  }

  ctx.strokeStyle = "rgba(55, 82, 44, 0.45)";
  ctx.lineWidth = 1;
  for (let i = -size; i < size * 2; i += 20) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i - size, size);
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(132, 170, 108, 0.22)";
  for (let i = 0; i <= size; i += 32) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(56, 56);
  texture.anisotropy = rendererInstance.capabilities.getMaxAnisotropy();
  return texture;
}
