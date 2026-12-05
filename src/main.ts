import './style.css';
import { HarpSynth } from './audio/synth';
import { viewportMetric } from './core/geometry';
import { StringEngine } from './core/strings';
import type { HandFrame, Pluck } from './core/strings';
import { StageRenderer } from './render/stage';
import { loadSettings, saveSettings } from './settings';
import type { Settings } from './settings';
import { openReader } from './tracking/client';
import { HandIdentity } from './tracking/identity';
import type { FrameReader, RawHand } from './tracking/types';

type MockSource = {
  start?: () => Promise<void>;
  sample: (timestampMs: number) => readonly RawHand[] | Promise<readonly RawHand[]>;
  stop?: () => void;
  width?: number;
  height?: number;
};
declare global {
  interface Window {
    __CAMSTRINGS_MOCK__?: MockSource;
  }
}
const mock = import.meta.env.MODE === 'test' ? window.__CAMSTRINGS_MOCK__ : undefined;

type Mode = 'idle' | 'loading' | 'running' | 'error';
type Session = {
  abort: AbortController;
  stream?: MediaStream;
  reader?: FrameReader;
  raf: number;
  busy: boolean;
  lastVideo: number;
  lastRead: number;
  lastFrame: number;
  revision: number;
  hands: HandFrame[];
  plucks: Pluck[];
  seen: number;
  useMain: boolean;
  mockStopped: boolean;
};

function element<T extends HTMLElement>(id: string) {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing instrument control #${id}`);
  return found as T;
}

const stage = element('stage');
const video = element<HTMLVideoElement>('camera');
const canvas = element<HTMLCanvasElement>('strings');
const show = element('stage-hint');
const notice = element('notice');
const handsCount = element('hands-count');
const stringsCount = element('strings-count');
const latestNote = element('latest-note');
const startButton = element<HTMLButtonElement>('start');
const stopButton = element<HTMLButtonElement>('stop');
const muteButton = element<HTMLButtonElement>('mute');
const panicButton = element<HTMLButtonElement>('panic');
const audioButton = element<HTMLButtonElement>('enable-audio');
const settingsButton = element<HTMLButtonElement>('settings-button');
const dialog = element<HTMLDialogElement>('settings');
const sensitivity = element<HTMLInputElement>('sensitivity');
const tuning = element<HTMLSelectElement>('scale');
const volume = element<HTMLInputElement>('volume');
const landmarks = element<HTMLInputElement>('landmarks');
const preview = element<HTMLInputElement>('preview');
const reduced = element<HTMLInputElement>('reduced-motion');
const maxHands = element<HTMLSelectElement>('max-hands');

let session: Session | undefined;
let mode: Mode = 'idle';
let settings = loadSettings();
let totalPlucks = 0;
let renderer: StageRenderer | undefined;
const identity = new HandIdentity();
const engine = new StringEngine();
const audio = new HarpSynth(updateAudio);
const basedAt = new URL(import.meta.env.BASE_URL, document.baseURI);
const assets = new URL('vision/', basedAt).href;
const ready = 'Ready. Click Start Camera to begin — video stays local; nothing is uploaded.';
const guide =
  'Spread your fingers to add tension, then flick to pluck. Pinch with both hands, pull apart and release to leave a string in place.';
const noHands =
  'No hands detected. Hold one or both hands fully in frame, palms toward the camera, with light in front of you.';

