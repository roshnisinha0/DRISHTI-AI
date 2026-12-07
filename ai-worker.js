import {
  AutoModel,
  AutoProcessor,
  RawImage,
  pipeline,
  env,
} from '/vendor/transformers/transformers.min.js';

import {
  assessFrameQuality,
  assessDepthMapQuality,
  estimateObjectSteps,
  getEffectiveStrideUnits,
} from '../core/depthToSteps.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = '/vendor/transformers/';
if (!self.crossOriginIsolated) {
  env.backends.onnx.wasm.numThreads = 1;
}

const YOLO_MODEL_ID = 'onnx-community/yolov10n';
const DEPTH_MODEL_ID = 'onnx-community/depth-anything-v2-small';

let yoloModel = null;
let yoloProcessor = null;
let depthPipeline = null;
let activeBackend = 'wasm';
let initPromise = null;
let isProcessing = false;

async function detectPreferredBackend() {
  try {
    if (typeof navigator !== 'undefined' && navigator.gpu) {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) return 'webgpu';
    }
  } catch {
    // WebGPU unavailable; fall back to WASM
  }
  return 'wasm';
}

function postProgress(stage, message, progress = null) {
  self.postMessage({
    type: 'status',
    stage,
    message,
    progress,
    backend: activeBackend,
  });
}

async function loadModelsWithBackend(device) {
  const dtype = device === 'webgpu' ? 'fp16' : 'q8';
  activeBackend = device;

  const fileProgress = new Map();
  const handleProgress = (stage) => (info) => {
    if (info?.status === 'progress' && info.file && typeof info.progress === 'number') {
      fileProgress.set(info.file, info.progress);
      const vals = Array.from(fileProgress.values());
      const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
      postProgress(stage, `Downloading ${stage} weights (${Math.round(avg)}%)`, Math.round(avg));
    }
  };

  postProgress('loading-yolo', `Loading YOLO object detector (${device.toUpperCase()})...`, 5);
  const [loadedYolo, loadedProc] = await Promise.all([
    AutoModel.from_pretrained(YOLO_MODEL_ID, {
      device,
      dtype,
      progress_callback: handleProgress('YOLO'),
    }),
    AutoProcessor.from_pretrained(YOLO_MODEL_ID),
  ]);

  fileProgress.clear();
  postProgress('loading-depth', `Loading monocular depth model (${device.toUpperCase()})...`, 55);
  const loadedDepth = await pipeline('depth-estimation', DEPTH_MODEL_ID, {
    device,
    dtype,
    progress_callback: handleProgress('Monocular Depth'),
  });

  return { loadedYolo, loadedProc, loadedDepth };
}

async function ensureModelsLoaded() {
  if (yoloModel && yoloProcessor && depthPipeline) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const preferred = await detectPreferredBackend();
    try {
      const { loadedYolo, loadedProc, loadedDepth } = await loadModelsWithBackend(preferred);
      yoloModel = loadedYolo;
      yoloProcessor = loadedProc;
      depthPipeline = loadedDepth;
    } catch (err) {
      if (preferred === 'webgpu') {
        postProgress('fallback', 'WebGPU initialization failed, switching to WASM software backend...', 15);
        const { loadedYolo, loadedProc, loadedDepth } = await loadModelsWithBackend('wasm');
        yoloModel = loadedYolo;
        yoloProcessor = loadedProc;
        depthPipeline = loadedDepth;
      } else {
        throw err;
      }
    }
    postProgress('ready', `AI models ready (${activeBackend.toUpperCase()}).`, 100);
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
}

