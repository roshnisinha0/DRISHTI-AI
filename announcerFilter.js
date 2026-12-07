import { formatDetectionPhrase } from './depthToSteps.js';

/**
 * Deduplicates and prioritizes obstacle announcements during continuous live analysis
 * so identical detections are not repeated unnecessarily.
 */
export class AnnouncementDeduplicator {
  constructor({ cooldownMs = 7000, stepDeltaThreshold = 2, urgentStepThreshold = 2, maxPerCycle = 2 } = {}) {
    this.cooldownMs = cooldownMs;
    this.stepDeltaThreshold = stepDeltaThreshold;
    this.urgentStepThreshold = urgentStepThreshold;
    this.maxPerCycle = maxPerCycle;
    this.history = new Map(); // key -> { steps, uncertain, timestamp }
  }

  updateOptions({ cooldownMs, stepDeltaThreshold, urgentStepThreshold, maxPerCycle } = {}) {
    if (typeof cooldownMs === 'number') this.cooldownMs = cooldownMs;
    if (typeof stepDeltaThreshold === 'number') this.stepDeltaThreshold = stepDeltaThreshold;
    if (typeof urgentStepThreshold === 'number') this.urgentStepThreshold = urgentStepThreshold;
    if (typeof maxPerCycle === 'number') this.maxPerCycle = maxPerCycle;
  }

  reset() {
    this.history.clear();
  }

  /**
   * Selects which detections should be announced in the current cycle.
   * @param {Array} detections
   * @param {number} nowMs
   * @param {{ force?: boolean }} options
   */
  selectToAnnounce(detections, nowMs = Date.now(), { force = false } = {}) {
    if (!Array.isArray(detections) || detections.length === 0) {
      return [];
    }

    // Deduplicate multiple instances of the same label+direction in the same frame,
    // keeping the closest / highest-priority one.
    const bestPerSlot = new Map();
    for (const det of detections) {
      const key = `${det.label}::${det.direction}`;
      const existing = bestPerSlot.get(key);
      if (!existing) {
        bestPerSlot.set(key, det);
      } else {
        const detSteps = det.steps ?? Infinity;
        const exSteps = existing.steps ?? Infinity;
        if (detSteps < exSteps || (detSteps === exSteps && det.priorityScore > existing.priorityScore)) {
          bestPerSlot.set(key, det);
        }
      }
    }

    const sorted = Array.from(bestPerSlot.values()).sort((a, b) => b.priorityScore - a.priorityScore);
    const chosen = [];

    for (const det of sorted) {
      if (chosen.length >= (force ? 3 : this.maxPerCycle)) break;

      const key = `${det.label}::${det.direction}`;
      const prev = this.history.get(key);

      let shouldSpeak = false;
      if (force || !prev) {
        shouldSpeak = true;
      } else {
        const elapsed = nowMs - prev.timestamp;
        const enteredUrgentZone =
          !det.uncertain &&
          det.steps !== null &&
          det.steps <= this.urgentStepThreshold &&
          (prev.uncertain || prev.steps === null || prev.steps > this.urgentStepThreshold) &&
          elapsed >= 2200;

        const significantStepChange =
          !det.uncertain &&
          !prev.uncertain &&
          det.steps !== null &&
          prev.steps !== null &&
          Math.abs(det.steps - prev.steps) >= this.stepDeltaThreshold &&
          elapsed >= 2500;

        const uncertaintyChanged = det.uncertain !== prev.uncertain && elapsed >= 3500;

        if (elapsed >= this.cooldownMs || enteredUrgentZone || significantStepChange || uncertaintyChanged) {
          shouldSpeak = true;
        }
      }

      if (shouldSpeak) {
        chosen.push({
          ...det,
          phrase: formatDetectionPhrase(det),
          isUrgent: !det.uncertain && det.steps !== null && det.steps <= this.urgentStepThreshold && det.direction === 'ahead',
        });
        this.history.set(key, {
          steps: det.steps,
          uncertain: det.uncertain,
          timestamp: nowMs,
        });
      }
    }

    // Prune stale entries older than 3x cooldown
    const expiry = Math.max(15000, this.cooldownMs * 3);
    for (const [key, entry] of this.history.entries()) {
      if (nowMs - entry.timestamp > expiry) {
        this.history.delete(key);
      }
    }

    return chosen;
  }
}
