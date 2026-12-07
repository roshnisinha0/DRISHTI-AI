import { DEFAULT_SETTINGS, STRIDE_PRESETS, SAFETY_DISCLAIMER } from './core/config.js';
import { formatDetectionPhrase } from './core/depthToSteps.js';
import { AnnouncementDeduplicator } from './core/announcerFilter.js';
import { VOICE_INTENTS, VOICE_HELP_SPEECH } from './core/voiceCommands.js';
import { SpeechOutputManager } from './audio/speechOutput.js';
import { VoiceCommandListener } from './audio/voiceListener.js';

const STORAGE_KEY = 'drishti_ai_settings_v1';

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

const settings = loadSettings();
const deduplicator = new AnnouncementDeduplicator({
  cooldownMs: settings.cooldownMs,
  maxPerCycle: settings.maxAnnouncementsPerCycle,
});

// DOM references
const el = {
  pillModel: document.getElementById('pill-model'),
  pillVoice: document.getElementById('pill-voice'),
  btnToggleCamera: document.getElementById('btn-toggle-camera'),
  btnToggleVoice: document.getElementById('btn-toggle-voice'),
  btnScanNow: document.getElementById('btn-scan-now'),
  btnRepeat: document.getElementById('btn-repeat'),
  btnMute: document.getElementById('btn-mute'),
  btnHelp: document.getElementById('btn-help'),
  btnSwitchCamera: document.getElementById('btn-switch-camera'),
  btnTestAudio: document.getElementById('btn-test-audio'),
  btnCalibrate: document.getElementById('btn-calibrate-3steps'),
  chkDepthOverlay: document.getElementById('chk-depth-overlay'),
  chkGroupVehicles: document.getElementById('chk-group-vehicles'),
  chkHaptics: document.getElementById('chk-haptics'),
  video: document.getElementById('camera-video'),
  depthCanvas: document.getElementById('depth-canvas'),
  overlayCanvas: document.getElementById('overlay-canvas'),
  placeholder: document.getElementById('camera-placeholder'),
  uncertaintyBanner: document.getElementById('uncertainty-banner'),
  uncertaintyBannerText: document.getElementById('uncertainty-banner-text'),
  voiceTranscript: document.getElementById('voice-transcript'),
  telBackend: document.getElementById('tel-backend'),
  telYolo: document.getElementById('tel-yolo'),
  telDepth: document.getElementById('tel-depth'),
  telSkipped: document.getElementById('tel-skipped'),
  detectionsList: document.getElementById('detections-list'),
  detectionCountBadge: document.getElementById('detection-count-badge'),
  announcementLog: document.getElementById('announcement-log'),
  ariaUrgentLive: document.getElementById('aria-urgent-live'),
  ariaPoliteLive: document.getElementById('aria-polite-live'),
  presetButtons: Array.from(document.querySelectorAll('.btn-preset')),
  sliderStrideMult: document.getElementById('slider-stride-mult'),
  valStrideMult: document.getElementById('val-stride-mult'),
  calibrationStatus: document.getElementById('calibration-status'),
  selectVoice: document.getElementById('select-voice'),
  sliderSpeechRate: document.getElementById('slider-speech-rate'),
  valSpeechRate: document.getElementById('val-speech-rate'),
  sliderSpeechVolume: document.getElementById('slider-speech-volume'),
  valSpeechVolume: document.getElementById('val-speech-volume'),
  sliderInterval: document.getElementById('slider-interval'),
  valInterval: document.getElementById('val-interval'),
  sliderCooldown: document.getElementById('slider-cooldown'),
  valCooldown: document.getElementById('val-cooldown'),
};

// State
let cameraStream = null;
let isRunning = false;
let analysisTimer = null;
let workerBusy = false;
let pendingForceScan = false;
let pendingCalibrate = false;
let requestSeq = 0;
let skippedDuplicatesCount = 0;
let preferredFacingMode = 'environment';
let spokenSafetyOnStart = false;
let lastDetections = [];

const captureCanvas = document.createElement('canvas');
const captureCtx = captureCanvas.getContext('2d', { willReadFrequently: true });

