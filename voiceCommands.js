/**
 * Parses natural spoken commands for hands-free voice-first control of Drishti AI.
 */

export const VOICE_INTENTS = Object.freeze({
  START_CAMERA: 'START_CAMERA',
  STOP_CAMERA: 'STOP_CAMERA',
  SCAN_NOW: 'SCAN_NOW',
  REPEAT: 'REPEAT',
  MUTE: 'MUTE',
  UNMUTE: 'UNMUTE',
  SPEECH_FASTER: 'SPEECH_FASTER',
  SPEECH_SLOWER: 'SPEECH_SLOWER',
  STRIDE_SHORT: 'STRIDE_SHORT',
  STRIDE_AVERAGE: 'STRIDE_AVERAGE',
  STRIDE_LONG: 'STRIDE_LONG',
  SWITCH_CAMERA: 'SWITCH_CAMERA',
  TEST_AUDIO: 'TEST_AUDIO',
  CALIBRATE_THREE_STEPS: 'CALIBRATE_THREE_STEPS',
  HELP: 'HELP',
});

const COMMAND_PATTERNS = [
  { intent: VOICE_INTENTS.UNMUTE, pattern: /\b(unmute|voice on|audio on|resume speech|speak again|talk)\b/i },
  { intent: VOICE_INTENTS.MUTE, pattern: /\b(mute|quiet|silence|stop speaking|be quiet)\b/i },
  { intent: VOICE_INTENTS.STOP_CAMERA, pattern: /\b(stop|pause|halt|close camera|turn off|end scan)\b/i },
  { intent: VOICE_INTENTS.START_CAMERA, pattern: /\b(start|begin|resume|open camera|turn on|activate|start camera)\b/i },
  { intent: VOICE_INTENTS.SCAN_NOW, pattern: /\b(scan|what(?:'s| is) ahead|describe|check ahead|look ahead|around me)\b/i },
  { intent: VOICE_INTENTS.REPEAT, pattern: /\b(repeat|say again|pardon)\b/i },
  { intent: VOICE_INTENTS.SPEECH_FASTER, pattern: /\b(faster|speed up|quicker)\b/i },
  { intent: VOICE_INTENTS.SPEECH_SLOWER, pattern: /\b(slower|slow down)\b/i },
  { intent: VOICE_INTENTS.STRIDE_SHORT, pattern: /\b(short stride|cautious stride|small steps?)\b/i },
  { intent: VOICE_INTENTS.STRIDE_AVERAGE, pattern: /\b(average stride|normal stride|standard stride|default stride)\b/i },
  { intent: VOICE_INTENTS.STRIDE_LONG, pattern: /\b(long stride|brisk stride|tall stride|big steps?)\b/i },
  { intent: VOICE_INTENTS.SWITCH_CAMERA, pattern: /\b(switch camera|flip camera|front camera|back camera|rear camera)\b/i },
  { intent: VOICE_INTENTS.TEST_AUDIO, pattern: /\b(test audio|test sound|check earphones?|check bluetooth)\b/i },
  { intent: VOICE_INTENTS.CALIBRATE_THREE_STEPS, pattern: /\b(calibrate|calibration|set 3 steps|three steps)\b/i },
  { intent: VOICE_INTENTS.HELP, pattern: /\b(help|commands|what can i say|instructions)\b/i },
];

/**
 * Matches a speech transcript to a structured voice command intent.
 * @param {string} transcript
 * @returns {{ intent: string, transcript: string } | null}
 */
export function parseVoiceCommand(transcript) {
  const cleaned = String(transcript || '').trim();
  if (!cleaned) return null;

  for (const { intent, pattern } of COMMAND_PATTERNS) {
    if (pattern.test(cleaned)) {
      return { intent, transcript: cleaned };
    }
  }
  return null;
}

export const VOICE_HELP_SPEECH =
  'Available voice commands: say start to begin camera analysis, stop to pause, scan or what is ahead for an immediate readout, repeat to hear the last alert, mute or unmute audio, faster or slower speech, short, average, or long stride, switch camera, test audio, or calibrate.';
