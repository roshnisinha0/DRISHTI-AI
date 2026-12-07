import { parseVoiceCommand } from '../core/voiceCommands.js';

/**
 * Hands-free Web Speech API SpeechRecognition controller.
 * Enables users to operate Drishti AI without seeing the screen.
 */
export class VoiceCommandListener {
  constructor({ onCommand, onStateChange, onTranscript, shouldIgnoreRecognition }) {
    const SpeechRec =
      typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

    this.SpeechRec = SpeechRec;
    this.onCommand = onCommand || (() => {});
    this.onStateChange = onStateChange || (() => {});
    this.onTranscript = onTranscript || (() => {});
    this.shouldIgnoreRecognition = shouldIgnoreRecognition || (() => false);

    this.recognition = null;
    this.enabled = false;
    this.state = SpeechRec ? 'idle' : 'unsupported';
    this._restartTimer = null;
  }

  isSupported() {
    return Boolean(this.SpeechRec);
  }

  getState() {
    return this.state;
  }

  _setState(nextState, detail = '') {
    this.state = nextState;
    this.onStateChange(nextState, detail);
  }

  start() {
    if (!this.SpeechRec) {
      this._setState('unsupported', 'Voice recognition is not supported in this browser.');
      return false;
    }

    if (this.enabled && this.state === 'listening') {
      return true;
    }

    this.enabled = true;
    this._startSession();
    return true;
  }

  stop() {
    this.enabled = false;
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // Ignore stop error if already stopped
      }
      this.recognition = null;
    }
    this._setState(this.SpeechRec ? 'idle' : 'unsupported');
  }

  _startSession() {
    if (!this.enabled || !this.SpeechRec) return;

    try {
      const rec = new this.SpeechRec();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = 'en-US';
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        this._setState('listening', 'Listening for voice commands...');
      };

      rec.onresult = (event) => {
        if (this.shouldIgnoreRecognition()) {
          return;
        }
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (!result.isFinal) continue;
          const transcript = result[0]?.transcript?.trim() || '';
          if (!transcript) continue;

          this.onTranscript(transcript);
          const matched = parseVoiceCommand(transcript);
          if (matched) {
            this.onCommand(matched);
          }
        }
      };

      rec.onerror = (event) => {
        const err = event?.error || 'unknown';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          this.enabled = false;
          this._setState('denied', 'Microphone permission denied for voice commands.');
          return;
        }
        if (err === 'no-speech' || err === 'aborted') {
          return; // Normal during quiet periods; onend will restart
        }
        this._setState('error', `Voice recognition error: ${err}`);
      };

      rec.onend = () => {
        if (this.enabled) {
          this._restartTimer = setTimeout(() => {
            this._startSession();
          }, 350);
        } else if (this.state !== 'denied') {
          this._setState('idle');
        }
      };

      this.recognition = rec;
      rec.start();
    } catch (err) {
      this._setState('error', err?.message || 'Unable to start voice recognition.');
    }
  }
}