function text(node: HTMLElement, content: string) {
  if (node.textContent !== content) node.textContent = content;
}
function setNotice(message: string, tone: 'ready' | 'live' | 'error' = 'ready') {
  text(notice, message);
  notice.dataset.tone = tone;
  notice.dataset.kind = tone;
}
function updateAudio() {
  audioButton.hidden = mode !== 'running' || settings.muted || audio.ready || !audio.available;
  stage.dataset.audio = audio.ready ? 'ready' : 'suspended';
}
function setMode(next: Mode) {
  mode = next;
  stage.dataset.mode = next;
  stage.classList.toggle('is-active', next === 'running');
  show.hidden = next === 'running';
  startButton.hidden = next === 'running' || next === 'loading';
  stopButton.hidden = next !== 'running' && next !== 'loading';
  // A loading session can always be cancelled, even while the permission prompt is pending.
  text(stopButton, next === 'loading' ? 'Cancel' : 'Stop Camera');
  panicButton.disabled = next !== 'running';
  syncPreview();
  updateAudio();
}
function syncPreview() {
  const hidden = !settings.preview || mode !== 'running' || !!mock;
  video.setAttribute('aria-hidden', String(hidden));
  stage.classList.toggle('preview-off', hidden);
}
function controlValues() {
  sensitivity.value = String(settings.sensitivity);
  tuning.value = settings.scale;
  volume.value = String(settings.volume);
  landmarks.checked = settings.landmarks;
  preview.checked = settings.preview;
  reduced.checked = settings.reducedMotion;
  maxHands.value = String(settings.maxHands);
  muteButton.setAttribute('aria-pressed', String(settings.muted));
  text(muteButton, settings.muted ? 'Unmute' : 'Mute');
  audio.setLevels(settings.volume, settings.muted);
  syncPreview();
  updateAudio();
}
function resetStage() {
  if (session) {
    session.hands = [];
    session.plucks = [];
    session.revision++;
    session.lastRead = -Infinity;
    session.lastVideo = -1;
  }
  identity.reset();
  engine.reset();
  renderer?.reset();
  totalPlucks = 0;
  stage.dataset.plucks = '0';
  stage.dataset.particles = '0';
  text(handsCount, '0');
  text(stringsCount, '0');
  text(latestNote, '—');
}
function syncSettings(part: Partial<Settings>, reset = false) {
  settings = { ...settings, ...part };
  saveSettings(settings);
  controlValues();
  if (reset) resetStage();
}
function failure(error: unknown, phase: 'camera' | 'model') {
  const name = error instanceof Error ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'Camera access denied. Allow camera access in this site’s browser settings, then click Start Camera again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return 'No camera found. Connect or enable a webcam, then click Start Camera again.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The camera is busy or unavailable. Close other camera apps or tabs, then try again.';
    default:
      if (phase === 'model')
        return 'Couldn’t load or run the hand-tracking model. Check your connection and reload, or try current Chrome or Edge.';
      return 'Couldn’t start the camera. Open this page in current Chrome or Edge over HTTPS (or localhost) and try again.';
  }
}
function valid(run: Session) {
  return session === run && !run.abort.signal.aborted;
}

function shutDown(message = ready, error = false) {
  const run = session;
  if (run) {
    session = undefined;
    run.abort.abort();
    cancelAnimationFrame(run.raf);
    run.reader?.close();
    run.stream?.getTracks().forEach((track) => track.stop());
    if (mock && !run.mockStopped) {
      run.mockStopped = true;
      mock.stop?.();
    }
  }
  video.pause();
  video.srcObject = null;
  void audio.suspend();
  resetStage();
  delete stage.dataset.tracker;
  setMode(error ? 'error' : 'idle');
  setNotice(message, error ? 'error' : 'ready');
}