// Speech synthesis manager
const speech = new SpeechOutputManager({
  onVoicesUpdated: populateVoiceOptions,
});
speech.setRate(settings.speechRate);
speech.setVolume(settings.speechVolume);
speech.setMuted(settings.muted);

// Voice recognition manager
const voiceListener = new VoiceCommandListener({
  shouldIgnoreRecognition: () =>
    speech.isSpeaking || Date.now() - speech.lastSpokenEndedAt < 400,
  onTranscript: (text) => {
    el.voiceTranscript.textContent = `"${text}"`;
  },
  onStateChange: (state, detail) => {
    updateVoiceUI(state, detail);
  },
  onCommand: (cmd) => {
    handleVoiceIntent(cmd.intent);
  },
});

// AI Web Worker
const aiWorker = new Worker('/src/workers/ai-worker.js', { type: 'module' });
aiWorker.addEventListener('message', handleWorkerMessage);
aiWorker.addEventListener('error', (err) => {
  setModelPill('AI Worker Error', 'warn');
  speech.speak('AI worker failed to start.', { priority: 'system', bypassMute: true });
  console.error('AI worker error:', err);
});

function setModelPill(text, tone = 'neutral') {
  el.pillModel.textContent = `AI Models: ${text}`;
  el.pillModel.className = `pill pill-${tone}`;
}

function updateVoiceUI(state, detail = '') {
  const active = state === 'listening';
  el.btnToggleVoice.setAttribute('aria-pressed', String(active));
  el.btnToggleVoice.querySelector('.btn-label').textContent = active
    ? 'Voice Commands Active (Listening)'
    : 'Enable Voice Commands';

  if (state === 'listening') {
    el.pillVoice.textContent = 'Voice Control: Listening';
    el.pillVoice.className = 'pill pill-ready';
  } else if (state === 'unsupported') {
    el.pillVoice.textContent = 'Voice Control: Unsupported (Use Shortcuts)';
    el.pillVoice.className = 'pill pill-warn';
    if (detail) el.voiceTranscript.textContent = detail;
  } else if (state === 'denied') {
    el.pillVoice.textContent = 'Voice Control: Mic Denied';
    el.pillVoice.className = 'pill pill-warn';
    if (detail) el.voiceTranscript.textContent = detail;
  } else {
    el.pillVoice.textContent = 'Voice Control: Off';
    el.pillVoice.className = 'pill pill-neutral';
  }
}

function populateVoiceOptions(voices) {
  const current = el.selectVoice.value;
  el.selectVoice.innerHTML = '<option value="">Default System Voice</option>';
  for (const voice of voices) {
    const opt = document.createElement('option');
    opt.value = voice.voiceURI;
    opt.textContent = `${voice.name} (${voice.lang})`;
    el.selectVoice.appendChild(opt);
  }
  if (current) el.selectVoice.value = current;
}

function appendAnnouncementLog(phrase, urgent = false) {
  const empty = el.announcementLog.querySelector('.empty-state');
  if (empty) empty.remove();

  const li = document.createElement('li');
  li.className = 'log-item';
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const spanText = document.createElement('span');
  spanText.textContent = urgent ? `ALERT: ${phrase}` : phrase;
  const spanTime = document.createElement('span');
  spanTime.className = 'log-time';
  spanTime.textContent = time;

  li.append(spanText, spanTime);
  el.announcementLog.prepend(li);

  while (el.announcementLog.children.length > 15) {
    el.announcementLog.lastElementChild.remove();
  }
}

