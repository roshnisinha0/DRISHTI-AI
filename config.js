/**
 * Core configuration for Drishti AI.
 * All user-facing distance values are expressed strictly in approximate walking steps.
 */

export const STRIDE_PRESETS = Object.freeze({
  short: {
    id: 'short',
    label: 'Short / Cautious',
    description: 'Shorter, careful walking pace (more steps for the same span)',
    multiplier: 0.78,
    // Internal ratio only — never exposed in feet or metres
    _baseStrideUnits: 0.56,
  },
  average: {
    id: 'average',
    label: 'Average Stride',
    description: 'Standard everyday walking stride',
    multiplier: 1.0,
    _baseStrideUnits: 0.72,
  },
  long: {
    id: 'long',
    label: 'Long / Brisk',
    description: 'Longer, brisk walking stride (fewer steps for the same span)',
    multiplier: 1.24,
    _baseStrideUnits: 0.89,
  },
});

export const DEFAULT_SETTINGS = Object.freeze({
  stridePreset: 'average',
  customStrideMultiplier: 1.0, // 0.60x to 1.50x
  depthScaleFactor: 5.2,       // Calibrated inverse-depth -> internal distance scale
  analysisIntervalMs: 1000,    // Continuous analysis cadence
  cooldownMs: 7000,            // Deduplication window for identical announcements
  confidenceThreshold: 0.42,   // Minimum YOLO confidence to consider
  reliableConfidenceFloor: 0.52,
  speechRate: 1.05,
  speechVolume: 1.0,
  muted: false,
  groupVehicles: true,
  hapticsEnabled: true,
  showDepthOverlay: false,
  maxAnnouncementsPerCycle: 2,
});

export const FRIENDLY_LABELS = Object.freeze({
  person: 'Person',
  bicycle: 'Bicycle',
  car: 'Vehicle',
  motorcycle: 'Motorcycle',
  bus: 'Vehicle',
  train: 'Train',
  truck: 'Vehicle',
  boat: 'Boat',
  'traffic light': 'Traffic light',
  'fire hydrant': 'Hydrant',
  'stop sign': 'Stop sign',
  'parking meter': 'Parking meter',
  bench: 'Bench',
  bird: 'Bird',
  cat: 'Cat',
  dog: 'Dog',
  horse: 'Horse',
  chair: 'Chair',
  couch: 'Couch',
  'potted plant': 'Plant',
  bed: 'Bed',
  'dining table': 'Table',
  toilet: 'Toilet',
  tv: 'Screen',
  laptop: 'Laptop',
  backpack: 'Backpack',
  umbrella: 'Umbrella',
  handbag: 'Bag',
  suitcase: 'Suitcase',
  bottle: 'Bottle',
  cup: 'Cup',
  refrigerator: 'Refrigerator',
  sink: 'Sink',
  oven: 'Oven',
  microwave: 'Microwave',
  door: 'Door',
});

/**
 * Priority boost for mobility-critical hazards (higher = announced first).
 */
export const OBSTACLE_PRIORITY = Object.freeze({
  Person: 1.35,
  Vehicle: 1.4,
  Motorcycle: 1.35,
  Bicycle: 1.3,
  Dog: 1.2,
  Chair: 1.15,
  Table: 1.15,
  Bench: 1.15,
  Couch: 1.1,
  Hydrant: 1.15,
  Suitcase: 1.1,
  Plant: 1.05,
});

export const SAFETY_DISCLAIMER =
  'Drishti AI is a software-only assistive camera tool. AI object detection and monocular step estimates can be inaccurate or unavailable in poor lighting, glare, occlusion, or fast movement. It is NOT a replacement for a white cane, guide dog, or established mobility assistance.';

export function formatFriendlyLabel(rawLabel, groupVehicles = true) {
  const key = String(rawLabel || 'object').toLowerCase().trim();
  if (!groupVehicles && (key === 'car' || key === 'bus' || key === 'truck')) {
    return key.charAt(0).toUpperCase() + key.slice(1);
  }
  if (FRIENDLY_LABELS[key]) {
    return FRIENDLY_LABELS[key];
  }
  return key.charAt(0).toUpperCase() + key.slice(1);
}