function runFrame(run: Session, timestamp: number) {
  if (!valid(run) || document.hidden || mode !== 'running') return;
  run.raf = requestAnimationFrame((time) => runFrame(run, time));
  const dt = run.lastFrame ? Math.min(0.08, (timestamp - run.lastFrame) / 1000) : 1 / 60;
  run.lastFrame = timestamp;
  renderer?.render(run.hands, engine.strings, run.plucks, dt, settings);
  run.plucks.length = 0;
  stage.dataset.particles = String(renderer?.particleCount ?? 0);
  const reader = run.reader;
  if (!reader || run.busy || timestamp - run.lastRead < reader.intervalMs) return;
  if (!mock && (video.readyState < 2 || video.currentTime === run.lastVideo)) return;
  run.lastRead = timestamp;
  run.lastVideo = video.currentTime;
  run.busy = true;
  const revision = run.revision;
  void reader
    .read(video, timestamp)
    .then((raw) => {
      if (!valid(run) || document.hidden || run.revision !== revision) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      run.hands = identity.resolve(raw, timestamp, settings.maxHands, {
        vw: mock?.width ?? video.videoWidth,
        vh: mock?.height ?? video.videoHeight,
        width,
        height,
      });
      const plucks = engine.update(run.hands, timestamp / 1000, {
        ...settings,
        metric: viewportMetric(width, height),
      });
      if (plucks.length) {
        totalPlucks += plucks.length;
        stage.dataset.plucks = String(totalPlucks);
        run.plucks.push(...plucks);
        const loudest = plucks.reduce((best, item) =>
          item.strength > best.strength ? item : best,
        );
        text(latestNote, loudest.note);
        for (const pluck of plucks) audio.play(pluck);
      }
      text(handsCount, String(run.hands.length));
      text(stringsCount, String(engine.strings.length));
      if (run.hands.length) {
        run.seen = timestamp;
        setNotice(guide, 'live');
      } else if (timestamp - run.seen > 950) setNotice(noHands);
    })
    .catch(async (error: unknown) => {
      if (!valid(run)) return;
      if (revision !== run.revision || document.hidden) return;
      if (!mock && !run.useMain) {
        // Some browsers can start a worker but can't transfer camera frames to it.
        run.useMain = true;
        try {
          run.reader?.close();
          run.reader = await openReader(assets, run.abort.signal, true);
          if (!valid(run)) {
            run.reader.close();
            return;
          }
          stage.dataset.tracker = 'main';
          return;
        } catch (fallbackError) {
          if (valid(run)) shutDown(failure(fallbackError, 'model'), true);
        }
      } else shutDown(failure(error, 'model'), true);
    })
    .finally(() => {
      run.busy = false;
    });
}

async function start() {
  if (session || !renderer) return;
  const run: Session = {
    abort: new AbortController(),
    raf: 0,
    busy: false,
    lastVideo: -1,
    lastRead: -Infinity,
    lastFrame: 0,
    revision: 0,
    hands: [],
    plucks: [],
    seen: performance.now(),
    useMain: false,
    mockStopped: false,
  };
  session = run;
  resetStage();
  setMode('loading');
  setNotice('Allow camera access if prompted. The hand-tracking model is loaded on this device.');
  if (!settings.muted) void audio.enable();
  let phase: 'camera' | 'model' = 'camera';
  try {
    if (mock) {
      phase = 'model';
      await mock.start?.();
      run.reader = {
        intervalMs: 1000 / 28,
        read: async (_video, time) => mock.sample(time),
        close: () => {},
      };
    } else {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
        throw new Error('Unsupported camera API');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'user' },
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });
      if (!valid(run)) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      run.stream = stream;
      video.muted = true;
      video.srcObject = stream;
      for (const track of stream.getVideoTracks()) {
        track.addEventListener(
          'ended',
          () => {
            if (valid(run))
              shutDown(
                'The camera disconnected. Check the webcam and click Start Camera again.',
                true,
              );
          },
          { signal: run.abort.signal },
        );
      }
      // Keep the playback initiation off the model load's critical path.
      void video.play().catch((error: unknown) => {
        if (valid(run) && !document.hidden) shutDown(failure(error, 'camera'), true);
      });
      phase = 'model';
      setNotice('Loading hand tracking locally… the first start may take a moment.');
      run.reader = await openReader(assets, run.abort.signal);
      run.useMain = run.reader.intervalMs > 50;
    }
    if (!valid(run)) {
      run.reader.close();
      return;
    }
    stage.dataset.tracker = mock ? 'mock' : run.useMain ? 'main' : 'worker';
    run.seen = performance.now();
    setMode('running');
    if (document.hidden) {
      video.pause();
      void audio.suspend();
      setNotice('Tracking paused while this tab is hidden.');
    } else {
      setNotice('Camera ready. Hold your hands up to find your first strings.', 'live');
      run.raf = requestAnimationFrame((time) => runFrame(run, time));
    }
  } catch (error) {
    if (valid(run)) shutDown(failure(error, phase), true);
  }
}