function renderDetections(detections, frameQuality, depthQuality) {
  lastDetections = detections;
  el.detectionCountBadge.textContent = `${detections.length} detected`;

  // Show uncertainty banner if frame or depth map is globally unreliable
  const globalIssues = [];
  if (frameQuality && !frameQuality.reliable) globalIssues.push(frameQuality.reason);
  if (depthQuality && !depthQuality.reliable) globalIssues.push(depthQuality.reason);

  if (globalIssues.length > 0) {
    el.uncertaintyBanner.classList.remove('hidden');
    el.uncertaintyBannerText.textContent = `${globalIssues.join('; ')}. Step estimates withheld instead of guessing.`;
  } else {
    el.uncertaintyBanner.classList.add('hidden');
  }

  el.detectionsList.innerHTML = '';
  if (detections.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-state';
    li.textContent = isRunning
      ? 'Path appears clear of detected obstacles.'
      : 'No objects detected yet.';
    el.detectionsList.appendChild(li);
    return;
  }

  for (const det of detections) {
    const li = document.createElement('li');
    const isUrgent = !det.uncertain && det.steps !== null && det.steps <= 2 && det.direction === 'ahead';
    li.className = `detection-card${det.uncertain ? ' uncertain' : isUrgent ? ' urgent' : ''}`;

    const left = document.createElement('div');
    const phrase = document.createElement('div');
    phrase.className = 'det-phrase';
    phrase.textContent = formatDetectionPhrase(det);

    const meta = document.createElement('div');
    meta.className = 'det-meta';
    const confPct = Math.round(det.confidence * 100);
    meta.textContent = det.uncertain
      ? `Confidence ${confPct}% • Unreliable depth (${det.uncertaintyReason})`
      : `YOLO confidence ${confPct}% • Direction: ${det.direction}`;
    left.append(phrase, meta);

    const pill = document.createElement('span');
    pill.className = 'det-steps-pill';
    pill.textContent = det.uncertain
      ? 'Uncertain'
      : `~${det.steps} ${det.steps === 1 ? 'step' : 'steps'}`;

    li.append(left, pill);
    el.detectionsList.appendChild(li);
  }
}

function drawBoundingBoxes(detections, frameWidth, frameHeight) {
  const canvas = el.overlayCanvas;
  const rect = el.cameraStage.getBoundingClientRect();
  if (canvas.width !== Math.round(rect.width) || canvas.height !== Math.round(rect.height)) {
    canvas.width = Math.max(1, Math.round(rect.width));
    canvas.height = Math.max(1, Math.round(rect.height));
  }

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!isRunning || !detections.length || !frameWidth || !frameHeight) return;

  // Match object-fit: cover mapping
  const scale = Math.max(canvas.width / frameWidth, canvas.height / frameHeight);
  const offsetX = (canvas.width - frameWidth * scale) * 0.5;
  const offsetY = (canvas.height - frameHeight * scale) * 0.5;

  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.lineWidth = 2.5;

  for (const det of detections) {
    const [xmin, ymin, xmax, ymax] = det.bbox;
    const x = xmin * scale + offsetX;
    const y = ymin * scale + offsetY;
    const w = (xmax - xmin) * scale;
    const h = (ymax - ymin) * scale;

    const isUrgent = !det.uncertain && det.steps !== null && det.steps <= 2 && det.direction === 'ahead';
    const color = det.uncertain ? '#fbbf24' : isUrgent ? '#fb7185' : '#22d3ee';

    ctx.strokeStyle = color;
    ctx.strokeRect(x, y, w, h);

    const tag = det.uncertain
      ? `${det.label} • Uncertain`
      : `${det.label} • ~${det.steps} ${det.steps === 1 ? 'step' : 'steps'} ${det.direction}`;
    const textW = ctx.measureText(tag).width + 12;
    const tagY = Math.max(22, y);

    ctx.fillStyle = 'rgba(7, 11, 20, 0.85)';
    ctx.fillRect(x, tagY - 22, textW, 22);
    ctx.fillStyle = color;
    ctx.fillText(tag, x + 6, tagY - 7);
  }
}

function drawDepthPreview(depthPreview) {
  const canvas = el.depthCanvas;
  const ctx = canvas.getContext('2d');
  if (!settings.showDepthOverlay || !depthPreview) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }

  const { width, height, channels, data } = depthPreview;
  canvas.width = width;
  canvas.height = height;
  const imgData = ctx.createImageData(width, height);
  const out = imgData.data;

  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    const v = channels === 1 ? data[i] : data[i * channels];
    // Warm-cool heatmap: close = bright cyan/orange, far = deep indigo
    out[p] = Math.min(255, v * 1.1);
    out[p + 1] = Math.round(v * 0.65);
    out[p + 2] = Math.max(20, 220 - v * 0.7);
    out[p + 3] = 210;
  }
  ctx.putImageData(imgData, 0, 0);
}

