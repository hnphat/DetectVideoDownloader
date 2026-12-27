import { ipcRenderer } from 'electron';

// Security: do NOT expose anything on window! Everything runs in Electron's isolated preload world.

interface FloatingState {
  visible: boolean;
  label: string;
  sublabel?: string;
  streamId?: string;
  variantUrl?: string;
  disabled?: boolean;
  count: number;
}

const isTopFrame = (() => {
  try {
    return window.self === window.top;
  } catch {
    return false;
  }
})();

let lastSentKey = '';
let lastSentAt = 0;

function pickBestVideo(): HTMLVideoElement | null {
  const videos = Array.from(document.querySelectorAll('video'));
  if (videos.length === 0) return null;
  let best: HTMLVideoElement | null = null;
  let bestScore = -1;
  for (const v of videos) {
    const rect = v.getBoundingClientRect();
    const area = Math.max(0, rect.width * rect.height);
    const playingBonus = !v.paused && !v.ended ? 1_000_000 : 0;
    const srcBonus = v.currentSrc || v.src ? 100_000 : 0;
    const sizeBonus = v.videoWidth * v.videoHeight;
    const score = playingBonus + srcBonus + sizeBonus + area * 0.1;
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

function reportVideoState(): void {
  const video = pickBestVideo();
  if (!video) return;
  const sourceEl = video.querySelector('source');
  const rawSrc = video.currentSrc || video.src || sourceEl?.src || '';
  const isBlob = rawSrc.startsWith('blob:');

  const payload = {
    frameUrl: location.href,
    src: rawSrc,
    isBlob,
    videoWidth: video.videoWidth || 0,
    videoHeight: video.videoHeight || 0,
    duration: Number.isFinite(video.duration) ? video.duration : 0,
    paused: video.paused,
    pageTitle: document.title || '',
    pageUrl: location.href
  };

  const key = `${payload.src}|${payload.videoWidth}x${payload.videoHeight}|${payload.paused}|${Math.round(payload.duration)}`;
  const now = Date.now();
  if (key === lastSentKey && now - lastSentAt < 5000) return;
  lastSentKey = key;
  lastSentAt = now;

  try {
    ipcRenderer.send('browser:video-info', payload);
  } catch {
    // ignore
  }
}

// Observe existing and dynamically added <video> elements
const boundVideos = new WeakSet<HTMLVideoElement>();
function bindVideoListeners(): void {
  const videos = document.querySelectorAll('video');
  videos.forEach((v) => {
    if (boundVideos.has(v)) return;
    boundVideos.add(v);
    for (const evt of ['loadedmetadata', 'play', 'playing', 'pause', 'resize', 'durationchange', 'emptied']) {
      v.addEventListener(evt, reportVideoState, { passive: true });
    }
  });
}

function startObservers(): void {
  bindVideoListeners();
  reportVideoState();

  const mo = new MutationObserver(() => {
    bindVideoListeners();
    reportVideoState();
  });
  mo.observe(document.documentElement || document.body, {
    childList: true,
    subtree: true
  });

  setInterval(() => {
    bindVideoListeners();
    reportVideoState();
  }, 2500);
}

// Closed Shadow DOM Floating Download Button (only rendered in top frame)
let hostEl: HTMLDivElement | null = null;
let btnEl: HTMLButtonElement | null = null;
let labelEl: HTMLSpanElement | null = null;
let subEl: HTMLSpanElement | null = null;
let currentState: FloatingState = { visible: false, label: '', count: 0 };

function ensureFloatingWidget(): void {
  if (!isTopFrame) return;
  if (hostEl && document.documentElement.contains(hostEl)) return;

  hostEl = document.createElement('div');
  hostEl.style.cssText =
    'position:fixed;right:18px;bottom:18px;z-index:2147483647;pointer-events:none;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;';

  const shadow = hostEl.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    .wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      pointer-events: auto;
      transform: translateY(0);
      transition: opacity 0.2s ease, transform 0.2s ease;
    }
    .wrap.hidden {
      opacity: 0;
      pointer-events: none;
      transform: translateY(10px);
    }
    button.dl-btn {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      padding: 10px 15px;
      border-radius: 999px;
      border: 1px solid rgba(56, 189, 248, 0.45);
      background: linear-gradient(135deg, rgba(15, 23, 42, 0.94), rgba(14, 116, 144, 0.92));
      color: #f8fafc;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      backdrop-filter: blur(10px);
      transition: transform 0.15s ease, box-shadow 0.15s ease, opacity 0.15s ease;
    }
    button.dl-btn:hover:not(:disabled) {
      transform: translateY(-1px);
      box-shadow: 0 14px 32px rgba(14, 165, 233, 0.35);
    }
    button.dl-btn:disabled {
      opacity: 0.72;
      cursor: not-allowed;
      border-color: rgba(248, 113, 113, 0.5);
      background: rgba(30, 41, 59, 0.94);
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: #38bdf8;
      box-shadow: 0 0 8px #38bdf8;
      flex-shrink: 0;
    }
    button.dl-btn:disabled .dot {
      background: #f87171;
      box-shadow: 0 0 8px #f87171;
    }
    .meta {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      line-height: 1.2;
    }
    .sub {
      font-size: 11px;
      font-weight: 500;
      color: #bae6fd;
      opacity: 0.92;
    }
    button.dl-btn:disabled .sub {
      color: #fecaca;
    }
    .icon {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
    }
  `;

  const wrap = document.createElement('div');
  wrap.className = 'wrap hidden';

  btnEl = document.createElement('button');
  btnEl.className = 'dl-btn';
  btnEl.type = 'button';

  const dot = document.createElement('span');
  dot.className = 'dot';

  const meta = document.createElement('span');
  meta.className = 'meta';

  labelEl = document.createElement('span');
  labelEl.textContent = 'Tải video';
  subEl = document.createElement('span');
  subEl.className = 'sub';

  meta.appendChild(labelEl);
  meta.appendChild(subEl);

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.classList.add('icon');
  const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p1.setAttribute('d', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4');
  const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  p2.setAttribute('points', '7 10 12 15 17 10');
  const p3 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  p3.setAttribute('x1', '12');
  p3.setAttribute('y1', '15');
  p3.setAttribute('x2', '12');
  p3.setAttribute('y2', '3');
  svg.appendChild(p1);
  svg.appendChild(p2);
  svg.appendChild(p3);

  btnEl.appendChild(dot);
  btnEl.appendChild(svg);
  btnEl.appendChild(meta);

  btnEl.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!currentState.streamId || currentState.disabled) return;
    ipcRenderer.send('browser:trigger-download', {
      streamId: currentState.streamId,
      variantUrl: currentState.variantUrl
    });
  });

  wrap.appendChild(btnEl);
  shadow.appendChild(style);
  shadow.appendChild(wrap);
  (document.body || document.documentElement).appendChild(hostEl);

  const apply = () => {
    if (!wrap || !btnEl || !labelEl || !subEl) return;
    if (!currentState.visible) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    btnEl.disabled = Boolean(currentState.disabled);
    labelEl.textContent = currentState.label;
    subEl.textContent = currentState.sublabel || '';
    subEl.style.display = currentState.sublabel ? 'block' : 'none';
  };
  (hostEl as unknown as { __apply?: () => void }).__apply = apply;
  apply();
}

if (isTopFrame) {
  ipcRenderer.on('browser:floating-state', (_ev, next: FloatingState) => {
    currentState = next;
    ensureFloatingWidget();
    const fn = (hostEl as unknown as { __apply?: () => void } | null)?.__apply;
    if (fn) fn();
  });
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', startObservers, { once: true });
} else {
  startObservers();
}
