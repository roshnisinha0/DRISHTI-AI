import assert from 'node:assert/strict';
import http from 'node:http';
import {
  getHorizontalDirection,
  assessFrameQuality,
  assessDepthMapQuality,
  estimateObjectSteps,
  formatDetectionPhrase,
} from '../public/src/core/depthToSteps.js';
import { AnnouncementDeduplicator } from '../public/src/core/announcerFilter.js';
import { parseVoiceCommand, VOICE_INTENTS } from '../public/src/core/voiceCommands.js';
import { DEFAULT_SETTINGS } from '../public/src/core/config.js';
import { createServer } from '../server.mjs';

let passed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function makeDepthMap(width, height, fillValue) {
  const arr = new Float32Array(width * height);
  arr.fill(fillValue);
  // Ensure realistic global scene dynamic range unless overridden
  arr[0] = 0.2;
  arr[arr.length - 1] = 10.0;
  return arr;
}

function makeGoodFrame(width = 64, height = 48) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const val = 40 + ((i * 37) % 180);
    rgba[i * 4] = val;
    rgba[i * 4 + 1] = val;
    rgba[i * 4 + 2] = val;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

test('getHorizontalDirection classifies left, ahead, and right zones', () => {
  assert.equal(getHorizontalDirection([20, 50, 120, 300], 640), 'to the left');
  assert.equal(getHorizontalDirection([250, 50, 390, 300], 640), 'ahead');
  assert.equal(getHorizontalDirection([470, 50, 600, 300], 640), 'to the right');
});

test('estimateObjectSteps converts monocular depth to approximate steps and formats Person/Chair/Vehicle', () => {
  const depthWidth = 160;
  const depthHeight = 120;
  const depthData = makeDepthMap(depthWidth, depthHeight, 1.3);
  const frameQuality = assessFrameQuality(makeGoodFrame());
  const depthQuality = assessDepthMapQuality(depthData, depthWidth, depthHeight);

  const person = estimateObjectSteps({
    rawLabel: 'person',
    confidence: 0.88,
    bbox: [240, 60, 400, 420],
    frameWidth: 640,
    frameHeight: 480,
    depthData,
    depthWidth,
    depthHeight,
    frameQuality,
    depthQuality,
    settings: DEFAULT_SETTINGS,
  });

  assert.equal(person.uncertain, false);
  assert.equal(person.steps, 5);
  assert.equal(formatDetectionPhrase(person), 'Person: approximately 5 steps ahead.');

  // Chair to the left at closer depth (~2 steps)
  const chairDepth = makeDepthMap(depthWidth, depthHeight, 3.45);
  const chair = estimateObjectSteps({
    rawLabel: 'chair',
    confidence: 0.82,
    bbox: [40, 200, 180, 420],
    frameWidth: 640,
    frameHeight: 480,
    depthData: chairDepth,
    depthWidth,
    depthHeight,
    frameQuality,
    depthQuality: assessDepthMapQuality(chairDepth, depthWidth, depthHeight),
    settings: DEFAULT_SETTINGS,
  });

  assert.equal(chair.uncertain, false);
  assert.equal(chair.steps, 2);
  assert.equal(formatDetectionPhrase(chair), 'Chair: approximately 2 steps to the left.');

  // Car grouped as Vehicle to the right (~7 steps)
  const carDepth = makeDepthMap(depthWidth, depthHeight, 0.88);
  const vehicle = estimateObjectSteps({
    rawLabel: 'car',
    confidence: 0.91,
    bbox: [440, 140, 610, 360],
    frameWidth: 640,
    frameHeight: 480,
    depthData: carDepth,
    depthWidth,
    depthHeight,
    frameQuality,
    depthQuality: assessDepthMapQuality(carDepth, depthWidth, depthHeight),
    settings: DEFAULT_SETTINGS,
  });

  assert.equal(vehicle.uncertain, false);
  assert.equal(vehicle.steps, 7);
  assert.equal(formatDetectionPhrase(vehicle), 'Vehicle: approximately 7 steps to the right.');
});

