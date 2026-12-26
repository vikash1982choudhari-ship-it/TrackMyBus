export type VoiceStopMilestone = '1km' | '500m' | 'arrived';

export interface StopVoiceAnnouncementOptions {
  tripId: string;
  stopId: string;
  stopName: string;
  stopNumber?: number;
  milestone: VoiceStopMilestone;
  enabled: boolean;
}

const STORAGE_KEY = 'trackmybus_hindi_voice_enabled';

/**
 * Check whether browser/WebView supports SpeechSynthesis for Hindi announcements.
 */
export function isVoiceAnnouncementSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function getStoredVoicePreference(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return true; // enabled by default for driver convenience
    return raw === '1';
  } catch {
    return true;
  }
}

export function saveVoicePreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function buildHindiStopAnnouncement(
  stopName: string,
  milestone: VoiceStopMilestone,
  stopNumber?: number
): string {
  const cleanName = stopName.trim() || 'अगला';
  const numPrefix =
    typeof stopNumber === 'number' && Number.isInteger(stopNumber) && stopNumber > 0
      ? `स्टॉप नंबर ${stopNumber}, `
      : '';
  if (milestone === '1km') {
    return `ड्राइवर साहब, आगे ${numPrefix}${cleanName} बस स्टॉप 1 किलोमीटर दूर है।`;
  }
  if (milestone === '500m') {
    return `${numPrefix}${cleanName} बस स्टॉप 500 मीटर आगे है।`;
  }
  return `आपका ${numPrefix}${cleanName} बस स्टॉप आ गया है।`;
}

function pickHindiVoice(): SpeechSynthesisVoice | null {
  if (!isVoiceAnnouncementSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  return (
    voices.find((v) => v.lang.toLowerCase() === 'hi-in') ||
    voices.find((v) => v.lang.toLowerCase().startsWith('hi')) ||
    voices.find((v) => v.lang.toLowerCase() === 'en-in') ||
    null
  );
}

/**
 * Deduplicating Hindi voice announcer for Driver Console.
 * Tracks `${tripId}:${stopId}:${milestone}` so each threshold plays at most once per trip.
 */
export class HindiVoiceAnnouncer {
  private announced = new Set<string>();

  public speakText(text: string): boolean {
    if (!isVoiceAnnouncementSupported()) return false;
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'hi-IN';
      utterance.rate = 0.95;
      utterance.pitch = 1.0;
      const voice = pickHindiVoice();
      if (voice) {
        utterance.voice = voice;
      }
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      return false;
    }
  }

  public announceStopMilestone(opts: StopVoiceAnnouncementOptions): boolean {
    if (!opts.enabled) return false;
    const key = `${opts.tripId}:${opts.stopId}:${opts.milestone}`;
    if (this.announced.has(key)) return false;
    this.announced.add(key);
    const phrase = buildHindiStopAnnouncement(opts.stopName, opts.milestone, opts.stopNumber);
    return this.speakText(phrase);
  }

  public hasAnnounced(tripId: string, stopId: string, milestone: VoiceStopMilestone): boolean {
    return this.announced.has(`${tripId}:${stopId}:${milestone}`);
  }

  public clearTrip(tripId?: string): void {
    if (!tripId) {
      this.announced.clear();
      return;
    }
    const prefix = `${tripId}:`;
    for (const key of Array.from(this.announced)) {
      if (key.startsWith(prefix)) this.announced.delete(key);
    }
  }

  public stop(): void {
    if (!isVoiceAnnouncementSupported()) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

export function matchGeofenceVoiceMilestone(distMeters: number): VoiceStopMilestone | null {
  if (!Number.isFinite(distMeters) || distMeters < 0) return null;
  if (distMeters <= 60) return 'arrived';
  if (distMeters <= 520 && distMeters >= 350) return '500m';
  if (distMeters <= 1050 && distMeters >= 820) return '1km';
  return null;
}

/**
 * Guard against false stop arrival announcements when phone GPS accuracy is poor.
 */
export function isGpsAccuracyGoodForArrival(accuracyMeters?: number | null): boolean {
  if (typeof accuracyMeters !== 'number' || !Number.isFinite(accuracyMeters)) return false;
  return accuracyMeters > 0 && accuracyMeters <= 45;
}