function handleWorkerMessage(event) {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'status') {
    const tone = msg.stage === 'ready' ? 'ready' : 'info';
    setModelPill(msg.message, tone);
    if (msg.stage === 'ready') {
      el.telBackend.textContent = (msg.backend || 'wasm').toUpperCase();
    }
    return;
  }

  if (msg.type === 'skipped') {
    workerBusy = false;
    return;
  }

  if (msg.type === 'error') {
    workerBusy = false;
    setModelPill('Inference Error', 'warn');
    console.error('Worker inference error:', msg.message);
    return;
  }

  if (msg.type === 'result') {
    workerBusy = false;
    el.telBackend.textContent = (msg.backend || 'wasm').toUpperCase();
    el.telYolo.textContent = `${msg.yoloMs} ms`;
    el.telDepth.textContent = `${msg.depthMs} ms`;

    if (typeof msg.calibratedScaleFactor === 'number') {
      settings.depthScaleFactor = msg.calibratedScaleFactor;
      saveSettings(settings);
      const calMsg = 'Calibration updated: object ahead mapped to approximately 3 walking steps.';
      el.calibrationStatus.textContent = calMsg;
      speech.speak(calMsg, { priority: 'system', bypassMute: true });
    }

    renderDetections(msg.detections, msg.frameQuality, msg.depthQuality);
    drawBoundingBoxes(msg.detections, captureCanvas.width, captureCanvas.height);
    drawDepthPreview(msg.depthPreview);

    const force = pendingForceScan;
    pendingForceScan = false;

    const toSpeak = deduplicator.selectToAnnounce(msg.detections, Date.now(), { force });
    const suppressedCount = Math.max(0, msg.detections.length - toSpeak.length);
    if (!force && suppressedCount > 0) {
      skippedDuplicatesCount += suppressedCount;
      el.telSkipped.textContent = String(skippedDuplicatesCount);
    }

    if (toSpeak.length > 0) {
      const combined = toSpeak.map((item) => item.phrase).join(' ');
      const hasUrgent = toSpeak.some((item) => item.isUrgent);

      if (hasUrgent) {
        el.ariaUrgentLive.textContent = combined;
        if (settings.hapticsEnabled && typeof navigator.vibrate === 'function') {
          navigator.vibrate([120, 60, 120]);
        }
      } else {
        el.ariaPoliteLive.textContent = combined;
      }

      speech.speak(combined, {
        priority: hasUrgent ? 'urgent' : force ? 'system' : 'normal',
        isObstacle: true,
      });
      appendAnnouncementLog(combined, hasUrgent);
    } else if (force) {
      const clearMsg = msg.detections.length === 0
        ? 'No obstacles detected ahead.'
        : msg.detections.slice(0, 2).map(formatDetectionPhrase).join(' ');
      speech.speak(clearMsg, { priority: 'system', bypassMute: true });
      appendAnnouncementLog(clearMsg, false);
    }
  }
}

async function startCamera() {
  if (isRunning) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    const msg = 'Browser camera API is unavailable in this context.';
    el.placeholder.querySelector('.placeholder-desc').textContent = msg;
    speech.speak(msg, { priority: 'system', bypassMute: true });
    return;
  }

  try {
    setModelPill('Starting camera & loading AI...', 'info');
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: preferredFacingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });

    el.video.srcObject = cameraStream;
    await el.video.play();
    el.placeholder.classList.add('hidden');

    isRunning = true;
    el.btnToggleCamera.setAttribute('aria-pressed', 'true');
    el.btnToggleCamera.querySelector('.btn-label').textContent = 'Stop Camera & AI Analysis';

    aiWorker.postMessage({ type: 'init' });

    if (!spokenSafetyOnStart) {
      spokenSafetyOnStart = true;
      speech.speak(
        'Camera active. Drishti AI is an assistive tool only, not a replacement for a white cane or guide dog.',
        { priority: 'system' }
      );
    } else {
      speech.speak('Camera analysis started.', { priority: 'system' });
    }

    scheduleNextCapture(250);
  } catch (err) {
    const msg =
      err?.name === 'NotAllowedError'
        ? 'Camera permission was denied. Please allow camera access in your browser settings.'
        : `Unable to access built-in camera: ${err?.message || 'unknown error'}`;
    el.placeholder.querySelector('.placeholder-desc').textContent = msg;
    setModelPill('Camera Blocked', 'warn');
    speech.speak(msg, { priority: 'system', bypassMute: true });
  }
}