test('configurable stride length changes walking-step output monotonically without feet or metres', () => {
  const depthWidth = 160;
  const depthHeight = 120;
  const depthData = makeDepthMap(depthWidth, depthHeight, 1.3);
  const frameQuality = assessFrameQuality(makeGoodFrame());
  const depthQuality = assessDepthMapQuality(depthData, depthWidth, depthHeight);

  const shortStride = estimateObjectSteps({
    rawLabel: 'person',
    confidence: 0.9,
    bbox: [240, 60, 400, 420],
    frameWidth: 640,
    frameHeight: 480,
    depthData,
    depthWidth,
    depthHeight,
    frameQuality,
    depthQuality,
    settings: { ...DEFAULT_SETTINGS, stridePreset: 'short', customStrideMultiplier: 0.78 },
  });

  const longStride = estimateObjectSteps({
    rawLabel: 'person',
    confidence: 0.9,
    bbox: [240, 60, 400, 420],
    frameWidth: 640,
    frameHeight: 480,
    depthData,
    depthWidth,
    depthHeight,
    frameQuality,
    depthQuality,
    settings: { ...DEFAULT_SETTINGS, stridePreset: 'long', customStrideMultiplier: 1.24 },
  });

  assert.ok(shortStride.steps > longStride.steps);
  const phrase = formatDetectionPhrase(shortStride);
  assert.equal(/\b(feet|foot|ft|metre|metres|meter|meters|cm)\b/i.test(phrase), false);
});

test('uncertainty is displayed and step counts are never fabricated when depth or lighting is unreliable', () => {
  const depthWidth = 160;
  const depthHeight = 120;

  // 1. Pitch dark frame
  const darkRgba = new Uint8ClampedArray(64 * 48 * 4);
  darkRgba.fill(5);
  const darkQuality = assessFrameQuality(darkRgba);
  assert.equal(darkQuality.reliable, false);

  const depthData = makeDepthMap(depthWidth, depthHeight, 1.5);
  const darkDet = estimateObjectSteps({
    rawLabel: 'person',
    confidence: 0.85,
    bbox: [240, 60, 400, 420],
    frameWidth: 640,
    frameHeight: 480,
    depthData,
    depthWidth,
    depthHeight,
    frameQuality: darkQuality,
    depthQuality: assessDepthMapQuality(depthData, depthWidth, depthHeight),
    settings: DEFAULT_SETTINGS,
  });
  assert.equal(darkDet.uncertain, true);
  assert.equal(darkDet.steps, null);
  assert.equal(formatDetectionPhrase(darkDet), 'Person: ahead, distance uncertain.');

  // 2. High mixed foreground/background depth spread inside box
  const noisyDepth = makeDepthMap(depthWidth, depthHeight, 1.0);
  for (let i = 0; i < noisyDepth.length; i++) {
    if (i % 2 === 0) noisyDepth[i] = 6.5;
  }
  const noisyDet = estimateObjectSteps({
    rawLabel: 'chair',
    confidence: 0.85,
    bbox: [40, 200, 180, 420],
    frameWidth: 640,
    frameHeight: 480,
    depthData: noisyDepth,
    depthWidth,
    depthHeight,
    frameQuality: assessFrameQuality(makeGoodFrame()),
    depthQuality: assessDepthMapQuality(noisyDepth, depthWidth, depthHeight),
    settings: DEFAULT_SETTINGS,
  });
  assert.equal(noisyDet.uncertain, true);
  assert.equal(noisyDet.steps, null);

  // 3. Low YOLO confidence
  const lowConf = estimateObjectSteps({
    rawLabel: 'person',
    confidence: 0.44,
    bbox: [240, 60, 400, 420],
    frameWidth: 640,
    frameHeight: 480,
    depthData,
    depthWidth,
    depthHeight,
    frameQuality: assessFrameQuality(makeGoodFrame()),
    depthQuality: assessDepthMapQuality(depthData, depthWidth, depthHeight),
    settings: DEFAULT_SETTINGS,
  });
  assert.equal(lowConf.uncertain, true);
  assert.equal(lowConf.steps, null);
});

