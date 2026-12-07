import { STRIDE_PRESETS, formatFriendlyLabel, OBSTACLE_PRIORITY } from './config.js';

/**
 * Computes horizontal frame direction label from bounding box center.
 * @param {number[]} bbox - [xmin, ymin, xmax, ymax]
 * @param {number} frameWidth
 * @returns {'to the left' | 'ahead' | 'to the right'}
 */
export function getHorizontalDirection(bbox, frameWidth) {
  if (!frameWidth || frameWidth <= 0) return 'ahead';
  const [xmin, , xmax] = bbox;
  const cxRatio = ((xmin + xmax) * 0.5) / frameWidth;
  if (cxRatio < 0.36) return 'to the left';
  if (cxRatio > 0.64) return 'to the right';
  return 'ahead';
}

/**
 * Evaluates frame brightness & contrast so covered/dark/overexposed lenses
 * trigger honest uncertainty rather than fabricated step counts.
 * @param {Uint8ClampedArray} rgbaData
 * @param {number} stride - Pixel sampling stride for speed
 */
export function assessFrameQuality(rgbaData, stride = 17) {
  if (!rgbaData || rgbaData.length < 4) {
    return { reliable: false, reason: 'empty camera frame', meanLuma: 0, lumaStd: 0 };
  }

  let count = 0;
  let sum = 0;
  let sumSq = 0;
  const step = Math.max(4, stride * 4);

  for (let i = 0; i < rgbaData.length; i += step) {
    const luma = 0.299 * rgbaData[i] + 0.587 * rgbaData[i + 1] + 0.114 * rgbaData[i + 2];
    sum += luma;
    sumSq += luma * luma;
    count++;
  }

  if (count === 0) {
    return { reliable: false, reason: 'empty camera frame', meanLuma: 0, lumaStd: 0 };
  }

  const meanLuma = sum / count;
  const variance = Math.max(0, sumSq / count - meanLuma * meanLuma);
  const lumaStd = Math.sqrt(variance);

  if (meanLuma < 16) {
    return { reliable: false, reason: 'very dark scene', meanLuma, lumaStd };
  }
  if (meanLuma > 246 && lumaStd < 12) {
    return { reliable: false, reason: 'extreme glare or overexposure', meanLuma, lumaStd };
  }
  if (lumaStd < 6.5) {
    return { reliable: false, reason: 'flat contrast or obstructed lens', meanLuma, lumaStd };
  }

  return { reliable: true, reason: null, meanLuma, lumaStd };
}

/**
 * Computes global depth map dynamic range to detect collapsed monocular depth predictions.
 * @param {Float32Array | number[]} depthData
 * @param {number} width
 * @param {number} height
 */
export function assessDepthMapQuality(depthData, width, height) {
  if (!depthData || depthData.length === 0 || width <= 0 || height <= 0) {
    return { reliable: false, reason: 'depth map unavailable', min: 0, max: 0, range: 0 };
  }

  let min = Infinity;
  let max = -Infinity;
  const sampleStep = Math.max(1, Math.floor(depthData.length / 4096));

  for (let i = 0; i < depthData.length; i += sampleStep) {
    const v = depthData[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }

  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { reliable: false, reason: 'non-finite depth output', min: 0, max: 0, range: 0 };
  }

  const range = max - min;
  if (range < 0.35) {
    return { reliable: false, reason: 'flat monocular depth signal', min, max, range };
  }

  return { reliable: true, reason: null, min, max, range };
}

/**
 * Samples the central region of a bounding box in the monocular inverse-depth tensor
 * to avoid background bleed at box borders.
 * @param {Float32Array | number[]} depthData
 * @param {number} depthWidth
 * @param {number} depthHeight
 * @param {number[]} bbox - [xmin, ymin, xmax, ymax] in depth map coordinates
 */
export function sampleBoxDepthStats(depthData, depthWidth, depthHeight, bbox) {
  const [rawXmin, rawYmin, rawXmax, rawYmax] = bbox;
  const boxW = Math.max(1, rawXmax - rawXmin);
  const boxH = Math.max(1, rawYmax - rawYmin);

  // Sample inner 50% horizontally and inner 55% vertically (centered slightly toward torso/center)
  const x0 = Math.max(0, Math.floor(rawXmin + boxW * 0.25));
  const x1 = Math.min(depthWidth - 1, Math.ceil(rawXmax - boxW * 0.25));
  const y0 = Math.max(0, Math.floor(rawYmin + boxH * 0.22));
  const y1 = Math.min(depthHeight - 1, Math.ceil(rawYmax - boxH * 0.22));

  const samples = [];
  const stepX = Math.max(1, Math.floor((x1 - x0 + 1) / 14));
  const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 14));

  for (let y = y0; y <= y1; y += stepY) {
    const rowOffset = y * depthWidth;
    for (let x = x0; x <= x1; x += stepX) {
      const val = depthData[rowOffset + x];
      if (Number.isFinite(val)) {
        samples.push(val);
      }
    }
  }

  if (samples.length < 4) {
    return { valid: false, median: 0, q25: 0, q75: 0, iqr: 0, relSpread: 1 };
  }

  samples.sort((a, b) => a - b);
  const q25 = samples[Math.floor(samples.length * 0.25)];
  const median = samples[Math.floor(samples.length * 0.5)];
  const q75 = samples[Math.floor(samples.length * 0.75)];
  const iqr = Math.max(0, q75 - q25);
  const relSpread = iqr / Math.max(Math.abs(median), 0.1);

  return { valid: true, median, q25, q75, iqr, relSpread };
}