function stopCamera() {
  isRunning = false;
  if (analysisTimer) {
    clearTimeout(analysisTimer);
    analysisTimer = null;
  }
  if (cameraStream) {
    for (const track of cameraStream.getTracks()) {
      track.stop();
    }
    cameraStream = null;
  }
  el.video.srcObject = null;
  el.placeholder.classList.remove('hidden');
  el.overlayCanvas.getContext('2d').clearRect(0, 0, el.overlayCanvas.width, el.overlayCanvas.height);
  el.depthCanvas.getContext('2d').clearRect(0, 0, el.depthCanvas.width, el.depthCanvas.height);

  el.btnToggleCamera.setAttribute('aria-pressed', 'false');
  el.btnToggleCamera.querySelector('.btn-label').textContent = 'Start Camera & AI Analysis';
  speech.speak('Camera analysis paused.', { priority: 'system', bypassMute: true });
}

function scheduleNextCapture(delayMs = settings.analysisIntervalMs) {
  if (!isRunning) return;
  if (analysisTimer) clearTimeout(analysisTimer);
  analysisTimer = setTimeout(() => {
    captureAndAnalyze();
    scheduleNextCapture(settings.analysisIntervalMs);
  }, delayMs);
}

function captureAndAnalyze({ force = false, calibrate = false } = {}) {
  if (!isRunning || !el.video.videoWidth || !el.video.videoHeight) return;
  if (force) pendingForceScan = true;
  if (calibrate) pendingCalibrate = true;
  if (workerBusy) return;

  // Scale down to max 640px wide for smooth real-time YOLO + Depth inference
  const targetWidth = Math.min(640, el.video.videoWidth);
  const targetHeight = Math.round((el.video.videoHeight / el.video.videoWidth) * targetWidth);

  if (captureCanvas.width !== targetWidth || captureCanvas.height !== targetHeight) {
    captureCanvas.width = targetWidth;
    captureCanvas.height = targetHeight;
  }

  captureCtx.drawImage(el.video, 0, 0, targetWidth, targetHeight);
  const imageData = captureCtx.getImageData(0, 0, targetWidth, targetHeight);
  const buffer = imageData.data.buffer;

  workerBusy = true;
  const doCalibrate = pendingCalibrate;
  pendingCalibrate = false;

  aiWorker.postMessage(
    {
      type: 'analyze',
      requestId: ++requestSeq,
      frameBuffer: buffer,
      width: targetWidth,
      height: targetHeight,
      calibrate: doCalibrate,
      settings: { ...settings },
    },
    [buffer]
  );
}

async function switchCamera() {
  preferredFacingMode = preferredFacingMode === 'environment' ? 'user' : 'environment';
  const label = preferredFacingMode === 'environment' ? 'rear camera' : 'front camera';
  if (isRunning) {
    stopCamera();
    await startCamera();
  }
  speech.speak(`Switched preference to ${label}.`, { priority: 'system', bypassMute: true });
}

function applyStridePreset(presetId, announce = false, syncSlider = true) {
  const preset = STRIDE_PRESETS[presetId] || STRIDE_PRESETS.average;
  settings.stridePreset = preset.id;
  if (syncSlider) {
    settings.customStrideMultiplier = preset.multiplier;
    el.sliderStrideMult.value = String(preset.multiplier);
    el.valStrideMult.textContent = `${preset.multiplier.toFixed(2)}×`;
  }
  saveSettings(settings);

  for (const btn of el.presetButtons) {
    const active = btn.dataset.stride === preset.id;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }

  if (announce) {
    speech.speak(`Stride set to ${preset.label}.`, { priority: 'system', bypassMute: true });
  }
}

function setMute(muted, announce = true) {
  settings.muted = muted;
  saveSettings(settings);
  speech.setMuted(muted);
  el.btnMute.setAttribute('aria-pressed', String(muted));
  el.btnMute.querySelector('.btn-label').textContent = muted ? 'Unmute Speech' : 'Mute Speech';
  if (announce && !muted) {
    speech.speak('Speech output unmuted.', { priority: 'system', bypassMute: true });
  }
}

