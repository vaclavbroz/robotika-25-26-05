export const BLOCK_SIZE = 1;
export const HALF_BLOCK_SIZE = BLOCK_SIZE * 0.5;
export const PLATFORM_THICKNESS = 0.9;
export const BUILD_INTERACT_DISTANCE = 8.5;

export const BUILD_PLATFORMS = [
  { platformId: "north", x: 0, z: -38, width: 12, depth: 12, topY: 0.55 },
  { platformId: "east", x: 34, z: -8, width: 10, depth: 10, topY: 0.7 },
  { platformId: "west", x: -34, z: 12, width: 10, depth: 10, topY: 0.62 },
  { platformId: "south", x: 12, z: 36, width: 14, depth: 10, topY: 0.82 },
];

export function makeBlockKey(x, y, z) {
  return `${x},${y},${z}`;
}

export function parseBlockKey(key) {
  if (typeof key !== "string") {
    return null;
  }

  const [x, y, z] = key.split(",").map((value) => Number(value));
  if (![x, y, z].every(Number.isInteger)) {
    return null;
  }

  return { x, y, z };
}

export function getPlatformBounds(platform) {
  const halfWidth = platform.width * 0.5;
  const halfDepth = platform.depth * 0.5;
  return {
    minX: platform.x - halfWidth,
    maxX: platform.x + halfWidth,
    minZ: platform.z - halfDepth,
    maxZ: platform.z + halfDepth,
    topY: platform.topY,
    minY: platform.topY - PLATFORM_THICKNESS,
  };
}

export function isXZInsidePlatform(platform, x, z, inset = 0) {
  const bounds = getPlatformBounds(platform);
  return (
    x >= bounds.minX + inset &&
    x <= bounds.maxX - inset &&
    z >= bounds.minZ + inset &&
    z <= bounds.maxZ - inset
  );
}

export function getPlatformForXZ(x, z, inset = 0) {
  for (const platform of BUILD_PLATFORMS) {
    if (isXZInsidePlatform(platform, x, z, inset)) {
      return platform;
    }
  }
  return null;
}

export function isValidBlockCoordinate(x, y, z) {
  return Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(z);
}

export function getPlatformBaseBlockY(platform) {
  return Math.round(platform.topY + HALF_BLOCK_SIZE);
}

export function getBlockTopY(blockY) {
  return blockY + HALF_BLOCK_SIZE;
}

export function getBlockBottomY(blockY) {
  return blockY - HALF_BLOCK_SIZE;
}