try {
  renderer = new StageRenderer(canvas);
} catch {
  /* Handled in startup state. */
}
controlValues();
if (renderer) {
  setMode('idle');
  setNotice(ready);
} else {
  setMode('error');
  startButton.disabled = true;
  setNotice(
    'Canvas is unavailable in this browser. Open CamStrings in current Chrome or Edge.',
    'error',
  );
}

startButton.addEventListener('click', () => {
  void start();
});
stopButton.addEventListener('click', () => {
  shutDown('Camera stopped. Click Start Camera to play again.');
  startButton.focus();
});
panicButton.addEventListener('click', () => {
  audio.panic();
  resetStage();
  setNotice('Silenced and reset. Your hands can make new strings.', 'live');
});
audioButton.addEventListener('click', () => {
  void audio.enable().then((ok) => {
    if (!ok && mode === 'running')
      setNotice(
        'Audio is blocked. Check this site’s sound permissions, then tap Enable Audio again.',
      );
  });
});
muteButton.addEventListener('click', () => {
  syncSettings({ muted: !settings.muted });
  if (!settings.muted && mode === 'running') void audio.enable();
});
settingsButton.addEventListener('click', () => {
  if (!dialog.open) dialog.showModal();
});
sensitivity.addEventListener('input', () =>
  syncSettings({ sensitivity: Number(sensitivity.value) }),
);
tuning.addEventListener('change', () =>
  syncSettings({ scale: tuning.value === 'pentatonic' ? 'pentatonic' : 'continuous' }),
);
volume.addEventListener('input', () => syncSettings({ volume: Number(volume.value) }));
landmarks.addEventListener('change', () => syncSettings({ landmarks: landmarks.checked }));
preview.addEventListener('change', () => syncSettings({ preview: preview.checked }));
reduced.addEventListener('change', () => syncSettings({ reducedMotion: reduced.checked }));
maxHands.addEventListener('change', () =>
  syncSettings({ maxHands: maxHands.value === '1' ? 1 : 2 }, true),
);

let oldWidth = 0;
let oldHeight = 0;
function resize() {
  if (canvas.clientWidth !== oldWidth || canvas.clientHeight !== oldHeight) {
    oldWidth = canvas.clientWidth;
    oldHeight = canvas.clientHeight;
    if (session) resetStage();
  }
  renderer?.resize();
}
if (typeof ResizeObserver === 'function') new ResizeObserver(resize).observe(stage);
else window.addEventListener('resize', resize);
resize();

document.addEventListener('visibilitychange', () => {
  const run = session;
  if (document.hidden) {
    void audio.suspend();
    if (!run) return;
    cancelAnimationFrame(run.raf);
    video.pause();
    resetStage();
    if (mode === 'running') setNotice('Tracking paused while this tab is hidden.');
  } else if (run) {
    if (!mock && run.stream)
      void video.play().catch((error: unknown) => {
        if (valid(run) && !document.hidden) shutDown(failure(error, 'camera'), true);
      });
    if (mode === 'running') {
      run.seen = performance.now();
      run.lastFrame = 0;
      cancelAnimationFrame(run.raf);
      run.raf = requestAnimationFrame((time) => runFrame(run, time));
      setNotice('Camera ready. Hold your hands up to find your strings.', 'live');
    }
    updateAudio();
  }
});
window.addEventListener('pagehide', () => {
  if (session) shutDown();
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register(new URL('sw.js', basedAt)).catch(() => {
    // Installation/offline support is optional; the live instrument still works.
  });
}