function handleVoiceIntent(intent) {
  switch (intent) {
    case VOICE_INTENTS.START_CAMERA:
      startCamera();
      break;
    case VOICE_INTENTS.STOP_CAMERA:
      stopCamera();
      break;
    case VOICE_INTENTS.SCAN_NOW:
      if (!isRunning) {
        speech.speak('Camera is paused. Say start to begin analysis.', { priority: 'system', bypassMute: true });
      } else {
        captureAndAnalyze({ force: true });
      }
      break;
    case VOICE_INTENTS.REPEAT:
      speech.repeatLast();
      break;
    case VOICE_INTENTS.MUTE:
      setMute(true, false);
      break;
    case VOICE_INTENTS.UNMUTE:
      setMute(false, true);
      break;
    case VOICE_INTENTS.SPEECH_FASTER:
      settings.speechRate = Math.min(1.6, Number((settings.speechRate + 0.15).toFixed(2)));
      el.sliderSpeechRate.value = String(settings.speechRate);
      el.valSpeechRate.textContent = `${settings.speechRate.toFixed(2)}×`;
      speech.setRate(settings.speechRate);
      saveSettings(settings);
      speech.speak('Speech speed increased.', { priority: 'system', bypassMute: true });
      break;
    case VOICE_INTENTS.SPEECH_SLOWER:
      settings.speechRate = Math.max(0.7, Number((settings.speechRate - 0.15).toFixed(2)));
      el.sliderSpeechRate.value = String(settings.speechRate);
      el.valSpeechRate.textContent = `${settings.speechRate.toFixed(2)}×`;
      speech.setRate(settings.speechRate);
      saveSettings(settings);
      speech.speak('Speech speed decreased.', { priority: 'system', bypassMute: true });
      break;
    case VOICE_INTENTS.STRIDE_SHORT:
      applyStridePreset('short', true);
      break;
    case VOICE_INTENTS.STRIDE_AVERAGE:
      applyStridePreset('average', true);
      break;
    case VOICE_INTENTS.STRIDE_LONG:
      applyStridePreset('long', true);
      break;
    case VOICE_INTENTS.SWITCH_CAMERA:
      switchCamera();
      break;
    case VOICE_INTENTS.TEST_AUDIO:
      speech.testAudioRouting();
      break;
    case VOICE_INTENTS.CALIBRATE_THREE_STEPS:
      if (!isRunning) {
        speech.speak('Start the camera first, then calibrate on an object 3 steps ahead.', {
          priority: 'system',
          bypassMute: true,
        });
      } else {
        captureAndAnalyze({ calibrate: true });
      }
      break;
    case VOICE_INTENTS.HELP:
      speech.speak(VOICE_HELP_SPEECH, { priority: 'system', bypassMute: true });
      break;
  }
}