test('AnnouncementDeduplicator suppresses identical repeats within cooldown but allows urgent/changed updates', () => {
  const dedup = new AnnouncementDeduplicator({ cooldownMs: 7000, stepDeltaThreshold: 2, urgentStepThreshold: 2 });
  const det5 = [{ label: 'Person', direction: 'ahead', steps: 5, uncertain: false, priorityScore: 30 }];

  const first = dedup.selectToAnnounce(det5, 1000);
  assert.equal(first.length, 1);

  // Repeat at +2s should be suppressed
  const second = dedup.selectToAnnounce(det5, 3000);
  assert.equal(second.length, 0);

  // Moving into urgent <= 2 steps zone at +4s should announce immediately
  const det2 = [{ label: 'Person', direction: 'ahead', steps: 2, uncertain: false, priorityScore: 45 }];
  const urgent = dedup.selectToAnnounce(det2, 5000);
  assert.equal(urgent.length, 1);
  assert.equal(urgent[0].isUrgent, true);

  // Force scan always returns detection
  const forced = dedup.selectToAnnounce(det2, 5200, { force: true });
  assert.equal(forced.length, 1);
});

test('parseVoiceCommand recognizes hands-free voice control intents', () => {
  assert.equal(parseVoiceCommand('Start camera')?.intent, VOICE_INTENTS.START_CAMERA);
  assert.equal(parseVoiceCommand('Please stop')?.intent, VOICE_INTENTS.STOP_CAMERA);
  assert.equal(parseVoiceCommand("What's ahead")?.intent, VOICE_INTENTS.SCAN_NOW);
  assert.equal(parseVoiceCommand('Repeat')?.intent, VOICE_INTENTS.REPEAT);
  assert.equal(parseVoiceCommand('Mute speech')?.intent, VOICE_INTENTS.MUTE);
  assert.equal(parseVoiceCommand('Unmute')?.intent, VOICE_INTENTS.UNMUTE);
  assert.equal(parseVoiceCommand('Speak faster')?.intent, VOICE_INTENTS.SPEECH_FASTER);
  assert.equal(parseVoiceCommand('Slow down')?.intent, VOICE_INTENTS.SPEECH_SLOWER);
  assert.equal(parseVoiceCommand('Short stride')?.intent, VOICE_INTENTS.STRIDE_SHORT);
  assert.equal(parseVoiceCommand('Average stride')?.intent, VOICE_INTENTS.STRIDE_AVERAGE);
  assert.equal(parseVoiceCommand('Long stride')?.intent, VOICE_INTENTS.STRIDE_LONG);
  assert.equal(parseVoiceCommand('Switch camera')?.intent, VOICE_INTENTS.SWITCH_CAMERA);
  assert.equal(parseVoiceCommand('Test audio')?.intent, VOICE_INTENTS.TEST_AUDIO);
  assert.equal(parseVoiceCommand('Calibrate')?.intent, VOICE_INTENTS.CALIBRATE_THREE_STEPS);
  assert.equal(parseVoiceCommand('Help')?.intent, VOICE_INTENTS.HELP);
});

await testAsync('HTTP server serves HTML, worker, Transformers.js bundle, and WASM without feet/metres units', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const fetchText = (p) =>
    new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}${p}`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });

  try {
    const html = await fetchText('/');
    assert.equal(html.status, 200);
    const htmlStr = html.body.toString('utf8');
    assert.ok(htmlStr.includes('Drishti AI'));
    assert.ok(htmlStr.includes('NOT a replacement for a white cane, guide dog'));
    assert.equal(/\b(feet|foot|ft|metre|metres|meter|meters|cm)\b/i.test(htmlStr), false);

    const worker = await fetchText('/src/workers/ai-worker.js');
    assert.equal(worker.status, 200);

    const tfjs = await fetchText('/vendor/transformers/transformers.min.js');
    assert.equal(tfjs.status, 200);
    assert.ok(tfjs.body.length > 100000);

    const ortBundle = await fetchText('/vendor/transformers/ort.bundle.min.mjs');
    assert.equal(ortBundle.status, 200);

    const wasm = await fetchText('/vendor/transformers/ort-wasm-simd-threaded.jsep.wasm');
    assert.equal(wasm.status, 200);
    assert.ok(wasm.headers['content-type'].includes('application/wasm'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

console.log(`\nTotal passed: ${passed}`);
