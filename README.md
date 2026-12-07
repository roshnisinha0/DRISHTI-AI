# Drishti AI

**Drishti AI** is a 100% software-based assistive web application built for blind and low-vision spatial awareness using only a smartphone or laptop's built-in camera, browser AI models, and the Web Speech API.

> **Important Safety Notice:** Drishti AI is an assistive software aid only. AI object detection and monocular depth step estimates can be inaccurate or unavailable in poor lighting, glare, occlusion, or fast movement. **It is NOT a replacement for a white cane, guide dog, or established mobility assistance.**

## Key Capabilities

- **Software-Only Architecture:** Requires zero external hardware, ultrasonic sensors, depth cameras, Raspberry Pi, Arduino, or wearable devices.
- **Built-in Camera Input:** Uses standard browser camera permissions (`getUserMedia`) with front/rear camera switching.
- **Real-Time YOLO Object Detection:** Runs `onnx-community/yolov10n` locally in a Web Worker via `@huggingface/transformers` (WebGPU with automatic WASM fallback).
- **Monocular AI Depth Estimation:** Runs `onnx-community/depth-anything-v2-small` to estimate relative proximity for each detected object.
- **Walking-Step Conversion (No Feet or Metres):** Converts approximate monocular proximity into approximate walking steps (`Person: approximately 5 steps ahead.`, `Chair: approximately 2 steps to the left.`, `Vehicle: approximately 7 steps to the right.`) using configurable stride presets (`Short / Cautious`, `Average Stride`, `Long / Brisk`), a fine-tune multiplier, or 3-step live calibration.
- **Honest Uncertainty Reporting:** Evaluates lighting/contrast, depth map dynamic range, intra-box depth variance, object size/clipping, and detection confidence; withholds step counts and reports uncertainty whenever depth estimation is unreliable.
- **Continuous Analysis & Deduplication:** Runs at a configurable processing interval and suppresses identical repeat announcements within a cooldown window unless proximity or direction changes significantly.
- **Voice-First Control & Web Speech Output:** Uses `speechSynthesis` (routing automatically to speakers, wired headphones, or OS-paired Bluetooth earphones without Web Bluetooth pairing) and `SpeechRecognition` for hands-free voice commands (`"start"`, `"stop"`, `"what's ahead"`, `"repeat"`, `"mute"`, `"unmute"`, `"faster"`, `"slower"`, `"short stride"`, `"average stride"`, `"long stride"`, `"switch camera"`, `"test audio"`, `"calibrate"`, `"help"`).

## Running Locally

```bash
npm install
npm start
```

Open `http://127.0.0.1:8080` in Chrome or Edge (localhost is a secure context for camera permissions and Web Speech API).

## Running Tests

```bash
npm test
```