// Wire UI events & initialize controls from persisted settings
function initControls() {
  applyStridePreset(settings.stridePreset, false, false);
  el.sliderStrideMult.value = String(settings.customStrideMultiplier);
  el.valStrideMult.textContent = `${Number(settings.customStrideMultiplier).toFixed(2)}×`;

  el.sliderSpeechRate.value = String(settings.speechRate);
  el.valSpeechRate.textContent = `${Number(settings.speechRate).toFixed(2)}×`;

  el.sliderSpeechVolume.value = String(settings.speechVolume);
  el.valSpeechVolume.textContent = `${Math.round(settings.speechVolume * 100)}%`;

  el.sliderInterval.value = String(settings.analysisIntervalMs);
  el.valInterval.textContent = `${settings.analysisIntervalMs} ms`;

  el.sliderCooldown.value = String(Math.round(settings.cooldownMs / 1000));
  el.valCooldown.textContent = `${Math.round(settings.cooldownMs / 1000)} s`;

  el.chkDepthOverlay.checked = settings.showDepthOverlay;
  el.chkGroupVehicles.checked = settings.groupVehicles;
  el.chkHaptics.checked = settings.hapticsEnabled;
  setMute(settings.muted, false);

  el.btnToggleCamera.addEventListener('click', () => (isRunning ? stopCamera() : startCamera()));
  el.btnToggleVoice.addEventListener('click', () => {
    if (voiceListener.enabled) {
      voiceListener.stop();
      speech.speak('Voice commands off.', { priority: 'system', bypassMute: true });
    } else {
      const started = voiceListener.start();
      if (started) {
        speech.speak('Voice commands active. Listening.', { priority: 'system', bypassMute: true });
      } else {
        speech.speak('Voice recognition is unavailable in this browser. Use keyboard shortcuts.', {
          priority: 'system',
          bypassMute: true,
        });
      }
    }
  });

  el.btnScanNow.addEventListener('click', () => handleVoiceIntent(VOICE_INTENTS.SCAN_NOW));
  el.btnRepeat.addEventListener('click', () => speech.repeatLast());
  el.btnMute.addEventListener('click', () => setMute(!settings.muted, true));
  el.btnHelp.addEventListener('click', () => handleVoiceIntent(VOICE_INTENTS.HELP));
  el.btnSwitchCamera.addEventListener('click', () => switchCamera());
  el.btnTestAudio.addEventListener('click', () => speech.testAudioRouting());
  el.btnCalibrate.addEventListener('click', () => handleVoiceIntent(VOICE_INTENTS.CALIBRATE_THREE_STEPS));

  for (const btn of el.presetButtons) {
    btn.addEventListener('click', () => applyStridePreset(btn.dataset.stride, true));
  }

  el.sliderStrideMult.addEventListener('input', (e) => {
    settings.customStrideMultiplier = Number(e.target.value);
    el.valStrideMult.textContent = `${settings.customStrideMultiplier.toFixed(2)}×`;
    saveSettings(settings);
  });

  el.selectVoice.addEventListener('change', (e) => {
    speech.setVoiceURI(e.target.value);
  });

  el.sliderSpeechRate.addEventListener('input', (e) => {
    settings.speechRate = Number(e.target.value);
    el.valSpeechRate.textContent = `${settings.speechRate.toFixed(2)}×`;
    speech.setRate(settings.speechRate);
    saveSettings(settings);
  });

  el.sliderSpeechVolume.addEventListener('input', (e) => {
    settings.speechVolume = Number(e.target.value);
    el.valSpeechVolume.textContent = `${Math.round(settings.speechVolume * 100)}%`;
    speech.setVolume(settings.speechVolume);
    saveSettings(settings);
  });

  el.sliderInterval.addEventListener('input', (e) => {
    settings.analysisIntervalMs = Number(e.target.value);
    el.valInterval.textContent = `${settings.analysisIntervalMs} ms`;
    saveSettings(settings);
  });

  el.sliderCooldown.addEventListener('input', (e) => {
    settings.cooldownMs = Number(e.target.value) * 1000;
    el.valCooldown.textContent = `${e.target.value} s`;
    deduplicator.updateOptions({ cooldownMs: settings.cooldownMs });
    saveSettings(settings);
  });

  el.chkDepthOverlay.addEventListener('change', (e) => {
    settings.showDepthOverlay = e.target.checked;
    saveSettings(settings);
    if (!settings.showDepthOverlay) {
      el.depthCanvas.getContext('2d').clearRect(0, 0, el.depthCanvas.width, el.depthCanvas.height);
    }
  });

  el.chkGroupVehicles.addEventListener('change', (e) => {
    settings.groupVehicles = e.target.checked;
    saveSettings(settings);
  });

  el.chkHaptics.addEventListener('change', (e) => {
    settings.hapticsEnabled = e.target.checked;
    saveSettings(settings);
  });

  // Accessible keyboard shortcuts for screen-free control
  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space') {
      e.preventDefault();
      isRunning ? stopCamera() : startCamera();
    } else if (e.key.toLowerCase() === 'v') {
      el.btnToggleVoice.click();
    } else if (e.key.toLowerCase() === 's') {
      handleVoiceIntent(VOICE_INTENTS.SCAN_NOW);
    } else if (e.key.toLowerCase() === 'r') {
      speech.repeatLast();
    } else if (e.key.toLowerCase() === 'm') {
      setMute(!settings.muted, true);
    } else if (e.key.toLowerCase() === 'h') {
      handleVoiceIntent(VOICE_INTENTS.HELP);
    }
  });
}

initControls();