async function analyzeFrame({ frameBuffer, width, height, settings, requestId, calibrate = false }) {
  if (isProcessing) {
    self.postMessage({ type: 'skipped', requestId });
    return;
  }
  isProcessing = true;

  try {
    await ensureModelsLoaded();

    const t0 = performance.now();
    const rgba = new Uint8ClampedArray(frameBuffer);
    const frameQuality = assessFrameQuality(rgba);
    const image = new RawImage(rgba, width, height, 4);

    // 1. Run YOLO real-time object detection
    const tYolo0 = performance.now();
    const { pixel_values, reshaped_input_sizes } = await yoloProcessor(image);
    const { output0 } = await yoloModel({ images: pixel_values });
    const predictions = output0.tolist()[0] || [];
    const [newHeight, newWidth] = reshaped_input_sizes[0];
    const scaleX = width / newWidth;
    const scaleY = height / newHeight;
    const id2label = yoloModel.config?.id2label || {};
    pixel_values?.dispose?.();
    output0?.dispose?.();
    const yoloMs = Math.round(performance.now() - tYolo0);

    const confThreshold = Number(settings?.confidenceThreshold ?? 0.42);
    const rawDetections = [];
    for (const pred of predictions) {
      const [xmin, ymin, xmax, ymax, score, classId] = pred;
      if (score < confThreshold) continue;
      rawDetections.push({
        rawLabel: id2label[String(classId)] || id2label[classId] || 'object',
        confidence: score,
        bbox: [
          Math.max(0, xmin * scaleX),
          Math.max(0, ymin * scaleY),
          Math.min(width, xmax * scaleX),
          Math.min(height, ymax * scaleY),
        ],
      });
    }

    // 2. Run Monocular Depth Estimation (Depth Anything V2 Small)
    const tDepth0 = performance.now();
    const depthResult = await depthPipeline(image);
    const predTensor = depthResult.predicted_depth;
    const dims = predTensor.dims;
    const depthH = dims[dims.length - 2];
    const depthW = dims[dims.length - 1];
    const depthData = new Float32Array(predTensor.data);
    predTensor?.dispose?.();

    let depthPreview = null;
    if (settings?.showDepthOverlay && depthResult.depth?.data) {
      depthPreview = {
        width: depthResult.depth.width,
        height: depthResult.depth.height,
        channels: depthResult.depth.channels,
        data: depthResult.depth.data,
      };
    }
    const depthMs = Math.round(performance.now() - tDepth0);

    const depthQuality = assessDepthMapQuality(depthData, depthW, depthH);

    // 3. Map YOLO boxes + Monocular Depth -> approximate walking steps (or uncertainty)
    const detections = rawDetections.map((det) =>
      estimateObjectSteps({
        ...det,
        frameWidth: width,
        frameHeight: height,
        depthData,
        depthWidth: depthW,
        depthHeight: depthH,
        frameQuality,
        depthQuality,
        settings,
      })
    );

    detections.sort((a, b) => b.priorityScore - a.priorityScore);

    // Optional 3-step reference calibration using the highest-priority central object
    let calibratedScaleFactor = null;
    if (calibrate && detections.length > 0) {
      const target =
        detections.find((d) => d.direction === 'ahead' && d.depthMedian && d.depthMedian > 0.25) ||
        detections.find((d) => d.depthMedian && d.depthMedian > 0.25);
      if (target) {
        const strideUnits = getEffectiveStrideUnits(
          settings.stridePreset,
          settings.customStrideMultiplier
        );
        const targetInternalDist = 3 * strideUnits;
        calibratedScaleFactor = Number((targetInternalDist * (target.depthMedian + 0.15)).toFixed(2));
      }
    }

    const totalMs = Math.round(performance.now() - t0);
    self.postMessage({
      type: 'result',
      requestId,
      detections,
      frameQuality,
      depthQuality,
      yoloMs,
      depthMs,
      totalMs,
      backend: activeBackend,
      depthPreview,
      calibratedScaleFactor,
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId,
      message: err?.message || 'AI inference error',
    });
  } finally {
    isProcessing = false;
  }
}

self.addEventListener('message', async (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'init') {
    try {
      await ensureModelsLoaded();
    } catch (err) {
      self.postMessage({
        type: 'error',
        message: err?.message || 'Failed to load YOLO or depth models.',
      });
    }
    return;
  }

  if (msg.type === 'analyze') {
    await analyzeFrame(msg);
  }
});