/**
 * Resolves effective internal stride units from preset + custom multiplier.
 */
export function getEffectiveStrideUnits(stridePreset = 'average', customStrideMultiplier = null) {
  const preset = STRIDE_PRESETS[stridePreset] || STRIDE_PRESETS.average;
  if (typeof customStrideMultiplier === 'number' && Number.isFinite(customStrideMultiplier)) {
    const clampedMult = Math.min(1.6, Math.max(0.55, customStrideMultiplier));
    return STRIDE_PRESETS.average._baseStrideUnits * clampedMult;
  }
  return preset._baseStrideUnits;
}

/**
 * Converts a monocular inverse-depth value + bounding box + frame checks
 * into approximate walking steps, or explicitly marks distance as uncertain.
 * Never fabricates exact distances or step counts when unreliable.
 */
export function estimateObjectSteps({
  rawLabel,
  confidence,
  bbox,
  frameWidth,
  frameHeight,
  depthData,
  depthWidth,
  depthHeight,
  frameQuality,
  depthQuality,
  settings,
}) {
  const label = formatFriendlyLabel(rawLabel, settings.groupVehicles);
  const direction = getHorizontalDirection(bbox, frameWidth);
  const [xmin, ymin, xmax, ymax] = bbox;
  const boxW = Math.max(0, xmax - xmin);
  const boxH = Math.max(0, ymax - ymin);
  const areaRatio = frameWidth > 0 && frameHeight > 0 ? (boxW * boxH) / (frameWidth * frameHeight) : 0;

  // Map bbox from frame coords to depth coords if sizes differ
  const sx = frameWidth > 0 ? depthWidth / frameWidth : 1;
  const sy = frameHeight > 0 ? depthHeight / frameHeight : 1;
  const depthBox = [xmin * sx, ymin * sy, xmax * sx, ymax * sy];
  const depthStats = sampleBoxDepthStats(depthData, depthWidth, depthHeight, depthBox);

  // Check all physical & model uncertainty signals
  const uncertaintyReasons = [];
  if (frameQuality && !frameQuality.reliable) {
    uncertaintyReasons.push(frameQuality.reason);
  }
  if (depthQuality && !depthQuality.reliable) {
    uncertaintyReasons.push(depthQuality.reason);
  }
  if (confidence < (settings.reliableConfidenceFloor ?? 0.52)) {
    uncertaintyReasons.push('low detection confidence');
  }
  if (!depthStats.valid) {
    uncertaintyReasons.push('insufficient depth samples');
  } else {
    if (depthStats.median <= 0.25) {
      uncertaintyReasons.push('object too far for reliable monocular depth');
    }
    if (depthStats.relSpread > 0.45) {
      uncertaintyReasons.push('mixed foreground/background depth');
    }
  }
  if (areaRatio < 0.005) {
    uncertaintyReasons.push('object too small in frame');
  }

  // Edge-clipping check: heavily cropped objects close to lens lose monocular cues
  const touchesLeft = xmin <= frameWidth * 0.015;
  const touchesRight = xmax >= frameWidth * 0.985;
  const touchesTop = ymin <= frameHeight * 0.015;
  const touchesBottom = ymax >= frameHeight * 0.985;
  const clippedEdges = [touchesLeft, touchesRight, touchesTop, touchesBottom].filter(Boolean).length;
  if (clippedEdges >= 3 && areaRatio > 0.72) {
    uncertaintyReasons.push('camera lens obstructed or object filling view');
  }

  let approxSteps = null;
  let uncertain = uncertaintyReasons.length > 0;

  if (!uncertain) {
    // Inverse-depth to internal distance scale, then divided by configured stride
    const scaleFactor = Number(settings.depthScaleFactor) || 5.2;
    const internalDistance = scaleFactor / Math.max(depthStats.median + 0.15, 0.25);
    const strideUnits = getEffectiveStrideUnits(
      settings.stridePreset,
      settings.customStrideMultiplier
    );
    const rawSteps = internalDistance / strideUnits;

    if (!Number.isFinite(rawSteps) || rawSteps > 22) {
      uncertain = true;
      uncertaintyReasons.push('beyond reliable walking-step range');
    } else {
      approxSteps = Math.max(1, Math.round(rawSteps));
    }
  }

  const priorityMultiplier = OBSTACLE_PRIORITY[label] || 1.0;
  const centerBonus = direction === 'ahead' ? 1.35 : 1.0;
  const proximityScore = approxSteps !== null ? (25 - approxSteps) : 4;
  const priorityScore = proximityScore * priorityMultiplier * centerBonus * (0.6 + confidence * 0.4);

  return {
    label,
    rawLabel,
    confidence,
    bbox,
    direction,
    steps: approxSteps, // integer >= 1 when reliable, null when uncertain
    uncertain,
    uncertaintyReason: uncertain ? uncertaintyReasons[0] : null,
    depthMedian: depthStats.valid ? depthStats.median : null,
    depthSpread: depthStats.valid ? depthStats.relSpread : null,
    priorityScore,
  };
}

/**
 * Formats a detection into a human-friendly spoken/displayed phrase.
 * Strictly uses approximate walking steps or explicit uncertainty — never feet or metres.
 */
export function formatDetectionPhrase(det) {
  if (det.uncertain || det.steps === null) {
    return `${det.label}: ${det.direction}, distance uncertain.`;
  }
  const unit = det.steps === 1 ? 'step' : 'steps';
  return `${det.label}: approximately ${det.steps} ${unit} ${det.direction}.`;
}
