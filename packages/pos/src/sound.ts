// Lightweight Web Audio API sound alerts (100% offline, zero audio asset files).

const SOUND_MUTE_KEY = 'pos_sound_muted';

let ctx: AudioContext | null = null;
const stateListeners = new Set<() => void>();

function notifyState(): void {
  for (const fn of stateListeners) fn();
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) {
    ctx = new Ctor();
    ctx.onstatechange = notifyState;
  }
  if (ctx.state === 'suspended') {
    void ctx
      .resume()
      .then(notifyState)
      .catch(() => {});
  }
  return ctx;
}

export function isAudioUnlocked(): boolean {
  return ctx !== null && ctx.state === 'running';
}

export function subscribeAudioState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

export function unlockAudio(): boolean {
  const audio = getAudioContext();
  if (!audio) return false;
  if (audio.state === 'suspended') {
    void audio
      .resume()
      .then(notifyState)
      .catch(() => {});
  }
  // Play a 1-sample silent buffer synchronously to unlock iOS Safari Web Audio.
  try {
    const buf = audio.createBuffer(1, 1, 22050);
    const src = audio.createBufferSource();
    src.buffer = buf;
    src.connect(audio.destination);
    src.start(0);
  } catch {
    // ignore
  }
  notifyState();
  return audio.state === 'running';
}

if (typeof window !== 'undefined') {
  const onFirstGesture = () => {
    const audio = getAudioContext();
    if (!audio) return;
    unlockAudio();
    if (audio.state === 'running') {
      window.removeEventListener('pointerdown', onFirstGesture, true);
      window.removeEventListener('touchstart', onFirstGesture, true);
      window.removeEventListener('keydown', onFirstGesture, true);
    }
  };
  window.addEventListener('pointerdown', onFirstGesture, true);
  window.addEventListener('touchstart', onFirstGesture, true);
  window.addEventListener('keydown', onFirstGesture, true);
}

export function isSoundMuted(): boolean {
  try {
    return localStorage.getItem(SOUND_MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSoundMuted(muted: boolean): void {
  try {
    localStorage.setItem(SOUND_MUTE_KEY, muted ? '1' : '0');
  } catch {
    // ignore
  }
}

function playTone(
  audio: AudioContext,
  baseTime: number,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  volume = 0.3,
  type: OscillatorType = 'triangle',
) {
  const start = baseTime + startOffsetSec;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);
  osc.connect(gain);
  gain.connect(audio.destination);
  osc.start(start);
  osc.stop(start + durationSec + 0.03);
}

function scheduleChime(audio: AudioContext): void {
  // Three-pass rising kitchen service bell (~3.3s total) with bright bell overtones to cut through kitchen noise.
  const baseTime = audio.currentTime + 0.01;
  const passes = [
    { offset: 0, tailSec: 0.7 },
    { offset: 1.15, tailSec: 0.7 },
    { offset: 2.3, tailSec: 0.95 },
  ];
  for (const p of passes) {
    playTone(audio, baseTime, 784, p.offset, 0.32, 0.32, 'triangle'); // G5
    playTone(audio, baseTime, 1568, p.offset, 0.2, 0.1, 'sine'); // G6 overtone
    playTone(audio, baseTime, 987.77, p.offset + 0.22, 0.32, 0.34, 'triangle'); // B5
    playTone(audio, baseTime, 1046.5, p.offset + 0.44, p.tailSec, 0.38, 'triangle'); // C6
    playTone(audio, baseTime, 2093, p.offset + 0.44, p.tailSec * 0.65, 0.12, 'sine'); // C7 bell ring
  }
}

let lastPlayedAt = 0;

/** Resonant three-pass kitchen bell (~3.3s) for new KDS tickets */
export function playKdsNewTicketSound(force = false): void {
  if (isSoundMuted()) return;
  const audio = getAudioContext();
  if (!audio) return;
  const now = Date.now();
  if (!force && audio.state === 'running' && now - lastPlayedAt < 1200) return;
  if (audio.state === 'running' || force) lastPlayedAt = now;
  // Schedule synchronously so Safari/Chrome keep the active user-gesture activation on click/tap.
  scheduleChime(audio);
}
