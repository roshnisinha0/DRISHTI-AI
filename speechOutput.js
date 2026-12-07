/**
 * Web Speech API speech synthesis manager.
 * Audio automatically routes through the OS/browser default output device
 * (device speakers, wired headphones, or Bluetooth earphones paired in OS settings).
 * No Web Bluetooth API pairing is used or required.
 */

export class SpeechOutputManager {
  constructor({ onSpeakingChange, onVoicesUpdated } = {}) {
    this.synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;
    this.onSpeakingChange = onSpeakingChange || (() => {});
    this.onVoicesUpdated = onVoicesUpdated || (() => {});

    this.rate = 1.05;
    this.volume = 1.0;
    this.muted = false;
    this.selectedVoiceURI = '';
    this.voices = [];
    this.isSpeaking = false;
    this.lastSpokenEndedAt = 0;
    this.lastObstacleAnnouncement = '';

    if (this.synth) {
      this._refreshVoices();
      if (typeof this.synth.addEventListener === 'function') {
        this.synth.addEventListener('voiceschanged', () => this._refreshVoices());
      } else {
        this.synth.onvoiceschanged = () => this._refreshVoices();
      }
    }
  }

  isSupported() {
    return Boolean(this.synth);
  }

  _refreshVoices() {
    if (!this.synth) return;
    this.voices = this.synth.getVoices() || [];
    this.onVoicesUpdated(this.voices);
  }

  getVoices() {
    return this.voices;
  }

  setRate(rate) {
    this.rate = Math.min(1.8, Math.max(0.65, Number(rate) || 1.0));
  }

  setVolume(volume) {
    this.volume = Math.min(1.0, Math.max(0.0, Number(volume) ?? 1.0));
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.muted) {
      this.stop();
    }
  }

  setVoiceURI(voiceURI) {
    this.selectedVoiceURI = voiceURI || '';
  }

  stop() {
    if (!this.synth) return;
    this.synth.cancel();
    this._setSpeaking(false);
  }

  _setSpeaking(flag) {
    if (this.isSpeaking !== flag) {
      this.isSpeaking = flag;
      if (!flag) {
        this.lastSpokenEndedAt = Date.now();
      }
      this.onSpeakingChange(flag);
    }
  }

  /**
   * Speaks text via the Web Speech API.
   * @param {string} text
   * @param {{ priority?: 'normal' | 'urgent' | 'system', bypassMute?: boolean, isObstacle?: boolean }} options
   */
  speak(text, { priority = 'normal', bypassMute = false, isObstacle = false } = {}) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return false;

    if (isObstacle) {
      this.lastObstacleAnnouncement = cleanText;
    }

    if (this.muted && !bypassMute) {
      return false;
    }
    if (!this.synth) {
      return false;
    }

    // Interrupt stale speech for urgent hazards or explicit user commands
    if (priority === 'urgent' || priority === 'system') {
      this.synth.cancel();
    } else if (this.synth.speaking || this.synth.pending) {
      // Avoid building a multi-second backlog during continuous camera analysis
      return false;
    }

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.rate = this.rate;
    utterance.volume = this.volume;
    utterance.lang = 'en-US';

    if (this.selectedVoiceURI) {
      const match = this.voices.find((v) => v.voiceURI === this.selectedVoiceURI);
      if (match) utterance.voice = match;
    } else {
      const englishVoice = this.voices.find((v) => v.lang?.toLowerCase().startsWith('en') && v.localService) ||
        this.voices.find((v) => v.lang?.toLowerCase().startsWith('en'));
      if (englishVoice) utterance.voice = englishVoice;
    }

    utterance.onstart = () => this._setSpeaking(true);
    utterance.onend = () => this._setSpeaking(false);
    utterance.onerror = () => this._setSpeaking(false);

    this.synth.speak(utterance);
    return true;
  }

  repeatLast() {
    if (!this.lastObstacleAnnouncement) {
      this.speak('No object announcements recorded yet.', { priority: 'system', bypassMute: true });
      return false;
    }
    return this.speak(this.lastObstacleAnnouncement, { priority: 'system', bypassMute: true });
  }

  /**
   * Plays a gentle Web Audio chime followed by spoken confirmation
   * so users can verify Bluetooth earphones or device audio routing.
   */
  async testAudioRouting() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
        osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.11); // E5
        gain.gain.setValueAtTime(0.08 * this.volume, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);
        setTimeout(() => ctx.close().catch(() => {}), 500);
      }
    } catch {
      // AudioContext optional; Web Speech check proceeds
    }

    return this.speak(
      'Audio check. Drishti AI is speaking through your active audio device.',
      { priority: 'system', bypassMute: true }
    );
  }
}
