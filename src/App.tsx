import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parsePdfFile, type PlanningRecord } from './lib/parsePdf';
import { exportEmployeeIcs } from './lib/exportIcs';
import {
  showToast, useToasts, dismissToast, useMyProfile, setMyProfileGlobal, isSameEmployee,
  useHistoryBack, useEscapeKey, useHorizontalSwipe,
  useReadability, isDefaultReadability, type ReadabilityPrefs, type UiDensity,
  isInstalledPwa, isRunningStandalone, markPwaInstalled, clearPwaInstalled,
  isPwaPromptSnoozed, snoozePwaPrompt, dismissPwaPromptForever, detectInstallPlatform,
} from './lib/ergo';
import { isTrainingScene, getSceneColor, timesMatch, prettyName, cleanSceneName, formatDisplaySceneName, splitPrettyName, cleanRoleLabel, getRoleBadgeStyle, repairCrossYearRecords, isCascadeMaintenanceShift, compareShiftTimes, getShiftLiveStatus, parseRange } from './lib/utils';
import { fetchDlpShows, type DlpShow, type DlpParkHours } from './lib/dlpShows';
import { fetchDlpWeather, formatWindDirection, getDailyWindPeakAlert, getWindSeverity, type DailyWeatherSummary, type HourlyWeather, type WindPeakAlert } from './lib/weather';

const EmployeeCalendarView = lazy(() =>
  import('./EmployeeCalendarView').then(m => ({ default: m.EmployeeCalendarView }))
);
const SceneMapModal = lazy(() =>
  import('./SceneMapModal').then(m => ({ default: m.SceneMapModal }))
);

function listScenes(records: PlanningRecord[]): string[] {
  const set = new Set<string>();
  for (const r of records) {
    if (r.scene) {
      set.add(isTrainingScene(r.scene) ? 'Formations' : r.scene);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
}


type Tab = 'recherche' | 'daily' | 'shows' | 'weather';
type Theme = 'dark' | 'light';

interface SourceFile {
  name: string;
  pageCount: number;
  recordCount: number;
  weekLabels: string[];
}

const DAY_FR_SHORT: Record<string, string> = {
  dimanche: 'DIM', lundi: 'LUN', mardi: 'MAR', mercredi: 'MER',
  jeudi: 'JEU', vendredi: 'VEN', samedi: 'SAM',
};
const DAY_FR_FULL_MAP = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const MONTH_FR: Record<string, string> = {
  '01': 'janv.', '02': 'févr.', '03': 'mars', '04': 'avril', '05': 'mai',
  '06': 'juin', '07': 'juil.', '08': 'août', '09': 'sept.', '10': 'oct.', '11': 'nov.', '12': 'déc.',
};
const MONTH_FR_FULL: Record<string, string> = {
  '01': 'janvier', '02': 'février', '03': 'mars', '04': 'avril', '05': 'mai',
  '06': 'juin', '07': 'juillet', '08': 'août', '09': 'septembre', '10': 'octobre', '11': 'novembre', '12': 'décembre',
};

function getTodayIso(): string {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function resolveDefaultDate(dates: string[]): string {
  if (dates.length === 0) return '';
  const today = getTodayIso();
  if (dates.includes(today)) return today;
  const todayTime = new Date(`${today}T12:00:00`).getTime();
  return [...dates].sort(
    (a, b) =>
      Math.abs(new Date(`${a}T12:00:00`).getTime() - todayTime) -
      Math.abs(new Date(`${b}T12:00:00`).getTime() - todayTime)
  )[0];
}

function formatDateLong(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  const dObj = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  const dayName = DAY_FR_FULL_MAP[dObj.getDay()] || '';
  const monthName = MONTH_FR_FULL[m[2]] || MONTH_FR[m[2]] || m[2];
  return `${dayName} ${parseInt(m[3], 10)} ${monthName} ${m[1]}`;
}

function formatDateShortFr(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  const dObj = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  const dayFull = DAY_FR_FULL_MAP[dObj.getDay()] || '';
  const dayShort = dayFull ? `${dayFull.slice(0, 3)}.` : '';
  const monthShort = MONTH_FR[m[2]] || m[2];
  return `${dayShort} ${parseInt(m[3], 10)} ${monthShort}`.trim();
}

function formatDateParts(iso: string): { dayName: string; dayNum: string; monthName: string; year: string } | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const dObj = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  const dayName = DAY_FR_FULL_MAP[dObj.getDay()] || '';
  const monthName = MONTH_FR_FULL[m[2]] || MONTH_FR[m[2]] || m[2];
  return {
    dayName,
    dayNum: String(parseInt(m[3], 10)),
    monthName,
    year: m[1],
  };
}


function timePillClass(time: string, scene: string, isFO?: boolean): string {
  if (time === 'OFF') return 'time-pill off';
  if (isFO || isTrainingScene(scene)) {
    return 'time-pill formation';
  }
  return 'time-pill';
}

function getDisplayedSceneTime(rec: PlanningRecord & { shiftTime?: string; isFOVirtual?: boolean }): string {
  const isFO = isTrainingScene(rec.scene) || Boolean(rec.isFOVirtual);
  return isFO && rec.shiftTime ? rec.shiftTime : rec.time;
}

function ConsoleClock({ onClick, isActive }: { onClick: () => void; isActive?: boolean }) {
  const [timeStr, setTimeStr] = useState(() => {
    const d = new Date();
    return d.toTimeString().split(' ')[0];
  });

  useEffect(() => {
    const syncClock = () => {
      if (document.hidden) return;
      setTimeStr(new Date().toTimeString().split(' ')[0]);
    };
    const timer = setInterval(syncClock, 1000);
    document.addEventListener('visibilitychange', syncClock);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', syncClock);
    };
  }, []);

  const [h, m, s] = timeStr.split(':');

  return (
    <button
      type="button"
      className={`ma3-console-clock ma3-clock-clickable ${isActive ? 'is-active-tab' : ''}`}
      onClick={onClick}
      title="Cliquer pour afficher les horaires des spectacles & relâches Disneyland Paris en direct"
      aria-label="Spectacles & relâches Disneyland Paris"
    >
      <span className="ma3-clock-dot" />
      <span className="ma3-clock-time">
        {h}<span className="ma3-clock-colon">:</span>{m}<span className="ma3-clock-colon">:</span>{s}
      </span>
      <span className="ma3-clock-tag">SHOWS</span>
    </button>
  );
}



function formatShowCountdown(showTime: string, nowMin: number): string | null {
  const parts = showTime.split(':').map(Number);
  if (parts.length !== 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  const diff = parts[0] * 60 + parts[1] - nowMin;
  if (diff < -5) return null;
  if (diff <= 5) return 'maintenant';
  if (diff < 60) return `dans ${diff} min`;
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  return m === 0 ? `dans ${h}h` : `dans ${h}h${String(m).padStart(2, '0')}`;
}

function WindArrowSvg({ blowDeg, size = 12 }: { blowDeg: number; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="dlp-hour-dir-arrow"
      style={{ transform: `rotate(${blowDeg}deg)` }}
      aria-hidden="true"
    >
      <path d="M12 3l6 15-6-3.5L6 18l6-15z" fill="currentColor" />
    </svg>
  );
}

function WindGustSparkline({
  slots,
  selectedTimeStr,
  onSelectSlot,
}: {
  slots: HourlyWeather[];
  selectedTimeStr: string | null;
  onSelectSlot: (timeStr: string | null) => void;
}) {
  if (!slots || slots.length < 2) return null;

  const maxGust = Math.max(...slots.map(s => Math.max(s.windSpeed, s.windGusts)), 0);
  const maxY = Math.max(66, Math.ceil(maxGust / 10) * 10 + 6);
  const n = slots.length;
  const vbW = 600;
  const vbH = 68;
  const xAt = (i: number) => (n > 1 ? (i / (n - 1)) * vbW : vbW / 2);
  const yAt = (val: number) => vbH - Math.max(0, Math.min(val, maxY)) / maxY * vbH;

  const gustPts = slots.map((s, i) => `${xAt(i).toFixed(1)},${yAt(s.windGusts).toFixed(1)}`).join(' ');
  const windPts = slots.map((s, i) => `${xAt(i).toFixed(1)},${yAt(s.windSpeed).toFixed(1)}`).join(' ');
  const areaPath = `M 0,${vbH} L ${slots.map((s, i) => `${xAt(i).toFixed(1)},${yAt(s.windGusts).toFixed(1)}`).join(' L ')} L ${vbW},${vbH} Z`;

  const y54 = yAt(54);

  const strokeColor = maxGust > 54 ? '#f87171' : maxGust >= 45 ? '#fbbf24' : '#38bdf8';
  const curIdx = slots.findIndex(s => s.isCurrentHour);
  const selIdx = selectedTimeStr ? slots.findIndex(s => s.timeStr === selectedTimeStr) : -1;

  const axisLabels = ['08:00', '12:00', '16:00', '20:00', '23:30'];

  return (
    <div className="dlp-wind-sparkline-card" aria-label="Courbe des rafales par tranche de 30 minutes">
      <div className="dlp-sparkline-head">
        <span className="dlp-sparkline-title">Tendance rafales (30 min)</span>
        <div className="dlp-sparkline-legend">
          <span className="dlp-sparkline-leg is-54" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <svg width="16" height="4" viewBox="0 0 16 4" aria-hidden="true">
              <line x1="0" y1="2" x2="16" y2="2" stroke="currentColor" strokeWidth="1.6" strokeDasharray="4 3" />
            </svg>
            <span>54 km/h</span>
          </span>
        </div>
      </div>

      <div className="dlp-sparkline-plot">
        <svg viewBox={`0 0 ${vbW} ${vbH}`} preserveAspectRatio="none" className="dlp-sparkline-svg" aria-hidden="true">
          <defs>
            <linearGradient id="sfxGustGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={strokeColor} stopOpacity="0.3" />
              <stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          <line x1="0" y1={y54} x2={vbW} y2={y54} stroke="#ef4444" strokeOpacity="0.85" strokeWidth="1.2" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />

          {curIdx >= 0 && (
            <line x1={xAt(curIdx)} y1="0" x2={xAt(curIdx)} y2={vbH} stroke="#fbbf24" strokeOpacity="0.5" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
          )}
          {selIdx >= 0 && (
            <line x1={xAt(selIdx)} y1="0" x2={xAt(selIdx)} y2={vbH} stroke="#38bdf8" strokeOpacity="0.8" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
          )}

          <path d={areaPath} fill="url(#sfxGustGrad)" />
          <polyline points={windPts} fill="none" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
          <polyline points={gustPts} fill="none" stroke={strokeColor} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>

        {curIdx >= 0 && (
          <span
            className="dlp-sparkline-dot is-current"
            style={{
              left: `${(curIdx / (n - 1)) * 100}%`,
              top: `${(1 - Math.min(slots[curIdx].windGusts, maxY) / maxY) * 100}%`,
            }}
            aria-hidden="true"
          />
        )}
        {selIdx >= 0 && (
          <span
            className="dlp-sparkline-dot is-selected"
            style={{
              left: `${(selIdx / (n - 1)) * 100}%`,
              top: `${(1 - Math.min(slots[selIdx].windGusts, maxY) / maxY) * 100}%`,
            }}
            aria-hidden="true"
          />
        )}

        <div className="dlp-sparkline-hits">
          {slots.map(slot => (
            <button
              key={slot.timeStr}
              type="button"
              className="dlp-sparkline-hit"
              aria-label={`Inspecter ${slot.timeStr} (${slot.windSpeed}/${slot.windGusts} km/h)`}
              title={`${slot.timeStr} · Vent ${slot.windSpeed} / Rafales ${slot.windGusts} km/h`}
              onClick={() => onSelectSlot(selectedTimeStr === slot.timeStr ? null : slot.timeStr)}
            />
          ))}
        </div>
      </div>

      <div className="dlp-sparkline-axis" aria-hidden="true">
        {axisLabels.map(lbl => (
          <span key={lbl}>{lbl.endsWith(':00') ? `${parseInt(lbl.slice(0, 2), 10)}h` : lbl.replace(':', 'h')}</span>
        ))}
      </div>
    </div>
  );
}

function matchShowToTodayScenes(
  show: DlpShow,
  todaySceneEntries: Array<[string, PlanningRecord[]]>
): { primarySceneKey: string; records: PlanningRecord[] } | null {
  if (todaySceneEntries.length === 0) return null;
  const name = show.name.toLowerCase();

  // Spectacles sans intervention SFX (confirmés par l'équipe)
  if (
    name.includes('tree lighting') ||
    name.includes('christmas lighting') ||
    name.includes('holiday gathering') ||
    name.includes('aurora') ||
    name.includes('goofy')
  ) {
    return null;
  }

  let matchedEntries: Array<[string, PlanningRecord[]]> = [];

  const filterBy = (predicate: (cleanLower: string, cleanRaw: string) => boolean) =>
    todaySceneEntries.filter(([key]) => {
      const cleanRaw = cleanSceneName(key).trim();
      return predicate(cleanRaw.toLowerCase(), cleanRaw);
    });

  if (name.includes('together') || name.includes('studio theater')) {
    matchedEntries = filterBy(l => l.includes('studiot') || l.includes('studio t') || l.includes('together'));
  } else if (name.includes('magicien') || name.includes('magician') || name.includes('animagique')) {
    matchedEntries = filterBy(l => l.includes('matm') || l.includes('animagique') || l.includes('magicien'));
  } else if (name.includes('fabrique des') || name.includes('dream factory') || name.includes('studio d')) {
    matchedEntries = filterBy(l => l.includes('dfact') || l.includes('studio d') || l.includes('dream factory') || l.includes('fabrique'));
  } else if (name.includes('roi lion') || name.includes('lion king') || name.includes('frontierland')) {
    matchedEntries = filterBy(l => l.includes('lionking') || l.includes('lion king') || l.includes('frontierland') || l.includes('chaparral'));
  } else if (name.includes('tales of magic') || name.includes('illumination') || name.includes('spectacle nocturne château')) {
    matchedEntries = filterBy(l => l.includes('illumination') || l.includes('tales'));
  } else if (name.includes('cascade of lights') || name.includes('lac adventure')) {
    matchedEntries = filterBy(l => l.includes('cascade') || l.includes('lakeshow') || l.includes('lake show'));
  } else if (
    name.includes('arendelle') ||
    name.includes('ring in the season') ||
    name.includes('elsa') ||
    name.includes('anna') ||
    name.includes('frozen') ||
    name.includes('reine des neiges')
  ) {
    matchedEntries = filterBy(l =>
      !l.includes('matm') && (
        l.includes('arendelle') ||
        l.includes('frozen') ||
        l.includes('reine des neiges') ||
        l.includes('firefly') ||
        /\batmo\b/.test(l)
      )
    );
  } else if (name.includes('doctor strange') || name.includes('strange')) {
    const exact = filterBy(l => l.includes('strange'));
    matchedEntries = exact.length > 0
      ? exact
      : filterBy(l => l.includes('marvel') || l.includes('avengers') || l.includes('campus') || l.includes('milano'));
  } else if (
    name.includes('avengers') ||
    name.includes('marvel') ||
    name.includes('spider') ||
    name.includes('wakanda') ||
    name.includes('guardians') ||
    name.includes('heroic') ||
    name.includes('stark') ||
    name.includes('campus')
  ) {
    matchedEntries = filterBy((l, raw) =>
      l.includes('marvel') ||
      l.includes('avengers') ||
      l.includes('campus') ||
      l.includes('milano') ||
      l.includes('roof') ||
      /\brts\b/.test(l) ||
      raw.includes('RTS') ||
      l.includes('strange')
    );
  } else if (
    name.includes('christmas') ||
    name.includes('noël') ||
    name.includes('noel') ||
    name.includes('santa') ||
    name.includes('mrs. claus') ||
    name.includes('xmas') ||
    name.includes('princess holiday') ||
    name.includes('holiday season')
  ) {
    matchedEntries = filterBy(l => l.includes('xmas') || l.includes('noel') || l.includes('noël'));
  } else if (name.includes('halloween') || name.includes('villains') || name.includes('méchants')) {
    matchedEntries = filterBy(l => l.includes('halloween'));
  } else if (name.includes('new year') || name.includes('nouvel an') || name.includes('réveillon')) {
    matchedEntries = filterBy(l => l.includes('new year') || l.includes('newyear'));
  } else if (name.includes('videopolis') || name.includes('hyperion')) {
    matchedEntries = filterBy(l => l.includes('videopolis') || l.includes('hyperion'));
  } else if (name.includes('théâtre du château') || name.includes('castle stage')) {
    matchedEntries = filterBy(l => l.includes('castle') || l.includes('chateau') || l.includes('château'));
  } else if (name.includes('firefly')) {
    matchedEntries = filterBy(l => !l.includes('matm') && (l.includes('firefly') || /\batmo\b/.test(l) || l.includes('arendelle')));
  } else if (name.includes('parade')) {
    matchedEntries = filterBy(l => l.includes('parade'));
  }

  if (matchedEntries.length === 0) return null;

  const seen = new Set<string>();
  const combined: PlanningRecord[] = [];
  for (const [, recs] of matchedEntries) {
    for (const r of recs) {
      const disp = getDisplayedSceneTime(r);
      const dedupeKey = `${r.employee}|${disp}|${r.scene}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      combined.push(r);
    }
  }

  if (combined.length === 0) return null;

  combined.sort((a, b) => {
    const timeDiff = compareShiftTimes(getDisplayedSceneTime(a), getDisplayedSceneTime(b));
    if (timeDiff !== 0) return timeDiff;
    return prettyName(a.employee).localeCompare(prettyName(b.employee), 'fr');
  });

  const primarySceneKey = matchedEntries.sort((a, b) => b[1].length - a[1].length)[0][0];
  return { primarySceneKey, records: combined };
}

const HEADER_PYRO_COLORS = ['#ffb020', '#fbbf24', '#38bdf8', '#fb7185', '#c084fc', '#34d399'];

const ShowsHeaderFireworks = memo(function ShowsHeaderFireworks() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const parent = canvas?.parentElement;
    if (!canvas || !parent) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId: number | null = null;
    let nextTimer: number | null = null;
    let visible = true;
    let disposed = false;

    interface MiniSpark {
      x: number;
      y: number;
      vx: number;
      vy: number;
      alpha: number;
      decay: number;
      size: number;
      color: string;
    }

    const particles: MiniSpark[] = [];

    const resize = () => {
      const rect = parent.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const tick = () => {
      if (disposed) return;
      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'lighter';

      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.025;
        p.vx *= 0.97;
        p.vy *= 0.97;
        p.alpha -= p.decay;
        if (p.alpha <= 0.01) {
          particles.splice(i, 1);
          continue;
        }
        ctx.fillStyle = p.color;
        ctx.globalAlpha = p.alpha * 0.25;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = p.alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      if (particles.length > 0 && visible && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = null;
        if (particles.length === 0 || !visible || document.hidden) {
          ctx.clearRect(0, 0, width, height);
        }
      }
    };

    const spawnBurst = () => {
      if (disposed || !visible || document.hidden || width < 80 || height < 24) return;
      const cx = width * (0.35 + Math.random() * 0.53);
      const cy = height * (0.22 + Math.random() * 0.46);
      const color = HEADER_PYRO_COLORS[Math.floor(Math.random() * HEADER_PYRO_COLORS.length)];
      const count = 18 + Math.floor(Math.random() * 7);
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.22;
        const speed = 0.55 + Math.random() * 1.35;
        particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.15,
          alpha: 0.9,
          decay: 0.015 + Math.random() * 0.012,
          size: 0.9 + Math.random() * 1.0,
          color,
        });
      }
      if (rafId === null) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const scheduleNext = (delayMs: number) => {
      if (disposed) return;
      if (nextTimer !== null) window.clearTimeout(nextTimer);
      nextTimer = window.setTimeout(() => {
        spawnBurst();
        scheduleNext(2800 + Math.random() * 1800);
      }, delayMs);
    };

    resize();
    scheduleNext(700);

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(parent);

    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          visible = entries.some(e => e.isIntersecting);
          if (!visible && rafId !== null) {
            window.cancelAnimationFrame(rafId);
            rafId = null;
          }
        })
      : null;
    io?.observe(parent);

    const onVisibility = () => {
      if (document.hidden && rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      if (nextTimer !== null) window.clearTimeout(nextTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return <canvas ref={canvasRef} className="dlp-header-fireworks-canvas" aria-hidden="true" />;
});

const DlpWeatherPanel = memo(function DlpWeatherPanel({
  initialWeather,
}: {
  initialWeather?: DailyWeatherSummary | null;
}) {
  const [weather, setWeather] = useState<DailyWeatherSummary | null>(initialWeather ?? null);
  const [loading, setLoading] = useState(false);
  const [selectedHourStr, setSelectedHourStr] = useState<string | null>(null);
  const weatherScrollRef = useRef<HTMLDivElement>(null);
  const lastFetchedAtRef = useRef<number>(initialWeather ? Date.now() : 0);

  useEffect(() => {
    if (!weather && initialWeather) {
      setWeather(initialWeather);
      lastFetchedAtRef.current = Date.now();
    }
  }, [initialWeather, weather]);

  const loadWeather = useCallback(async (forceRefresh = false, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const weatherData = await fetchDlpWeather(forceRefresh);
      setWeather(weatherData);
      lastFetchedAtRef.current = Date.now();
      if (forceRefresh && !silent) {
        setSelectedHourStr(null);
        showToast({ tone: 'success', message: 'Météo et vent actualisés', durationMs: 2200 });
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWeather(false, Boolean(initialWeather));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadWeather]);

  // Silent auto-refresh every 10 minutes while visible
  useEffect(() => {
    const TEN_MIN = 10 * 60 * 1000;
    const iv = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadWeather(true, true);
      }
    }, TEN_MIN);

    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        lastFetchedAtRef.current > 0 &&
        Date.now() - lastFetchedAtRef.current >= TEN_MIN
      ) {
        loadWeather(true, true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadWeather]);

  // Horizontal mouse-wheel scroll for desktop on hourly weather bar
  useEffect(() => {
    const el = weatherScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY !== 0) {
        const maxScroll = el.scrollWidth - el.clientWidth;
        if ((e.deltaY > 0 && el.scrollLeft < maxScroll) || (e.deltaY < 0 && el.scrollLeft > 0)) {
          e.preventDefault();
          el.scrollLeft += e.deltaY;
        }
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [weather]);

  // Auto-scroll hourly weather bar to current slot after load
  useEffect(() => {
    if (!weather) return;
    const timer = setTimeout(() => {
      if (weatherScrollRef.current) {
        const curEl = weatherScrollRef.current.querySelector('.dlp-hour-card.is-current');
        if (curEl) {
          curEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [weather]);

  const activeHour = weather && selectedHourStr
    ? weather.hourly.find(h => h.timeStr === selectedHourStr) || null
    : null;

  const displayedTemp = activeHour ? activeHour.temp : weather?.currentTemp ?? 0;
  const displayedHumidity = activeHour ? activeHour.humidity : weather?.currentHumidity ?? 0;
  const displayedLabel = activeHour ? activeHour.weatherLabel : weather?.currentLabel ?? '';
  const displayedIcon = activeHour ? activeHour.weatherIcon : weather?.currentIcon ?? '';
  const displayedWind = activeHour ? activeHour.windSpeed : weather?.currentWind ?? 0;
  const displayedGusts = activeHour ? activeHour.windGusts : weather?.currentGusts ?? 0;
  const displayedDir = formatWindDirection(activeHour ? activeHour.windDirection : weather?.currentWindDir ?? 0);
  const displayedSeverity = getWindSeverity(displayedWind, displayedGusts);
  const displayedConstantSeverity = getWindSeverity(displayedWind, displayedWind);
  const dayMaxGustSeverity = weather ? getWindSeverity(weather.maxWindDay, weather.maxGustsDay) : 'calm';
  const windPeakAlert = getDailyWindPeakAlert(weather);
  const currentSlot = weather?.hourly.find(h => h.isCurrentHour);

  return (
    <div className="dlp-shows-view dlp-weather-standalone animate-fade-in" data-testid="panel-dlp-weather">
      <div className="dlp-view-card">
        <div className="dlp-view-header-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <div
              className={`dlp-weather-header-icon is-wind-${displayedSeverity}`}
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'rgba(56, 189, 248, 0.12)',
                border: '1px solid rgba(56, 189, 248, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#38bdf8',
                flexShrink: 0,
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9.59 4.59A2 2 0 1 1 11 8H2" />
                <path d="M12.59 19.41A2 2 0 1 0 14 16H2" />
                <path d="M17.73 7.73A2.5 2.5 0 1 1 19.5 12H2" />
              </svg>
            </div>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: 'var(--fg)', letterSpacing: '-0.02em' }}>
                Météo &amp; Vent
              </h2>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)', display: 'flex', alignItems: 'center', gap: 7, marginTop: 3, flexWrap: 'wrap' }}>
                <span className="ma3-clock-dot" style={{ width: 7, height: 7 }} />
                <span>Disneyland Paris{currentSlot ? ` · ${currentSlot.timeStr}` : ''}</span>
                <span className="dlp-auto-refresh-pill" title="Actualisation automatique toutes les 10 minutes tant que l'onglet est visible">
                  <span className="dlp-auto-refresh-dot" aria-hidden="true" />
                  <span>Auto 10 min</span>
                </span>
                <span style={{ opacity: 0.55 }}>·</span>
                <a
                  href="https://open-meteo.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open-Meteo — modèle haute résolution Météo-France AROME 1,3 km"
                  style={{ color: 'inherit', textDecoration: 'underline', textUnderlineOffset: 3, opacity: 0.85 }}
                >
                  Météo-France AROME
                </a>
                {weather?.isOffline && (
                  <span style={{ color: 'var(--amber)', fontWeight: 700 }}>· Mode secours</span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {activeHour && (
              <button
                type="button"
                className="dlp-weather-live-reset"
                onClick={() => setSelectedHourStr(null)}
                title="Revenir aux conditions actuelles"
              >
                ↺ Direct
              </button>
            )}
            <button
              type="button"
              className="btn-refresh-dlp"
              onClick={() => loadWeather(true)}
              disabled={loading}
              title="Forcer le rafraîchissement météo"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ animation: loading ? 'spin 1s linear infinite' : 'none' }}
              >
                <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
              </svg>
              <span>{loading ? 'Chargement…' : 'Actualiser'}</span>
            </button>
          </div>
        </div>

        {!weather ? (
          <div style={{ textAlign: 'center', padding: '56px 20px', color: 'var(--fg-muted)' }}>
            <div className="spinner" style={{ margin: '0 auto 14px auto' }} />
            <div style={{ fontSize: 14, fontWeight: 500 }}>Chargement des données météo et vent…</div>
          </div>
        ) : (
          <div className="dlp-weather-expanded-body is-cockpit is-wind-first is-standalone" data-testid="dlp-weather-widget">
            {windPeakAlert && (
              <div className="dlp-weather-alert-row">
                <button
                  type="button"
                  className={`dlp-wind-peak-pill is-wind-${windPeakAlert.severity}`}
                  data-testid="dlp-wind-peak-pill"
                  onClick={() => {
                    setSelectedHourStr(windPeakAlert.timeStr || null);
                    if (windPeakAlert.timeStr && weatherScrollRef.current) {
                      const target = weatherScrollRef.current.querySelector(`[data-testid="weather-hour-${windPeakAlert.timeStr.replace(':', '')}"]`);
                      if (target) target.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
                    }
                  }}
                  title={`Pic de vent ${windPeakAlert.severity === 'critical' ? '> 54 km/h' : '> 45 km/h'} prévu aujourd'hui : ${windPeakAlert.peakKmh} km/h (${windPeakAlert.hourLabel}) · Provenance : ${windPeakAlert.direction} · Souffle vers : ${windPeakAlert.blowCardinal} — Cliquer pour inspecter`}
                >
                  <span aria-hidden="true">⚠</span>
                  <span>Pic {windPeakAlert.peakKmh} km/h · {windPeakAlert.hourLabel} (de {windPeakAlert.direction} → {windPeakAlert.blowCardinal})</span>
                </button>
              </div>
            )}

            {(() => {
              const gustMargin = 54 - displayedGusts;
              const gaugePct = Math.min(100, Math.round((displayedGusts / 66) * 100));
              const limitPct = Math.round((54 / 66) * 100);
              return (
                <div
                  className={`dlp-weather-hero is-wind-first is-wind-${displayedSeverity}`}
                  data-testid="dlp-wind-panel"
                  title={`Provenance : ${displayedDir.fullLabel} (${displayedDir.deg}°) · Souffle vers : ${displayedDir.blowFullLabel} (sens de la flèche)`}
                >
                  <div className="dlp-wind-hero-grid">
                    <div className="dlp-wind-hero-primary">
                      <div className="dlp-wind-hero-head">
                        <span className="dlp-wind-label">Rafales</span>
                        {activeHour ? (
                          <span className="dlp-cockpit-mode-tag is-preview">Prévision {activeHour.timeStr}</span>
                        ) : (
                          <span className="dlp-cockpit-mode-tag">Direct</span>
                        )}
                      </div>
                      <div className={`dlp-wind-hero-gust-val is-wind-${displayedSeverity}`}>
                        <span>{displayedGusts}</span>
                        <small>km/h</small>
                      </div>
                      <div className="dlp-margin-gauge is-hero" aria-hidden="true">
                        <div className={`dlp-margin-gauge-fill is-wind-${displayedSeverity}`} style={{ width: `${gaugePct}%` }} />
                        <span className="dlp-margin-gauge-limit" style={{ left: `${limitPct}%` }} />
                      </div>
                      <div className={`dlp-margin-caption ${gustMargin < 0 ? 'is-over' : ''}`}>
                        {gustMargin >= 0 ? `Marge ${gustMargin} km/h avant 54` : `Dépasse 54 de +${Math.abs(gustMargin)} km/h`}
                        {!activeHour ? (
                          <span className={`is-wind-${dayMaxGustSeverity}`}> · Max {weather.maxGustsDay}</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="dlp-wind-hero-aside">
                      <div className="dlp-wind-aside-item">
                        <span className="dlp-wind-label">Vent constant</span>
                        <span className={`dlp-wind-aside-val is-wind-${displayedConstantSeverity}`}>
                          {displayedWind} <small>km/h</small>
                        </span>
                        {!activeHour && (
                          <span className="dlp-wind-sub">Max {weather.maxWindDay} km/h</span>
                        )}
                      </div>

                      <div className={`dlp-wind-aside-item dlp-wind-metric-dir is-wind-${displayedSeverity}`}>
                        <svg className="dlp-wind-compass" viewBox="0 0 40 40" aria-hidden="true">
                          <circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.5" />
                          <text x="20" y="8.5" textAnchor="middle" fontSize="6.5" fontWeight="800" fill="currentColor" fillOpacity="0.65">N</text>
                          <line x1="20" y1="33" x2="20" y2="36" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.2" />
                          <line x1="4" y1="20" x2="7" y2="20" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.2" />
                          <line x1="33" y1="20" x2="36" y2="20" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.2" />
                          <g transform={`rotate(${displayedDir.blowDeg} 20 20)`}>
                            <path d="M20 9.5l4.8 14.5-4.8-3.2-4.8 3.2L20 9.5z" fill="currentColor" />
                          </g>
                        </svg>
                        <div className="dlp-wind-dir-rows">
                          <div className="dlp-wind-dir-row is-origin" title={`Vient de ${displayedDir.fullLabel} (${displayedDir.deg}°)`}>
                            <span className="dlp-wind-dir-tag">Provenance</span>
                            <span className="dlp-wind-dir-origin">
                              {displayedDir.cardinal} <small>{displayedDir.deg}°</small>
                            </span>
                          </div>
                          <div className="dlp-wind-dir-row is-target" title={`Souffle vers ${displayedDir.blowFullLabel} (sens de la flèche)`}>
                            <span className="dlp-wind-dir-tag">Souffle vers</span>
                            <span className={`dlp-wind-dir-target is-wind-${displayedSeverity}`}>
                              → {displayedDir.blowCardinal}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="dlp-weather-secondary-strip">
                    <span className="dlp-sec-item is-strong">
                      <span aria-hidden="true">{displayedIcon}</span>
                      <span>{displayedTemp}°C</span>
                      <span className="dlp-sec-label">{displayedLabel}</span>
                    </span>
                    <span className="dlp-sec-dot" aria-hidden="true">·</span>
                    <span className="dlp-sec-item">
                      <strong className="dlp-cockpit-rh-val">{displayedHumidity}%</strong> HR
                    </span>
                    <span className="dlp-sec-dot" aria-hidden="true">·</span>
                    <span className="dlp-sec-item">{weather.tempMin}° / {weather.tempMax}°</span>
                    {activeHour && (activeHour.pop > 0 || (activeHour.precipMm ?? 0) > 0) && (
                      <>
                        <span className="dlp-sec-dot" aria-hidden="true">·</span>
                        <span className="dlp-hour-pop" title={activeHour.pop > 0 ? 'Risque de pluie' : 'Cumul de pluie prévu sur 30 min'}>
                          💧{activeHour.pop > 0 ? `${activeHour.pop}%` : `${activeHour.precipMm} mm`}
                        </span>
                      </>
                    )}
                    {weather.sunset && (
                      <>
                        <span className="dlp-sec-dot" aria-hidden="true">·</span>
                        <span className="dlp-sec-item is-muted" title="Coucher du soleil (heure locale)">
                          🌇 {weather.sunset}
                        </span>
                      </>
                    )}
                    <span className="dlp-sec-city">
                      <span className="dlp-sec-dot" aria-hidden="true">·</span>
                      <span className="dlp-sec-item is-muted">Chessy</span>
                    </span>
                  </div>
                </div>
              );
            })()}

            <WindGustSparkline
              slots={weather.hourly}
              selectedTimeStr={selectedHourStr}
              onSelectSlot={(ts) => {
                setSelectedHourStr(ts);
                if (ts && weatherScrollRef.current) {
                  const target = weatherScrollRef.current.querySelector(`[data-testid="weather-hour-${ts.replace(':', '')}"]`);
                  if (target) target.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
                }
              }}
            />

            <div className="dlp-weather-scroll-container">
              <div
                ref={weatherScrollRef}
                className="dlp-weather-hourly-track"
                data-testid="dlp-weather-hourly-track"
                role="region"
                aria-label="Défilement météo par tranche de 30 minutes"
              >
                {weather.hourly.map((hItem) => {
                  const isSelected = selectedHourStr === hItem.timeStr;
                  const hDir = formatWindDirection(hItem.windDirection);
                  const hSev = getWindSeverity(hItem.windSpeed, hItem.windGusts);
                  const hConstSev = getWindSeverity(hItem.windSpeed, hItem.windSpeed);
                  return (
                    <button
                      key={hItem.timeStr}
                      type="button"
                      className={`dlp-hour-card ${hItem.isCurrentHour ? 'is-current' : ''} ${isSelected ? 'is-selected' : ''} ${hItem.isPast && !isSelected ? 'is-past' : ''}`}
                      data-testid={`weather-hour-${hItem.timeStr.replace(':', '')}`}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedHourStr(prev => (prev === hItem.timeStr ? null : hItem.timeStr))}
                      title={`${hItem.timeStr} : ${hItem.weatherLabel}, ${hItem.temp}°C · Humidité ${hItem.humidity}% · Vent ${hItem.windSpeed} km/h, rafales ${hItem.windGusts} km/h · Provenance : ${hDir.fullLabel} (${hDir.deg}°) · Souffle vers : ${hDir.blowFullLabel}`}
                    >
                      <span className="dlp-hour-time">{hItem.timeStr}</span>
                      {hItem.isCurrentHour && <span className="dlp-hour-now-badge">Actuel</span>}
                      <span className="dlp-hour-icon" aria-hidden="true">
                        {hItem.weatherIcon}
                      </span>
                      <span className="dlp-hour-temp">{hItem.temp}°</span>
                      <span className="dlp-hour-humidity" title="Humidité relative">
                        {hItem.humidity}% HR
                      </span>
                      {(hItem.pop > 0 || (hItem.precipMm ?? 0) > 0) && (
                        <span className="dlp-hour-pop" title={hItem.pop > 0 ? 'Risque de pluie' : 'Cumul de pluie prévu sur 30 min'}>
                          💧{hItem.pop > 0 ? `${hItem.pop}%` : `${hItem.precipMm}mm`}
                        </span>
                      )}
                      <div className="dlp-hour-wind-block">
                        <span className={`dlp-hour-wind is-wind-${hConstSev}`}>{hItem.windSpeed} km/h</span>
                        <span className={`dlp-hour-gust is-wind-${hSev}`}>Raf. {hItem.windGusts}</span>
                        <span className="dlp-hour-dir" title={`Provenance : ${hDir.fullLabel} (${hDir.deg}°) · Souffle vers : ${hDir.blowFullLabel}`}>
                          <span className="dlp-hour-dir-from">{hDir.cardinal}</span>
                          <WindArrowSvg blowDeg={hDir.blowDeg} size={10} />
                          <span className="dlp-hour-dir-to">{hDir.blowCardinal}</span>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

const DlpShowsPanel = memo(function DlpShowsPanel({
  records,
  onJumpToScene,
}: {
  records: PlanningRecord[];
  onJumpToScene?: (sceneKey: string, targetDate: string) => void;
}) {
  const [myProfile] = useMyProfile();
  const [shows, setShows] = useState<DlpShow[]>([]);
  const [parkHours, setParkHours] = useState<DlpParkHours>({ disneyland: '09:30 - 23:00', adventureWorld: '09:30 - 21:00' });
  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [isOffline, setIsOffline] = useState(false);
  const [parkFilter, setParkFilter] = useState<'ALL' | 'Disneyland Park' | 'Disney Adventure World'>('ALL');
  const [tabFilter, setTabFilter] = useState<'ALL' | 'OPERATING' | 'ENDED' | 'RELACHE'>('ALL');
  const [onlyMyShows, setOnlyMyShows] = useState(false);
  const [expandedTeamShows, setExpandedTeamShows] = useState<Set<string>>(() => new Set());
  const toggleShowTeam = (showId: string) => {
    setExpandedTeamShows(prev => {
      const next = new Set(prev);
      if (next.has(showId)) next.delete(showId);
      else next.add(showId);
      return next;
    });
  };
  const [previewTeamDate, setPreviewTeamDate] = useState<string | null>(null);
  const [nowMin, setNowMin] = useState<number>(() => {
    const n = new Date();
    return n.getHours() * 60 + n.getMinutes();
  });
  const lastFetchedAtRef = useRef<number>(0);

  useEffect(() => {
    const iv = setInterval(() => {
      const n = new Date();
      setNowMin(n.getHours() * 60 + n.getMinutes());
    }, 30000);
    return () => clearInterval(iv);
  }, []);

  const loadData = useCallback(async (forceRefresh = false, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const showsData = await fetchDlpShows(forceRefresh);
      setShows(showsData.shows);
      if (showsData.parkHours) setParkHours(showsData.parkHours);
      setLastUpdated(showsData.lastUpdated);
      setIsOffline(showsData.isOffline);
      lastFetchedAtRef.current = Date.now();
      if (forceRefresh && !silent) {
        showToast({ tone: 'success', message: 'Horaires des spectacles actualisés', durationMs: 2200 });
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  // Silent auto-refresh every 10 minutes while visible
  useEffect(() => {
    const TEN_MIN = 10 * 60 * 1000;
    const iv = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadData(true, true);
      }
    }, TEN_MIN);

    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        lastFetchedAtRef.current > 0 &&
        Date.now() - lastFetchedAtRef.current >= TEN_MIN
      ) {
        loadData(true, true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadData]);

  const parkShows = useMemo(
    () => (parkFilter === 'ALL' ? shows : shows.filter(s => s.park === parkFilter)),
    [shows, parkFilter]
  );

  const todayIso = getTodayIso();
  const hasTodayRecords = useMemo(
    () => records.some(r => r.date === todayIso && r.time !== 'OFF'),
    [records, todayIso]
  );
  const nearestImportedDate = useMemo(() => {
    if (records.length === 0) return null;
    const dates = Array.from(new Set(records.filter(r => r.time !== 'OFF').map(r => r.date))).sort();
    if (dates.length === 0) return null;
    return dates.find(d => d >= todayIso) || dates[dates.length - 1];
  }, [records, todayIso]);

  const effectiveTeamDate = hasTodayRecords ? todayIso : previewTeamDate;
  const activeDayByScene = useMemo(() => {
    if (!effectiveTeamDate) return [];
    const map = new Map<string, PlanningRecord[]>();
    for (const r of records) {
      if (r.date !== effectiveTeamDate || r.time === 'OFF' || !r.scene || isTrainingScene(r.scene)) continue;
      const list = map.get(r.scene) || [];
      list.push(r);
      map.set(r.scene, list);
    }
    return Array.from(map.entries());
  }, [records, effectiveTeamDate]);

  const myShowIds = useMemo(() => {
    const ids = new Set<string>();
    if (!myProfile || activeDayByScene.length === 0) return ids;
    for (const show of parkShows) {
      const matched = matchShowToTodayScenes(show, activeDayByScene);
      if (matched?.records.some(r => isSameEmployee(r.employee, myProfile))) {
        ids.add(show.id);
      }
    }
    return ids;
  }, [myProfile, parkShows, activeDayByScene]);
  const myShowsCount = myShowIds.size;

  const operatingCount = parkShows.filter(s => !s.isRelache && !s.isEnded).length;
  const endedCount = parkShows.filter(s => s.isEnded).length;
  const relacheCount = parkShows.filter(s => s.isRelache).length;

  const filteredShows = useMemo(() => {
    const list = parkShows.filter(s => {
      if (onlyMyShows && myShowIds.size > 0 && !myShowIds.has(s.id)) return false;
      if (tabFilter === 'OPERATING' && (s.isRelache || s.isEnded)) return false;
      if (tabFilter === 'ENDED' && !s.isEnded) return false;
      if (tabFilter === 'RELACHE' && !s.isRelache) return false;
      return true;
    });
    const toMin = (t?: string) => {
      if (!t) return 9999;
      const [h, m] = t.split(':').map(Number);
      return Number.isNaN(h) || Number.isNaN(m) ? 9999 : h * 60 + m;
    };
    return [...list].sort((a, b) => {
      const rank = (s: DlpShow) => (s.isRelache ? 2 : s.isEnded ? 1 : 0);
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      if (!a.isRelache && !a.isEnded) {
        const tDiff = toMin(a.nextTime) - toMin(b.nextTime);
        if (tDiff !== 0) return tDiff;
      }
      return a.name.localeCompare(b.name, 'fr');
    });
  }, [parkShows, tabFilter, onlyMyShows, myShowIds]);

  return (
    <div className="dlp-shows-view animate-fade-in" data-testid="panel-dlp-shows">
      {/* Hero Header Card */}
      <div className="dlp-view-card">
        <div className="dlp-view-header-row">
          <ShowsHeaderFireworks />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--amber)',
                flexShrink: 0
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
            </div>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: 'var(--fg)', letterSpacing: '-0.02em' }}>
                Shows
              </h2>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)', display: 'flex', alignItems: 'center', gap: 7, marginTop: 3, flexWrap: 'wrap' }}>
                <span className="ma3-clock-dot" style={{ width: 7, height: 7 }} />
                <span>Màj {lastUpdated || 'en cours…'}</span>
                <span className="dlp-auto-refresh-pill" title="Actualisation automatique toutes les 10 minutes tant que l'onglet est visible">
                  <span className="dlp-auto-refresh-dot" aria-hidden="true" />
                  <span>Auto 10 min</span>
                </span>
                <span style={{ opacity: 0.55 }}>·</span>
                <a
                  href="https://themeparks.wiki"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'inherit', textDecoration: 'underline', textUnderlineOffset: 3, opacity: 0.85 }}
                >
                  ThemeParks Wiki
                </a>
                {isOffline && (
                  <span style={{ color: 'var(--amber)', fontWeight: 700 }}>· Mode secours</span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            className="btn-refresh-dlp"
            onClick={() => loadData(true)}
            disabled={loading}
            title="Forcer le rafraîchissement des horaires"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ animation: loading ? 'spin 1s linear infinite' : 'none' }}
            >
              <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
            </svg>
            <span>{loading ? 'Chargement…' : 'Actualiser'}</span>
          </button>
        </div>

        {/* Park Hours of the Day Bar (clean inline dots) */}
        <div className="dlp-park-hours-bar is-calm">
          <span className="dlp-park-hours-item">
            <span className="dlp-park-dot park-dlp" aria-hidden="true" />
            <span className="dlp-park-hours-name">Disneyland</span>
            <span className="dlp-park-hours-val">{parkHours.disneyland}</span>
          </span>
          <span className="dlp-park-hours-sep" aria-hidden="true">·</span>
          <span className="dlp-park-hours-item">
            <span className="dlp-park-dot park-wds" aria-hidden="true" />
            <span className="dlp-park-hours-name">Adventure World</span>
            <span className="dlp-park-hours-val">{parkHours.adventureWorld}</span>
          </span>
        </div>

        {/* Filtres par parc & statut (compteurs dynamiques) */}
        <div className="dlp-filter-row" style={{ padding: '10px 16px' }}>
          <div className="dlp-pill-group">
            <button
              type="button"
              className={`dlp-filter-pill ${parkFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setParkFilter('ALL')}
            >
              Tous
            </button>
            <button
              type="button"
              className={`dlp-filter-pill ${parkFilter === 'Disneyland Park' ? 'active' : ''}`}
              onClick={() => setParkFilter('Disneyland Park')}
            >
              Disneyland
            </button>
            <button
              type="button"
              className={`dlp-filter-pill ${parkFilter === 'Disney Adventure World' ? 'active' : ''}`}
              onClick={() => setParkFilter('Disney Adventure World')}
            >
              Adventure World
            </button>
          </div>

          <div className="dlp-pill-group">
            {myProfile && myShowsCount > 0 && (
              <button
                type="button"
                className={`dlp-filter-pill dlp-my-shows-pill ${onlyMyShows ? 'active' : ''}`}
                data-testid="dlp-my-shows-filter"
                onClick={() => setOnlyMyShows(prev => !prev)}
                aria-pressed={onlyMyShows}
              >
                ★ Mes shows ({myShowsCount})
              </button>
            )}
            <button
              type="button"
              className={`dlp-filter-pill ${tabFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setTabFilter('ALL')}
            >
              Tous ({parkShows.length})
            </button>
            <button
              type="button"
              className={`dlp-filter-pill ${tabFilter === 'OPERATING' ? 'active' : ''}`}
              onClick={() => setTabFilter('OPERATING')}
            >
              En cours ({operatingCount})
            </button>
            {endedCount > 0 && (
              <button
                type="button"
                className={`dlp-filter-pill ${tabFilter === 'ENDED' ? 'active' : ''}`}
                onClick={() => setTabFilter('ENDED')}
              >
                Terminés ({endedCount})
              </button>
            )}
            <button
              type="button"
              className={`dlp-filter-pill dlp-relache-tab ${tabFilter === 'RELACHE' ? 'active' : ''}`}
              onClick={() => setTabFilter('RELACHE')}
            >
              Relâches ({relacheCount})
            </button>
          </div>
        </div>
      </div>

      {/* Shows List */}
      <div style={{ marginTop: 14 }}>
        {loading && shows.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--fg-muted)' }}>
            <div className="spinner" style={{ margin: '0 auto 14px auto' }} />
            <div style={{ fontSize: 14, fontWeight: 500 }}>
              Interrogation en direct des horaires du jour Disneyland Paris &amp; Disney Adventure World…
            </div>
          </div>
        ) : filteredShows.length === 0 ? (
          <div className="card" style={{ textAlign: 'center', padding: '50px 20px', color: 'var(--fg-muted)' }}>
            Aucun spectacle ne correspond aux critères sélectionnés.
          </div>
        ) : (
          <>
            {records.length > 0 && !hasTodayRecords && nearestImportedDate && (
              <div className="dlp-team-date-notice" role="status" data-testid="dlp-team-date-notice">
                <span className="dlp-team-date-notice-text">
                  {previewTeamDate
                    ? `Équipes affichées : ${formatDateLong(previewTeamDate)}`
                    : 'Planning du jour non importé'}
                </span>
                <button
                  type="button"
                  className="dlp-team-date-btn"
                  onClick={() => setPreviewTeamDate(previewTeamDate ? null : nearestImportedDate)}
                >
                  {previewTeamDate ? 'Masquer' : `Voir l’équipe du ${formatDateShortFr(nearestImportedDate)}`}
                </button>
              </div>
            )}
            <div className="dlp-shows-grid">
            {filteredShows.map(show => {
              const isRelache = show.isRelache;
              const isEnded = !!show.isEnded;
              const countdown = !isRelache && !isEnded && show.nextTime
                ? formatShowCountdown(show.nextTime, nowMin)
                : null;
              const venueMatch = show.name.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
              const showTitle = venueMatch ? venueMatch[1].trim() : show.name;
              const showVenue = venueMatch ? venueMatch[2].trim() : '';
              const matchedTeam = matchShowToTodayScenes(show, activeDayByScene);
              const hasMeInTeam = Boolean(matchedTeam?.records.some(r => isSameEmployee(r.employee, myProfile)));
              return (
                <div
                  key={show.id}
                  className={`dlp-show-card is-calm ${isRelache ? 'is-relache' : isEnded ? 'is-ended' : 'is-operating'}`}
                >
                  <div className="dlp-show-card-header is-calm">
                    <div className="dlp-show-title-col">
                      <span className="dlp-show-name">{showTitle}</span>
                      <div className="dlp-show-meta-line">
                        <span
                          className={`dlp-park-dot ${show.park === 'Disneyland Park' ? 'park-dlp' : 'park-wds'}`}
                          aria-hidden="true"
                        />
                        <span>{show.park === 'Disneyland Park' ? 'Disneyland Park' : 'Adventure World'}</span>
                        {showVenue && (
                          <>
                            <span className="dlp-meta-sep" aria-hidden="true">·</span>
                            <span>{showVenue}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="dlp-show-right-col">
                      {isRelache ? (
                        <span className="dlp-status-pill relache">Relâche</span>
                      ) : isEnded ? (
                        <span className="dlp-status-pill ended">Terminé</span>
                      ) : countdown ? (
                        <span className="dlp-next-countdown" title="Temps avant la prochaine séance">
                          {countdown}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {!isRelache && show.times.length > 0 && (
                    <div className="dlp-showtimes-row is-calm">
                      <div className="dlp-times-pills is-calm">
                        {show.times.map(t => {
                          const isNext = t === show.nextTime;
                          const [th, tm] = t.split(':').map(Number);
                          const isPastTime = !Number.isNaN(th) && !Number.isNaN(tm) && th * 60 + tm < nowMin - 5;
                          return (
                            <span
                              key={t}
                              className={`dlp-time-badge is-calm ${isNext ? 'is-next' : ''} ${isPastTime && !isNext ? 'is-past' : ''}`}
                              title={isNext ? 'Prochaine séance' : isPastTime ? 'Séance passée' : undefined}
                            >
                              {isNext && <span className="dlp-next-star">▶</span>}
                              {t}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {isRelache && (
                    <div className="dlp-relache-note is-calm">
                      {show.relacheReason || 'Aucune séance programmée aujourd’hui (relâche ou fermeture technique).'}
                    </div>
                  )}

                  {matchedTeam && matchedTeam.records.length > 0 && effectiveTeamDate && (() => {
                    const isTeamOpen = expandedTeamShows.has(show.id);
                    return (
                      <div className={`dlp-show-team-section ${isTeamOpen ? 'is-open' : 'is-collapsed'}`}>
                        <div
                          className="dlp-show-team-head is-clickable"
                          role="button"
                          tabIndex={0}
                          aria-expanded={isTeamOpen}
                          onClick={() => toggleShowTeam(show.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              toggleShowTeam(show.id);
                            }
                          }}
                        >
                          <span className="dlp-show-team-title">
                            {hasMeInTeam && <span className="dlp-show-team-star" aria-hidden="true">★ </span>}
                            {hasTodayRecords ? 'Équipe du jour' : `Équipe du ${formatDateShortFr(effectiveTeamDate)}`} · {matchedTeam.records.length}
                          </span>
                          <span className="dlp-show-team-head-actions">
                            {isTeamOpen && onJumpToScene && (
                              <button
                                type="button"
                                className="dlp-show-team-jump"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onJumpToScene(matchedTeam.primarySceneKey, effectiveTeamDate);
                                }}
                              >
                                Vue globale →
                              </button>
                            )}
                            <span className="dlp-show-team-toggle-pill" aria-hidden="true">
                              {isTeamOpen ? 'Masquer ▴' : 'Afficher l’équipe ▾'}
                            </span>
                          </span>
                        </div>
                        <div className={`accordion-collapse ${isTeamOpen ? 'is-open' : ''}`} aria-hidden={!isTeamOpen}>
                          <div className="accordion-collapse-inner">
                            <div className="dlp-show-team-chips">
                              {matchedTeam.records.map(r => {
                                const dispTime = getDisplayedSceneTime(r);
                                const { last, first } = splitPrettyName(prettyName(r.employee));
                                const cleanedRole = r.role ? cleanRoleLabel(r.role) : '';
                                const showRole = Boolean(cleanedRole && cleanedRole.toLowerCase() !== 'tech');
                                const isMe = isSameEmployee(r.employee, myProfile);
                                return (
                                  <span
                                    key={`${r.employee}-${dispTime}-${r.scene}`}
                                    className={`dlp-show-tech-chip ${isMe ? 'is-me' : ''}`}
                                    title={showRole ? `${last} ${first} · ${cleanedRole} · ${dispTime}` : `${last} ${first} · ${dispTime}`}
                                  >
                                    {isMe && <span className="dlp-show-team-star" aria-hidden="true">★</span>}
                                    <strong>{last}</strong>
                                    {first ? ` ${first}` : ''}
                                    {showRole && <span className="dlp-show-tech-role">{cleanedRole}</span>}
                                    <span className="dlp-show-tech-time">{dispTime}</span>
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              );
            })}
            </div>
          </>
        )}
      </div>
    </div>
  );
});




// STANDBY CONFIG & TÉLÉCOMMANDE À DISTANCE (via app-status.json sur GitHub)
export interface StandbyConfig {
  standby: boolean;
  title?: string;
  message?: string;
  reactivationNotice?: string;
}

const DEFAULT_STANDBY_CONFIG: StandbyConfig = {
  standby: true,
  title: "Mauvais format de planning",
  message: "Les plannings récemment exportés par le management ne sont actuellement pas au bon format pour l'analyseur automatique. L'application est mise en veille temporaire le temps de rétablir la compatibilité.",
  reactivationNotice: "Dès que le format d'export sera opérationnel, l'application sera réactivée sur ce même lien sans aucune action requise de votre part."
};

function ToastHost() {
  const toasts = useToasts();
  if (toasts.length === 0) return null;
  return (
    <div className="toast-host" aria-live="polite" aria-atomic="true">
      {toasts.map(t => (
        <div key={t.id} className={`toast-item is-${t.tone}`} role="status">
          <span className="toast-dot" aria-hidden="true" />
          <span className="toast-message">{t.message}</span>
          {t.actionLabel && t.onAction && (
            <button
              type="button"
              className="toast-action-btn"
              onClick={() => {
                t.onAction?.();
                dismissToast(t.id);
              }}
            >
              {t.actionLabel}
            </button>
          )}
          <button
            type="button"
            className="toast-close-btn"
            aria-label="Fermer la notification"
            onClick={() => dismissToast(t.id)}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

function ReadabilityPanel({
  prefs,
  onUpdate,
  onReset,
  theme,
  onSetTheme,
  onClose,
}: {
  prefs: ReadabilityPrefs;
  onUpdate: (patch: Partial<ReadabilityPrefs>) => void;
  onReset: () => void;
  theme: Theme;
  onSetTheme: (t: Theme) => void;
  onClose: () => void;
}) {
  useEscapeKey(true, onClose);
  useHistoryBack(true, onClose);

  const themeBeforeFieldRef = useRef<Theme | null>(null);
  const scalePct = Math.round(prefs.scale * 100);
  const isDefault = isDefaultReadability(prefs) && theme === 'dark';

  const densities: Array<{ id: UiDensity; label: string }> = [
    { id: 'compact', label: 'Compact' },
    { id: 'normal', label: 'Moyen' },
    { id: 'relaxed', label: 'Aéré' },
  ];

  const presets: Array<{
    id: string;
    label: string;
    prefs: ReadabilityPrefs;
    theme?: Theme;
  }> = [
    {
      id: 'compact',
      label: 'Compact',
      prefs: { scale: 1, density: 'compact', highContrast: false, largeTimes: false },
    },
    {
      id: 'medium',
      label: 'Moyen',
      prefs: { scale: 1.05, density: 'normal', highContrast: false, largeTimes: false },
    },
    {
      id: 'large',
      label: 'Grand',
      prefs: { scale: 1.2, density: 'relaxed', highContrast: false, largeTimes: true },
    },
    {
      id: 'field',
      label: 'Terrain ☀️',
      prefs: { scale: 1.15, density: 'relaxed', highContrast: true, largeTimes: true },
      theme: 'light',
    },
  ];

  const isPresetActive = (p: (typeof presets)[number]) =>
    Math.abs(prefs.scale - p.prefs.scale) < 0.001 &&
    prefs.density === p.prefs.density &&
    prefs.highContrast === p.prefs.highContrast &&
    prefs.largeTimes === p.prefs.largeTimes &&
    (!p.theme || theme === p.theme);

  return (
    <div
      className="readability-backdrop"
      data-testid="readability-overlay"
      onClick={onClose}
    >
      <div
        className="readability-panel animate-fade-in"
        role="dialog"
        aria-modal="true"
        aria-label="Réglages de lisibilité"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="readability-head">
          <div className="readability-title">
            <IconEye />
            <span>Lisibilité</span>
          </div>
          <div className="readability-head-actions">
            {!isDefault && (
              <button
                type="button"
                className="readability-reset-btn"
                onClick={() => {
                  themeBeforeFieldRef.current = null;
                  onReset();
                }}
                title="Réinitialiser les réglages de lisibilité"
              >
                ↺ Réinit.
              </button>
            )}
            <button
              type="button"
              className="readability-close-btn"
              onClick={onClose}
              aria-label="Fermer le panneau de lisibilité"
            >
              ✕
            </button>
          </div>
        </div>

        {/* 0. Profils rapides en 1 tap */}
        <div className="readability-section">
          <span className="readability-label">Profils rapides</span>
          <div className="readability-presets" role="group" aria-label="Profils rapides de lisibilité">
            {presets.map((p) => {
              const active = isPresetActive(p);
              return (
                <button
                  key={p.id}
                  type="button"
                  className={active ? 'active' : ''}
                  aria-pressed={active}
                  onClick={() => {
                    onUpdate(p.prefs);
                    if (p.id === 'field') {
                      if (themeBeforeFieldRef.current === null) {
                        themeBeforeFieldRef.current = theme;
                      }
                      onSetTheme('light');
                    } else if (themeBeforeFieldRef.current !== null) {
                      onSetTheme(themeBeforeFieldRef.current);
                      themeBeforeFieldRef.current = null;
                    }
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 1. Taille du texte */}
        <div className="readability-section">
          <div className="readability-section-row">
            <span className="readability-label">Taille du texte</span>
            <span className="readability-pct-badge" data-testid="readability-scale-val">{scalePct}%</span>
          </div>
          <div className="readability-scale-controls">
            <button
              type="button"
              className="readability-step-btn"
              aria-label="Réduire la taille du texte"
              disabled={prefs.scale <= 0.85}
              onClick={() => onUpdate({ scale: prefs.scale - 0.05 })}
            >
              A−
            </button>
            <input
              type="range"
              className="readability-slider"
              min={85}
              max={130}
              step={5}
              value={scalePct}
              aria-label="Pourcentage de taille du texte"
              onChange={(e) => onUpdate({ scale: Number(e.target.value) / 100 })}
            />
            <button
              type="button"
              className="readability-step-btn"
              aria-label="Agrandir la taille du texte"
              disabled={prefs.scale >= 1.3}
              onClick={() => onUpdate({ scale: prefs.scale + 0.05 })}
            >
              A+
            </button>
          </div>
        </div>

        {/* 2. Densité d'affichage */}
        <div className="readability-section">
          <span className="readability-label">Densité</span>
          <div className="readability-seg" role="group" aria-label="Densité d'affichage">
            {densities.map((d) => (
              <button
                key={d.id}
                type="button"
                className={prefs.density === d.id ? 'active' : ''}
                aria-pressed={prefs.density === d.id}
                onClick={() => onUpdate({ density: d.id })}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>

        {/* 3. Confort visuel */}
        <div className="readability-section">
          <span className="readability-label">Confort visuel</span>
          <div className="readability-toggles">
            <button
              type="button"
              role="switch"
              aria-checked={prefs.highContrast}
              className={`readability-toggle-row ${prefs.highContrast ? 'is-on' : ''}`}
              onClick={() => onUpdate({ highContrast: !prefs.highContrast })}
            >
              <div className="readability-toggle-text">
                <strong>Contraste renforcé</strong>
                <span>Texte plus franc et bordures nettes</span>
              </div>
              <span className="readability-switch" aria-hidden="true">
                <span className="readability-switch-thumb" />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={prefs.largeTimes}
              className={`readability-toggle-row ${prefs.largeTimes ? 'is-on' : ''}`}
              onClick={() => onUpdate({ largeTimes: !prefs.largeTimes })}
            >
              <div className="readability-toggle-text">
                <strong>Horaires agrandis</strong>
                <span>Met en avant les créneaux &amp; séances</span>
              </div>
              <span className="readability-switch" aria-hidden="true">
                <span className="readability-switch-thumb" />
              </span>
            </button>
          </div>
        </div>

        {/* 4. Thème */}
        <div className="readability-section">
          <span className="readability-label">Thème</span>
          <div className="readability-seg" role="group" aria-label="Thème de l'application">
            <button
              type="button"
              className={theme === 'dark' ? 'active' : ''}
              aria-pressed={theme === 'dark'}
              onClick={() => {
                themeBeforeFieldRef.current = null;
                onSetTheme('dark');
              }}
            >
              <IconMoon /> Sombre
            </button>
            <button
              type="button"
              className={theme === 'light' ? 'active' : ''}
              aria-pressed={theme === 'light'}
              onClick={() => {
                themeBeforeFieldRef.current = null;
                onSetTheme('light');
              }}
            >
              <IconSun /> Clair
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function IosShareGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: '-2px', margin: '0 2px' }} aria-hidden="true">
      <path d="M12 3v12" />
      <path d="m7 8 5-5 5 5" />
      <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
    </svg>
  );
}

function PwaInstallPopup({
  hasNativePrompt,
  onInstall,
  onClose,
  onLater,
  onDismissForever,
}: {
  hasNativePrompt: boolean;
  onInstall: () => void;
  onClose: () => void;
  onLater: () => void;
  onDismissForever: () => void;
}) {
  useEscapeKey(true, onClose);
  const { platform, deviceLabel } = useMemo(() => detectInstallPlatform(), []);

  return (
    <div className="pwa-install-banner pwa-install-popup animate-slide-up" role="dialog" aria-label="Installer SFX Planner">
      <div className="pwa-banner-content">
        <img src={`${import.meta.env.BASE_URL}apple-touch-icon.png?v=5`} alt="SFX Planner" className="pwa-banner-icon" />
        <div className="pwa-banner-text">
          <div className="pwa-popup-title-row">
            <span className="pwa-banner-title">Installer SFX Planner</span>
            <span className="pwa-platform-pill">{deviceLabel}</span>
          </div>
          <div className="pwa-banner-sub">
            {hasNativePrompt
              ? 'Accès direct en plein écran depuis votre écran d’accueil, sans barre de navigateur.'
              : platform === 'mac-safari'
                ? 'Gardez SFX Planner dans le Dock comme une vraie app.'
                : 'Ajoutez SFX Planner pour y accéder en 1 tap.'}
          </div>
        </div>
        <button
          type="button"
          className="pwa-popup-x"
          onClick={onClose}
          aria-label="Fermer"
        >
          ✕
        </button>
      </div>

      {!hasNativePrompt && (
        <ol className="pwa-steps-list">
          {platform === 'ios-safari' && (
            <>
              <li className="pwa-step-item">
                <span className="pwa-step-num">1</span>
                <span>Touchez le bouton <strong>Partager</strong> <IosShareGlyph /> en bas de Safari</span>
              </li>
              <li className="pwa-step-item">
                <span className="pwa-step-num">2</span>
                <span>Choisissez <strong>« Sur l’écran d’accueil »</strong> puis <strong>Ajouter</strong></span>
              </li>
            </>
          )}
          {platform === 'ios-other' && (
            <>
              <li className="pwa-step-item">
                <span className="pwa-step-num">1</span>
                <span>Ouvrez ce lien dans <strong>Safari</strong> (ou touchez <strong>Partager</strong> <IosShareGlyph />)</span>
              </li>
              <li className="pwa-step-item">
                <span className="pwa-step-num">2</span>
                <span>Sélectionnez <strong>« Sur l’écran d’accueil »</strong> puis <strong>Ajouter</strong></span>
              </li>
            </>
          )}
          {platform === 'android' && (
            <>
              <li className="pwa-step-item">
                <span className="pwa-step-num">1</span>
                <span>Touchez le menu <strong>⋮</strong> en haut à droite du navigateur</span>
              </li>
              <li className="pwa-step-item">
                <span className="pwa-step-num">2</span>
                <span>Sélectionnez <strong>« Installer l’application »</strong> ou <strong>« Ajouter à l’écran d’accueil »</strong></span>
              </li>
            </>
          )}
          {platform === 'mac-safari' && (
            <>
              <li className="pwa-step-item">
                <span className="pwa-step-num">1</span>
                <span>Cliquez sur <strong>Fichier</strong> dans la barre de menu (ou <strong>Partager</strong> <IosShareGlyph />)</span>
              </li>
              <li className="pwa-step-item">
                <span className="pwa-step-num">2</span>
                <span>Choisissez <strong>« Ajouter au Dock »</strong></span>
              </li>
            </>
          )}
          {(platform === 'mac-other' || platform === 'windows') && (
            <>
              <li className="pwa-step-item">
                <span className="pwa-step-num">1</span>
                <span>Cliquez sur l’icône <strong>⊕ Installer</strong> à droite de la barre d’adresse</span>
              </li>
              <li className="pwa-step-item">
                <span className="pwa-step-num">2</span>
                <span>Ou ouvrez le menu <strong>⋮</strong> → <strong>« Installer SFX Planner »</strong></span>
              </li>
            </>
          )}
        </ol>
      )}

      <div className="pwa-banner-actions pwa-popup-actions">
        <button type="button" className="pwa-btn-forever" onClick={onDismissForever}>
          Ne plus afficher
        </button>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="pwa-btn-cancel" onClick={onLater}>
            Plus tard
          </button>
          {hasNativePrompt ? (
            <button type="button" className="pwa-btn-install" onClick={onInstall}>
              Installer
            </button>
          ) : (
            <button type="button" className="pwa-btn-install" onClick={onLater}>
              Compris
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function App() {

  const [standbyConfig, setStandbyConfig] = useState<StandbyConfig>(() => {
    try {
      const cached = localStorage.getItem('sfx_standby_config');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (typeof parsed.standby === 'boolean') return parsed;
      }
    } catch { }
    return DEFAULT_STANDBY_CONFIG;
  });

  const [adminBypass, setAdminBypass] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sfx_admin_bypass') === 'true';
    } catch {
      return false;
    }
  });

  const toggleAdminBypass = useCallback((newVal: boolean) => {
    setAdminBypass(newVal);
    try {
      if (newVal) {
        localStorage.setItem('sfx_admin_bypass', 'true');
      } else {
        localStorage.removeItem('sfx_admin_bypass');
      }
    } catch { }
  }, []);

  // Synchronisation distante du statut de veille (télécommande via GitHub app-status.json)
  useEffect(() => {
    let isMounted = true;
    async function checkRemoteStatus() {
      const timestamp = Date.now();
      // 1. Dépôt distant GitHub raw (effet immédiat dès le commit sur GitHub)
      const rawUrl = `https://raw.githubusercontent.com/STITCH626USER/sfx-planner/main/app-status.json?_t=${timestamp}`;
      // 2. Fichier local déployé sur GitHub Pages
      const localUrl = `./app-status.json?_t=${timestamp}`;

      for (const url of [rawUrl, localUrl]) {
        try {
          const resp = await fetch(url, { cache: 'no-store' });
          if (resp.ok) {
            const rawText = await resp.text();
            // Tolérance automatique pour les claviers mobiles (True / False avec majuscule, ou guillemets)
            const sanitized = rawText
              .replace(/:\s*True\b/gi, ': true')
              .replace(/:\s*False\b/gi, ': false');
            const data = JSON.parse(sanitized);
            if (isMounted && typeof data === 'object' && data !== null) {
              const standbyBool = typeof data.standby === 'boolean'
                ? data.standby
                : String(data.standby).trim().toLowerCase() === 'true';
              const cleanConfig: StandbyConfig = {
                ...data,
                standby: standbyBool
              };
              setStandbyConfig(cleanConfig);
              try {
                localStorage.setItem('sfx_standby_config', JSON.stringify(cleanConfig));
              } catch { }
              return;
            }
          }
        } catch {
          // Continuer avec l'URL suivante en cas d'échec
        }
      }
    }

    checkRemoteStatus();
    return () => {
      isMounted = false;
    };
  }, []);

  const [tab, setTab] = useState<Tab>('daily');
  const [showSourcesDrawer, setShowSourcesDrawer] = useState(false);

  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem('sfx_theme') as Theme | null;
      if (saved === 'dark' || saved === 'light') return saved;
    } catch { }
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return 'dark';
  });

  const [records, setRecords] = useState<PlanningRecord[]>(() => {
    try {
      const saved = localStorage.getItem('sfx_records');
      return saved ? repairCrossYearRecords(JSON.parse(saved)) : [];
    } catch { return []; }
  });

  useEffect(() => {
    document.documentElement.removeAttribute('data-comfort');
    try { localStorage.removeItem('sfx_comfort_mode'); } catch { }
  }, []);
  const [sources, setSources] = useState<SourceFile[]>(() => {
    try {
      const saved = localStorage.getItem('sfx_sources');
      return saved ? JSON.parse(saved) : [];
    } catch { return []; }
  });

  useEffect(() => {
    try {
      if (records.length > 0) {
        localStorage.setItem('sfx_records', JSON.stringify(records));
      } else {
        localStorage.removeItem('sfx_records');
      }
      if (sources.length > 0) {
        localStorage.setItem('sfx_sources', JSON.stringify(sources));
      } else {
        localStorage.removeItem('sfx_sources');
      }
    } catch (e) {
      console.warn('LocalStorage save failed', e);
    }
  }, [records, sources]);

  const [loading, setLoading] = useState(false);
  const [fireworkTrigger, setFireworkTrigger] = useState(0);
  const [finaleTrigger, setFinaleTrigger] = useState(0);
  const [pyroPhase, setPyroPhase] = useState<'idle' | 'rumble' | 'wrecked' | 'restoring'>('idle');
  const [pyroFlash, setPyroFlash] = useState(false);
  const fireworksTapCountRef = useRef(0);
  const fireworksResetTimerRef = useRef<number | null>(null);
  const wreckedElsRef = useRef<HTMLElement[]>([]);
  const pyroTimersRef = useRef<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<'safari' | null>(null);
  const [drag, setDrag] = useState(false);
  const landingDragDepthRef = useRef(0);
  const [dailyDate, setDailyDate] = useState<string>('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetIncludePrefs, setResetIncludePrefs] = useState(false);
  const [showLegalMentions, setShowLegalMentions] = useState(false);
  const [showBugModal, setShowBugModal] = useState(false);
  const [previousTab, setPreviousTab] = useState<Tab>('daily');
  const [jumpSceneReq, setJumpSceneReq] = useState<{ scene: string; seq: number } | null>(null);
  const [homeSeq, setHomeSeq] = useState(0);
  const [readability, updateReadability, resetReadability] = useReadability();
  const [showReadability, setShowReadability] = useState(false);
  const [homeWeather, setHomeWeather] = useState<DailyWeatherSummary | null>(null);

  useEffect(() => {
    let active = true;
    const loadHomeWeather = () => {
      if (document.hidden) return;
      fetchDlpWeather(false)
        .then(data => {
          if (active) setHomeWeather(data);
        })
        .catch(() => {});
    };
    loadHomeWeather();
    document.addEventListener('visibilitychange', loadHomeWeather);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', loadHomeWeather);
    };
  }, []);

  const homeWindAlert = useMemo(() => getDailyWindPeakAlert(homeWeather), [homeWeather]);
  const openWeatherPanel = useCallback(() => {
    setTab(curr => {
      if (curr === 'recherche' || curr === 'daily') setPreviousTab(curr);
      return 'weather';
    });
  }, []);

  const clearPyroTimers = useCallback(() => {
    for (const id of pyroTimersRef.current) {
      window.clearTimeout(id);
    }
    pyroTimersRef.current = [];
    if (fireworksResetTimerRef.current !== null) {
      window.clearTimeout(fireworksResetTimerRef.current);
      fireworksResetTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearPyroTimers();
  }, [clearPyroTimers]);

  const handleFireworksLaunch = useCallback(() => {
    setFireworkTrigger(t => t + 1);
    if (pyroPhase === 'wrecked' || pyroPhase === 'restoring') return;

    if (fireworksResetTimerRef.current !== null) {
      window.clearTimeout(fireworksResetTimerRef.current);
    }
    const count = fireworksTapCountRef.current + 1;
    fireworksTapCountRef.current = count;
    fireworksResetTimerRef.current = window.setTimeout(() => {
      fireworksTapCountRef.current = 0;
      fireworksResetTimerRef.current = null;
    }, 5000);

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    if (count >= 15) {
      clearPyroTimers();
      fireworksTapCountRef.current = 0;
      setFinaleTrigger(t => t + 1);
      setPyroFlash(true);
      const flashTid = window.setTimeout(() => setPyroFlash(false), 560);
      pyroTimersRef.current.push(flashTid);

      const root = document.querySelector<HTMLElement>('[data-testid="app-root"]');
      const selector = [
        'header',
        '.landing-split-eyebrow',
        '.landing-split-h1',
        '.landing-split-lead',
        '.landing-split-checks',
        '.landing-drop-frame',
        '.apple-legal-notice',
        '.home-wind-alert-wrap',
        '.sidebar-sources-block',
        '.sidebar-nav-block',
        '.sidebar-scenes-panel',
        '.sidebar-footer-meta',
        '.main-date-bar',
        '.date-picker-wrapper',
        '.modern-daily-header',
        '.modern-daily-timeline',
        '.modern-scene-card',
        '.search-wrap',
        '.employee-hero-card',
        '.employee-view-toggle-bar',
        '.dlp-view-header-row',
        '.dlp-weather-hero',
        '.dlp-sparkline-box',
        '.dlp-weather-scroll-container',
        '.dlp-park-hours-bar',
        '.dlp-filter-row',
        '.dlp-show-card',
        '.card',
        '.app-footer-notice',
      ].join(', ');

      const targets: HTMLElement[] = [];
      if (root) {
        const candidates = Array.from(root.querySelectorAll<HTMLElement>(selector));
        const seenSet = new Set(candidates);
        const vh = window.innerHeight;
        const maxScatterX = window.innerWidth < 640 ? 110 : 180;
        for (const el of candidates) {
          if (el.closest('.pyro-wreck-overlay') || el.closest('.pyro-shockwave-flash')) continue;
          let hasMatchedAncestor = false;
          let parent = el.parentElement;
          while (parent && parent !== root) {
            if (seenSet.has(parent)) {
              hasMatchedAncestor = true;
              break;
            }
            parent = parent.parentElement;
          }
          if (hasMatchedAncestor) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.bottom < -40 || rect.top > vh + 220) continue;

          const floorY = Math.max(
            180,
            Math.min(
              Math.round(vh * 0.92),
              Math.round(vh - rect.top - Math.min(rect.height, 140) * 0.52 + (Math.random() - 0.35) * 90)
            )
          );
          const randX = Math.round((Math.random() - 0.5) * maxScatterX);
          const sign = Math.random() < 0.5 ? -1 : 1;
          const randRot = Math.round(sign * (15 + Math.random() * 34));
          const randDelay = Math.round(Math.random() * 240);

          el.style.setProperty('--wreck-x', `${randX}px`);
          el.style.setProperty('--wreck-y', `${floorY}px`);
          el.style.setProperty('--wreck-rot', `${randRot}deg`);
          el.style.setProperty('--wreck-delay', `${randDelay}ms`);
          el.classList.remove('pyro-restoring-el');
          el.classList.add('pyro-wrecked-el');
          targets.push(el);
        }
      }
      wreckedElsRef.current = targets;
      setPyroPhase('wrecked');
    }
  }, [pyroPhase, clearPyroTimers]);

  const handleRepairPyro = useCallback(() => {
    clearPyroTimers();
    fireworksTapCountRef.current = 0;
    const els = wreckedElsRef.current;
    for (const el of els) {
      el.classList.remove('pyro-wrecked-el');
      el.classList.add('pyro-restoring-el');
    }
    setPyroPhase('restoring');
    const tid = window.setTimeout(() => {
      for (const el of els) {
        el.classList.remove('pyro-restoring-el');
        el.style.removeProperty('--wreck-x');
        el.style.removeProperty('--wreck-y');
        el.style.removeProperty('--wreck-rot');
        el.style.removeProperty('--wreck-delay');
      }
      wreckedElsRef.current = [];
      fireworksTapCountRef.current = 0;
      setPyroPhase('idle');
    }, 660);
    pyroTimersRef.current.push(tid);
  }, [clearPyroTimers]);

  useEscapeKey(pyroPhase === 'wrecked', handleRepairPyro);

  const sidebarDailyScenes = useMemo(() => {
    if (!dailyDate) return [];
    const groups = new Map<string, number>();
    for (const r of records) {
      if (r.date !== dailyDate || r.time === 'OFF') continue;
      const gName = isTrainingScene(r.scene) ? 'Formations' : cleanSceneName(r.scene);
      groups.set(gName, (groups.get(gName) || 0) + 1);
    }
    return Array.from(groups.entries())
      .sort((a, b) => {
        const aFO = isTrainingScene(a[0]);
        const bFO = isTrainingScene(b[0]);
        if (aFO && !bFO) return 1;
        if (!aFO && bFO) return -1;
        const diff = b[1] - a[1];
        if (diff !== 0) return diff;
        return a[0].localeCompare(b[0], 'fr');
      })
      .map(([scene, count]) => ({
        scene,
        displayName: formatDisplaySceneName(scene),
        accent: getSceneColor(cleanSceneName(scene)).accent,
        count,
      }));
  }, [records, dailyDate]);

  useEscapeKey(showResetConfirm, () => setShowResetConfirm(false));

  // Silent idle prefetch for lazy chunks (Map, Calendar, PDF) on normal connections
  useEffect(() => {
    const conn = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') {
      return;
    }
    const prefetch = () => {
      if (document.hidden) return;
      void import('./SceneMapModal').catch(() => {});
      void import('./EmployeeCalendarView').catch(() => {});
      void import('./lib/exportPdf').catch(() => {});
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(prefetch, { timeout: 4500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(prefetch, 3000);
    return () => window.clearTimeout(timer);
  }, []);
  useEscapeKey(showLegalMentions, () => setShowLegalMentions(false));
  useHistoryBack(showResetConfirm, () => setShowResetConfirm(false));
  useHistoryBack(showLegalMentions, () => setShowLegalMentions(false));
  useHistoryBack(showBugModal, () => setShowBugModal(false));
  useHistoryBack(tab === 'shows' || tab === 'weather', () => setTab(previousTab || 'daily'));

  // PWA Installation state and hooks (adaptive iPhone / Android / Mac / Windows)
  const [pwaPrompt, setPwaPrompt] = useState<any>(null);
  const [alreadyInstalled, setAlreadyInstalled] = useState<boolean>(() => isInstalledPwa());
  const [showPwaBanner, setShowPwaBanner] = useState(false);

  useEffect(() => {
    // Keep the address bar perfectly clean without any query params
    if (window.location.search) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (isRunningStandalone()) {
      setAlreadyInstalled(true);
      return;
    }

    const handleInstallPrompt = (e: any) => {
      e.preventDefault();
      clearPwaInstalled();
      setAlreadyInstalled(false);
      setPwaPrompt(e);
    };

    const handleAppInstalled = () => {
      markPwaInstalled();
      setAlreadyInstalled(true);
      setPwaPrompt(null);
      setShowPwaBanner(false);
      showToast({ tone: 'success', message: 'SFX Planner est installé !' });
    };

    window.addEventListener('beforeinstallprompt', handleInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    let autoTimer: number | undefined;
    if (!isInstalledPwa() && !isPwaPromptSnoozed() && !(standbyConfig.standby && !adminBypass)) {
      autoTimer = window.setTimeout(() => {
        if (!isInstalledPwa() && !isPwaPromptSnoozed()) {
          setShowPwaBanner(true);
        }
      }, 2500);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      if (autoTimer !== undefined) window.clearTimeout(autoTimer);
    };
  }, [standbyConfig.standby, adminBypass]);

  const handleInstallClick = () => {
    if (pwaPrompt) {
      pwaPrompt.prompt();
      pwaPrompt.userChoice.then((choice: any) => {
        if (choice.outcome === 'accepted') {
          markPwaInstalled();
          setAlreadyInstalled(true);
        }
        setPwaPrompt(null);
        setShowPwaBanner(false);
      });
    }
  };

  const handlePwaLater = () => {
    snoozePwaPrompt(2);
    setShowPwaBanner(false);
  };

  const handlePwaDismissForever = () => {
    dismissPwaPromptForever();
    setShowPwaBanner(false);
  };



  useEffect(() => {
    try {
      localStorage.setItem('sfx_theme', theme);
    } catch { }
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.className = theme;
    document.body.className = theme;

    // CORRECTION MAJEURE : On force la couleur de fond du site
    // car votre fichier index.css bloque probablement le fond global.
    if (theme === 'light') {
      document.body.style.backgroundColor = '#f1f5f9';
      document.body.style.color = '#0f172a';
    } else {
      document.body.style.backgroundColor = '#0b0f19';
      document.body.style.color = '#f1f5f9';
    }
  }, [theme]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => {
      // Only react dynamically if the user hasn't explicitly set a custom theme in localStorage
      const saved = localStorage.getItem('sfx_theme');
      if (!saved) {
        setTheme(e.matches ? 'dark' : 'light');
      }
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  const handleFiles = useCallback(async (files: FileList | File[]) => {
    setError(null);
    const all = Array.from(files);
    const list = all.filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (list.length === 0) {
      setError(all.length > 0
        ? 'Le fichier sélectionné n’est pas un PDF. Sur iPhone, ouvrez Fichiers et choisissez un PDF.'
        : 'Aucun PDF détecté.');
      return;
    }
    const ignored = all.length - list.length;
    setLoading(true);
    try {
      const newRecs: PlanningRecord[] = [];
      const newSrcs: SourceFile[] = [];
      const existingFiles = new Set(sources.map(s => s.name));
      let duplicateCount = 0;
      for (const f of list) {
        if (existingFiles.has(f.name)) {
          duplicateCount++;
          continue;
        }
        const r = await parsePdfFile(f);
        newRecs.push(...r.records);
        newSrcs.push({
          name: r.sourceFile,
          pageCount: r.pageCount,
          recordCount: r.records.length,
          weekLabels: r.weekLabels,
        });
      }
      if (newSrcs.length > 0) {
        setRecords(prev => [...prev, ...newRecs]);
        setSources(prev => [...prev, ...newSrcs]);
        setFireworkTrigger(t => t + 1);
        const todayIso = getTodayIso();
        if (newRecs.some(r => r.date === todayIso)) {
          setDailyDate(todayIso);
        }
        const dupNote = duplicateCount > 0 ? ` · ${duplicateCount} doublon${duplicateCount > 1 ? 's' : ''} ignoré${duplicateCount > 1 ? 's' : ''}` : '';
        showToast({
          tone: 'success',
          message: `${newSrcs.length} planning${newSrcs.length > 1 ? 's' : ''} importé${newSrcs.length > 1 ? 's' : ''} (${newRecs.length} créneaux)${dupNote}`,
        });
      } else if (duplicateCount > 0) {
        showToast({
          tone: 'warn',
          message: duplicateCount > 1 ? 'Ces plannings sont déjà importés.' : 'Ce planning est déjà importé.',
        });
      }
      if (ignored > 0) {
        setError(`${ignored} fichier(s) non-PDF ignoré(s).`);
      }
    } catch (e: unknown) {
      console.error(e);
      const raw = e instanceof Error ? e.message : String(e ?? 'inconnue');
      const isChunkError = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(raw);
      if (isChunkError) {
        let shouldReload = false;
        try {
          const last = Number(sessionStorage.getItem('sfx_chunk_reload_ts') || '0');
          if (Date.now() - last > 10000) {
            sessionStorage.setItem('sfx_chunk_reload_ts', String(Date.now()));
            shouldReload = true;
          }
        } catch {
          shouldReload = false;
        }
        if (shouldReload) {
          window.location.reload();
          return;
        }
        setError('Nouvelle version disponible : actualisez la page pour importer le PDF.');
        setErrorHint(null);
        return;
      }
      const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
      const isIOS = /iPad|iPhone|iPod/.test(ua);
      const inApp = /WhatsApp|Instagram|FBAN|FBAV|FB_IAB|FBIOS|Line\/|Snapchat|Twitter|TikTok|GSA\/|OutlookMobile/i.test(ua)
        || (isIOS && !/Safari\//.test(ua));
      if (inApp) {
        setError(
          'Cette page est ouverte dans une app qui limite la lecture des PDF. Ouvre le lien dans Safari pour importer ton planning. Détail : ' + raw,
        );
        setErrorHint('safari');
      } else if (isIOS) {
        setError(
          'Impossible de lire ce PDF sur cet iPhone. Essaie de l’ouvrir d’abord dans l’app Fichiers puis « Partager → SFX Planner », ou ouvre la page depuis Safari. Détail : ' + raw,
        );
        setErrorHint('safari');
      } else {
        setError('Erreur lors de la lecture du PDF : ' + raw);
        setErrorHint(null);
      }
    } finally {
      setLoading(false);
    }
  }, [sources]);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    landingDragDepthRef.current = 0;
    setDrag(false);
    if (e.dataTransfer?.files?.length) {
      handleFiles(e.dataTransfer.files);
    }
  }, [handleFiles]);

  const removeSource = useCallback((name: string) => {
    const removedSrc = sources.find(s => s.name === name);
    const removedRecs = records.filter(r => r.sourceFile === name);
    setRecords(prev => prev.filter(r => r.sourceFile !== name));
    setSources(prev => prev.filter(s => s.name !== name));
    if (removedSrc) {
      showToast({
        tone: 'info',
        message: `Semaine ${shortName(name)} retirée`,
        actionLabel: 'Annuler',
        onAction: () => {
          setSources(prev => (prev.some(s => s.name === name) ? prev : [...prev, removedSrc]));
          setRecords(prev => [...prev, ...removedRecs]);
          showToast({ tone: 'success', message: `Semaine ${shortName(name)} restaurée`, durationMs: 2400 });
        },
      });
    }
  }, [sources, records]);

  const resetAll = useCallback((includePrefs = false) => {
    try {
      localStorage.removeItem('sfx_records');
      localStorage.removeItem('sfx_sources');
    } catch { }
    setRecords([]);
    setSources([]);
    setDailyDate('');
    setTab('daily');
    setPreviousTab('daily');
    setShowSourcesDrawer(false);
    setError(null);
    setErrorHint(null);
    setJumpSceneReq(null);
    if (fileRef.current) fileRef.current.value = '';
    if (includePrefs) {
      resetReadability();
      setTheme('dark');
      setMyProfileGlobal(null);
      try {
        [
          'sfx_compare_squad_v1',
          'sfx_indiv_view',
          'sfx_timeline_collapsed',
          'sfx_dlp_weather_collapsed',
          'sfx_pwa_snooze_until',
          'sfx_pwa_snooze_until_v2',
          'sfx_pwa_installed',
          'sfx_pwa_dismissed',
        ].forEach(k => localStorage.removeItem(k));
      } catch { }
    }
    showToast({
      tone: 'info',
      message: includePrefs ? 'Application et réglages réinitialisés' : 'Plannings effacés',
      durationMs: 2800,
    });
  }, [resetReadability]);

  const isStandbyActive = standbyConfig.standby && !adminBypass;

  if (isStandbyActive) {
    return (
      <div className="apple-landing-wrapper" data-testid="app-root">
        <FireworksCanvas triggerCount={fireworkTrigger} />

        {/* Navigation Bar Apple */}
        <header className="apple-navbar">
          <div className="apple-navbar-content">
            <div className="apple-brand">
              <div className="apple-logo-btn" aria-hidden="true">
                <Logo />
              </div>
              <div className="apple-brand-text">
                <span className="apple-brand-title">SFX Planner</span>
              </div>
            </div>

            <div className="apple-nav-actions">
              <button
                type="button"
                className="apple-theme-btn"
                onClick={() => setTheme(current => current === 'dark' ? 'light' : 'dark')}
                title="Basculer thème sombre / clair"
              >
                {theme === 'dark' ? '☀️ Mode Clair' : '🌙 Mode Sombre'}
              </button>
            </div>
          </div>
        </header>

        {/* Standby Hero Container */}
        <main className="apple-hero-container standby-hero-container">
          <div className="standby-status-pill animate-fade-in">
            <span className="standby-status-dot" />
            <span>STAND-BY TECHNIQUE · APPLICATION EN PAUSE</span>
          </div>

          <h1 className="apple-hero-h1 standby-title">
            SFX Planner est temporairement <br />
            <span className="apple-gradient-text">en veille</span>
          </h1>

          <div className="standby-card animate-slide-up">
            <div className="standby-icon-wrap">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
            </div>

            <div className="standby-card-body">
              <h2 className="standby-card-title">{standbyConfig.title || "Mauvais format de planning"}</h2>
              <p className="standby-card-text">
                {standbyConfig.message || "Les plannings récemment exportés par le management ne sont actuellement pas au bon format pour l'analyseur automatique. L'application est mise en veille temporaire le temps de rétablir la compatibilité."}
              </p>

              <div className="standby-info-box">
                <div className="standby-info-item">
                  <span className="standby-info-icon">🔄</span>
                  <div>
                    <strong>Réactivation prochaine :</strong> {standbyConfig.reactivationNotice || "Dès que le format d'export sera opérationnel, l'application sera réactivée sur ce même lien sans aucune action requise de votre part."}
                  </div>
                </div>
                <div className="standby-info-item">
                  <span className="standby-info-icon">📅</span>
                  <div>
                    <strong>Plannings officiels :</strong> En attendant, merci de vous référer exclusivement à vos plannings sur votre <strong>UKG Chronos personnel</strong>.
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="apple-legal-notice" style={{ marginTop: '28px' }}>
            <span>⚠️ Contrôle obligatoire sur UKG personnel. Se rapprocher de la coordination pour les formations.</span>
            <div style={{ marginTop: '8px', fontSize: '12px', textAlign: 'center' }}>
              <button onClick={() => setShowLegalMentions(true)} style={{ background: 'none', border: 'none', color: 'var(--fg-muted)', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>Mentions Légales</button>
              <span style={{ color: 'var(--fg-dim)', margin: '0 8px' }}>·</span>
              <button onClick={() => setShowBugModal(true)} style={{ background: 'none', border: 'none', color: 'var(--fg-muted)', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>Signaler un bug</button>
            </div>
          </div>
        </main>

        {showLegalMentions && (
          <div className="export-overlay" data-testid="legal-mentions-overlay" onClick={() => setShowLegalMentions(false)}>
            <div className="export-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '520px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
              <div className="export-head" style={{ padding: '12px 18px' }}>
                <div className="export-title" style={{ fontSize: '16px' }}>Mentions Légales</div>
                <button className="icon-btn" onClick={() => setShowLegalMentions(false)}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
                </button>
              </div>
              <div className="export-body" style={{ overflowY: 'auto', padding: '14px 18px', gap: '10px', fontSize: '12.5px', color: 'var(--fg-muted)', lineHeight: '1.4' }}>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>1. Éditeur du site</h3>
                  <p style={{ margin: 0 }}>L'application web <strong>SFX Planner</strong> est un outil interne développé à titre privé pour faciliter la visualisation des plannings.</p>
                </div>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>2. Hébergement</h3>
                  <p style={{ margin: 0 }}>Le site est hébergé par <strong>GitHub Pages</strong> — GitHub Inc., 88 Colin P Kelly Jr St, San Francisco, CA 94107, États-Unis.</p>
                </div>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>3. Propriété intellectuelle</h3>
                  <p style={{ margin: 0 }}>L'ensemble du code source, des graphismes, textes, et autres éléments du site sont la propriété exclusive de leur auteur. Toute reproduction, même partielle, est strictement interdite sans accord préalable.</p>
                </div>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>4. Données personnelles et Cookies</h3>
                  <p style={{ margin: 0 }}>Cette application fonctionne <strong>100% en local</strong> sur votre appareil (navigateur). Aucune donnée personnelle n'est collectée, stockée sur un serveur distant, ni partagée à des tiers. Aucun cookie de traçage n'est utilisé (stockage local uniquement pour vos paramètres et plannings importés).</p>
                </div>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>5. Responsabilité</h3>
                  <p style={{ margin: 0 }}>L'auteur décline toute responsabilité quant à l'utilisation qui pourrait être faite des informations extraites de cette application. En cas de doute, seul le planning officiel (UKG) fait foi.</p>
                </div>
              </div>
              <div className="export-foot" style={{ justifyContent: 'flex-end', padding: '10px 18px' }}>
                <button className="btn btn-secondary" style={{ padding: '7px 16px', fontSize: '13px' }} onClick={() => setShowLegalMentions(false)}>Fermer</button>
              </div>
            </div>
          </div>
        )}

        {showBugModal && <BugReportModal onClose={() => setShowBugModal(false)} />}
      </div>
    );
  }

  if (records.length === 0 && tab !== 'shows' && tab !== 'weather') {
    return (
      <div
        className={`apple-landing-wrapper ${drag ? 'is-fullpage-drag' : ''} ${pyroPhase === 'rumble' ? 'is-pyro-rumble' : ''} ${pyroPhase === 'wrecked' ? 'is-pyro-wrecked' : ''}`}
        data-testid="app-root"
        onDragEnter={(e) => {
          if (!e.dataTransfer?.types?.includes('Files')) return;
          e.preventDefault();
          landingDragDepthRef.current += 1;
          setDrag(true);
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer?.types?.includes('Files')) return;
          e.preventDefault();
        }}
        onDragLeave={(e) => {
          if (!e.dataTransfer?.types?.includes('Files')) return;
          landingDragDepthRef.current = Math.max(0, landingDragDepthRef.current - 1);
          if (landingDragDepthRef.current === 0) {
            setDrag(false);
          }
        }}
        onDrop={onDrop}
      >
        {drag && (
          <div className="landing-fullpage-drop-overlay" aria-hidden="true">
            <div className="landing-fullpage-drop-frame">
              <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="12" y1="18" x2="12" y2="12" />
                <line x1="9" y1="15" x2="15" y2="15" />
              </svg>
              <span>Relâchez vos PDF Chronos ici</span>
            </div>
          </div>
        )}
        {adminBypass && (
          <div className="standby-admin-banner">
            <span>⚠️ <strong>Mode Dérogation Admin</strong> · L'application est en veille pour les autres utilisateurs</span>
            <button
              type="button"
              className="standby-admin-banner-btn"
              onClick={() => toggleAdminBypass(false)}
            >
              Rétablir la veille
            </button>
          </div>
        )}
        <FireworksCanvas triggerCount={fireworkTrigger} finaleTrigger={finaleTrigger} />
        {pyroFlash && <div className="pyro-shockwave-flash" aria-hidden="true" />}

        {/* Navigation Bar */}
        <header className="apple-navbar">
          <div className="apple-navbar-content">
            <div className="apple-brand">
              <div className="apple-logo-btn" aria-hidden="true">
                <Logo />
              </div>
              <div className="apple-brand-text">
                <span className="apple-brand-title">SFX Planner</span>
                <span className="apple-brand-badge">DÉP. SFX</span>
              </div>
            </div>

            <div className="apple-nav-actions">
              <button
                type="button"
                className="landing-shows-btn"
                onClick={() => setTab('shows')}
                title="Ouvrir les horaires des spectacles"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                <span>Shows</span>
              </button>
              <button
                type="button"
                className={`landing-shows-btn landing-weather-btn ${homeWindAlert ? `is-wind-${homeWindAlert.severity}` : ''}`}
                onClick={openWeatherPanel}
                title="Ouvrir la météo et le vent en direct"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9.59 4.59A2 2 0 1 1 11 8H2" />
                  <path d="M12.59 19.41A2 2 0 1 0 14 16H2" />
                  <path d="M17.73 7.73A2.5 2.5 0 1 1 19.5 12H2" />
                </svg>
                <span>Météo</span>
                {homeWindAlert && (
                  <span className={`tab-wind-alert-dot is-wind-${homeWindAlert.severity}`} aria-hidden="true" />
                )}
                {homeWeather && (
                  <span className="landing-shows-meta">
                    · {homeWeather.currentTemp}° · {homeWeather.currentWind}/{homeWeather.currentGusts} km/h
                  </span>
                )}
              </button>
              <button
                type="button"
                className="apple-theme-btn"
                onClick={() => setTheme(current => current === 'dark' ? 'light' : 'dark')}
                title="Basculer thème sombre / clair"
              >
                {theme === 'dark' ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="5" />
                    <line x1="12" y1="1" x2="12" y2="3" />
                    <line x1="12" y1="21" x2="12" y2="23" />
                    <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                    <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                    <line x1="1" y1="12" x2="3" y2="12" />
                    <line x1="21" y1="12" x2="23" y2="12" />
                    <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                    <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
                  </svg>
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                  </svg>
                )}
                <span>{theme === 'dark' ? 'Clair' : 'Sombre'}</span>
              </button>
            </div>
          </div>
        </header>

        {/* Split-Screen Hero Section (desktop 2-col, mobile zero-scroll stack) */}
        <main className="apple-hero-container landing-split">
          <section className="landing-split-copy">
            {homeWindAlert && (
              <div className="home-wind-alert-wrap is-landing">
                <button
                  type="button"
                  className={`home-wind-alert-pill is-wind-${homeWindAlert.severity}`}
                  data-testid="landing-wind-alert-pill"
                  onClick={openWeatherPanel}
                  title={`Alerte vent (${homeWindAlert.severity === 'critical' ? '> 54 km/h' : '> 45 km/h'}) aujourd'hui : rafales jusqu'à ${homeWindAlert.peakKmh} km/h (${homeWindAlert.hourLabel}) · Provenance : ${homeWindAlert.direction} · Souffle vers : ${homeWindAlert.blowCardinal} — Cliquer pour ouvrir Météo & Vent`}
                >
                  <span aria-hidden="true">⚠</span>
                  <span>Vent {homeWindAlert.peakKmh} km/h · {homeWindAlert.hourLabel} (de {homeWindAlert.direction} → {homeWindAlert.blowCardinal})</span>
                  <span className="home-wind-alert-cta" aria-hidden="true">Météo →</span>
                </button>
              </div>
            )}

            <div className="landing-split-eyebrow">Département SFX · Disneyland Paris</div>

            <h1 className="landing-split-h1">
              Vos plannings,<br />
              <span className="apple-gradient-text">en un seul coup d’</span>
              <span className="landing-h1-eye-wrap" role="img" aria-label="œil">
                <svg className="landing-h1-eye-icon" viewBox="0 0 36 24" fill="none" aria-hidden="true">
                  <defs>
                    <linearGradient id="sfxEyeGrad" x1="0" y1="0" x2="36" y2="24" gradientUnits="userSpaceOnUse">
                      <stop offset="0%" stopColor="#f59e0b" />
                      <stop offset="55%" stopColor="#f97316" />
                      <stop offset="100%" stopColor="#ec4899" />
                    </linearGradient>
                  </defs>
                  <path
                    d="M2.5 12C5.8 6.4 11.4 3.2 18 3.2C24.6 3.2 30.2 6.4 33.5 12C30.2 17.6 24.6 20.8 18 20.8C11.4 20.8 5.8 17.6 2.5 12Z"
                    stroke="url(#sfxEyeGrad)"
                    strokeWidth="2.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle cx="18" cy="12" r="4.6" fill="url(#sfxEyeGrad)" />
                  <circle cx="19.6" cy="10.4" r="1.5" fill="#ffffff" fillOpacity="0.92" />
                </svg>
              </span>
            </h1>

            <p className="landing-split-lead">
              Importez vos exports Chronos en une seconde. Retrouvez chaque équipe, les horaires de spectacles et vos exports A4 au même endroit.
            </p>

            <ul className="landing-split-checks">
              <li>
                <span className="landing-check-icon" aria-hidden="true">✓</span>
                <span>100 % local et privé dans votre navigateur</span>
              </li>
              <li>
                <span className="landing-check-icon" aria-hidden="true">✓</span>
                <span>Vue individuelle, globale et carte interactive des scènes</span>
              </li>
              <li>
                <span className="landing-check-icon" aria-hidden="true">✓</span>
                <span>Feuilles de service PDF A4 &amp; export agenda</span>
              </li>
            </ul>
          </section>

          <section className="landing-split-drop-col">
            <div className="landing-drop-frame">
              <div
                className={`apple-dropzone-card landing-split-dropzone ${drag ? 'is-dragover' : ''}`}
                onClick={() => fileRef.current?.click()}
              >
                <div className="apple-dropzone-icon-wrap">
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="12" y1="18" x2="12" y2="12" />
                    <line x1="9" y1="15" x2="15" y2="15" />
                  </svg>
                </div>

                <div className="apple-dropzone-title">
                  {loading ? 'Analyse des plannings…' : 'Importer vos PDF Chronos'}
                </div>
                <div className="apple-dropzone-subtitle">
                  Glissez-déposez un ou plusieurs fichiers (S53, S1, S2…)
                </div>

                <button
                  className="apple-primary-cta"
                  disabled={loading}
                  onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}
                >
                  {loading && <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} />}
                  <span>{loading ? 'Chargement…' : '+ Sélectionner des PDF'}</span>
                </button>

                <div className="landing-drop-hint">
                  <span className="landing-hint-desktop">Aucune donnée envoyée sur un serveur</span>
                  <span className="landing-hint-mobile">100 % local · Carte des scènes · PDF A4 &amp; Agenda</span>
                </div>
              </div>
            </div>
          </section>

          <div className="apple-legal-notice landing-split-legal">
            <span>⚠️ Contrôle obligatoire sur l’application UKG</span>
            <div className="landing-legal-links">
              <button type="button" onClick={() => setShowLegalMentions(true)}>Mentions Légales</button>
              <span aria-hidden="true">·</span>
              <button type="button" onClick={() => setShowBugModal(true)}>Signaler un bug</button>
              {!alreadyInstalled && (
                <>
                  <span aria-hidden="true">·</span>
                  <button type="button" className="is-install" onClick={() => setShowPwaBanner(true)}>Installer l’app</button>
                </>
              )}
            </div>
          </div>
        </main>

        <input
          ref={fileRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          style={{ display: 'none' }}
          data-testid="input-file"
          onChange={(e) => {
            if (e.target.files) handleFiles(e.target.files);
            e.currentTarget.value = '';
          }}
        />

        {error && (
          <div className="banner-error" role="alert" data-testid="error-banner" style={{ margin: '16px auto', maxWidth: 600 }}>
            <div>{error}</div>
          </div>
        )}

        {showLegalMentions && (
          <div className="export-overlay" data-testid="legal-mentions-overlay" onClick={() => setShowLegalMentions(false)}>
            <div className="export-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '520px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
              <div className="export-head" style={{ padding: '12px 18px' }}>
                <div className="export-title" style={{ fontSize: '16px' }}>Mentions Légales</div>
                <button className="icon-btn" onClick={() => setShowLegalMentions(false)}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
                </button>
              </div>
              <div className="export-body" style={{ overflowY: 'auto', padding: '14px 18px', gap: '10px', fontSize: '12.5px', color: 'var(--fg-muted)', lineHeight: '1.4' }}>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>1. Éditeur du site</h3>
                  <p style={{ margin: 0 }}>L'application web <strong>SFX Planner</strong> est un outil interne développé à titre privé pour faciliter la visualisation des plannings.</p>
                </div>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>2. Hébergement</h3>
                  <p style={{ margin: 0 }}>Le site est hébergé par <strong>GitHub Pages</strong> — GitHub Inc., 88 Colin P Kelly Jr St, San Francisco, CA 94107, États-Unis.</p>
                </div>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>3. Propriété intellectuelle</h3>
                  <p style={{ margin: 0 }}>L'ensemble du code source, des graphismes, textes, et autres éléments du site sont la propriété exclusive de leur auteur. Toute reproduction, même partielle, est strictement interdite sans accord préalable.</p>
                </div>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>4. Données personnelles et Cookies</h3>
                  <p style={{ margin: 0 }}>Cette application fonctionne <strong>100% en local</strong> sur votre appareil (navigateur). Aucune donnée personnelle n'est collectée, stockée sur un serveur distant, ni partagée à des tiers. Aucun cookie de traçage n'est utilisé (stockage local uniquement pour vos paramètres et plannings importés).</p>
                </div>
                <div>
                  <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>5. Responsabilité</h3>
                  <p style={{ margin: 0 }}>L'auteur décline toute responsabilité quant à l'utilisation qui pourrait être faite des informations extraites de cette application. En cas de doute, seul le planning officiel (UKG) fait foi.</p>
                </div>
              </div>
              <div className="export-foot" style={{ justifyContent: 'flex-end', padding: '10px 18px' }}>
                <button className="btn btn-secondary" style={{ padding: '7px 16px', fontSize: '13px' }} onClick={() => setShowLegalMentions(false)}>Fermer</button>
              </div>
            </div>
          </div>
        )}

        {showBugModal && <BugReportModal onClose={() => setShowBugModal(false)} />}

        {showPwaBanner && !alreadyInstalled && (
          <PwaInstallPopup
            hasNativePrompt={Boolean(pwaPrompt)}
            onInstall={handleInstallClick}
            onClose={() => setShowPwaBanner(false)}
            onLater={handlePwaLater}
            onDismissForever={handlePwaDismissForever}
          />
        )}

        {pyroPhase !== 'wrecked' && <FireworksLaunchButton onLaunch={handleFireworksLaunch} />}
        {pyroPhase === 'wrecked' && <PyroWreckOverlay onRepair={handleRepairPyro} />}
        <ToastHost />
      </div>
    );



  }

  return (
    <div
      className={`app-shell ${pyroPhase === 'rumble' ? 'is-pyro-rumble' : ''} ${pyroPhase === 'wrecked' ? 'is-pyro-wrecked' : ''}`}
      data-testid="app-root"
    >
      {adminBypass && (
        <div className="standby-admin-banner">
          <span>⚠️ <strong>Mode Dérogation Admin</strong> · L'application est en veille pour les autres utilisateurs</span>
          <button
            type="button"
            className="standby-admin-banner-btn"
            onClick={() => toggleAdminBypass(false)}
          >
            Rétablir la veille
          </button>
        </div>
      )}
      <div className="smoke-bg" aria-hidden="true">
        <div className="smoke-cloud smoke-cloud-1" />
        <div className="smoke-cloud smoke-cloud-2" />
        <div className="smoke-cloud smoke-cloud-3" />
      </div>
      <FireworksCanvas triggerCount={fireworkTrigger} finaleTrigger={finaleTrigger} />
      {pyroFlash && <div className="pyro-shockwave-flash" aria-hidden="true" />}
      <aside className="app-sidebar">
        <header className="app-header">
          <div className="app-header-left">
            <div className="app-logo" aria-hidden="true">
              <Logo />
            </div>
            <div className="app-title-wrap">
              <div className="app-title">SFX Planner</div>
            </div>
            <div className="app-header-brand-actions">
              <button
                type="button"
                className="btn-header-home"
                onClick={() => {
                  const dates = Array.from(new Set(records.map(r => r.date).filter(Boolean))).sort();
                  const targetDate = resolveDefaultDate(dates);
                  if (targetDate) setDailyDate(targetDate);
                  setTab('daily');
                  setShowSourcesDrawer(false);
                  setShowReadability(false);
                  setJumpSceneReq(null);
                  setHomeSeq(s => s + 1);
                  if (typeof window !== 'undefined') {
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }
                }}
                title="Revenir à la Vue globale d'aujourd'hui"
                aria-label="Accueil (Vue globale aujourd'hui)"
                data-testid="btn-home"
              >
                <IconHome />
              </button>
              <button
                type="button"
                className="btn-header-reset"
                onClick={() => { setResetIncludePrefs(false); setShowResetConfirm(true); }}
                title="Réinitialiser les plannings importés"
                aria-label="Réinitialiser les plannings"
                data-testid="btn-header-reset"
              >
                <IconReset />
              </button>
            </div>
          </div>

          <div className="app-header-actions">
            <ConsoleClock
              isActive={tab === 'shows'}
              onClick={() => {
                if (tab !== 'shows') {
                  setPreviousTab(tab);
                  setTab('shows');
                } else {
                  setTab(previousTab);
                }
              }}
            />
            {sources.length > 0 && (
              <button
                type="button"
                className={`btn-header-sources ${showSourcesDrawer ? 'is-open' : ''}`}
                onClick={() => setShowSourcesDrawer(v => !v)}
                title="Gérer les semaines importées ou ajouter un PDF"
                aria-expanded={showSourcesDrawer}
                data-testid="btn-toggle-sources"
              >
                {loading ? (
                  <span className="spinner" style={{ width: 10, height: 10, borderWidth: 1.5 }} />
                ) : (
                  <span className="sources-badge-dot" />
                )}
                <span>{sources.length} sem.</span>
                <span className="sources-badge-plus" aria-hidden="true">+</span>
              </button>
            )}
            <button
              type="button"
              className={`btn-header-eye ${showReadability ? 'is-open' : ''}`}
              onClick={() => setShowReadability(v => !v)}
              title="Réglages de lisibilité (taille du texte, densité, contraste)"
              aria-label="Réglages de lisibilité"
              aria-expanded={showReadability}
              data-testid="btn-readability"
            >
              <IconEye />
              {!isDefaultReadability(readability) && <span className="eye-active-dot" aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="btn-header-theme"
              onClick={() => setTheme(current => current === 'dark' ? 'light' : 'dark')}
              title={theme === 'dark' ? 'Basculer en mode clair' : 'Basculer en mode sombre'}
              aria-label="Changer le thème"
              data-testid="btn-theme-toggle"
            >
              {theme === 'dark' ? <IconSun /> : <IconMoon />}
              <span className="theme-btn-text">{theme === 'dark' ? 'Clair' : 'Sombre'}</span>
            </button>
            <button
              type="button"
              className="btn-header-add"
              onClick={() => fileRef.current?.click()}
              disabled={loading}
              title="Ajouter d'autres plannings PDF"
              data-testid="btn-header-add"
            >
              {loading ? (
                <span className="spinner" style={{ width: 12, height: 12, borderWidth: 2 }} />
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              )}
              <span>{loading ? 'Lecture…' : 'Ajouter PDF'}</span>
            </button>
          </div>
        </header>

        {drag && (
          <div className="drag-drop-hint animate-fade-in" onDrop={onDrop} onDragLeave={() => setDrag(false)}>
            Déposez vos fichiers PDF Chronos ici…
          </div>
        )}

        <input
          ref={fileRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          style={{ display: 'none' }}
          data-testid="input-file"
          onChange={(e) => {
            if (e.target.files) handleFiles(e.target.files);
            e.currentTarget.value = '';
          }}
        />

        {sources.length > 0 && (
          <div className={`sidebar-sources-block ${showSourcesDrawer ? 'is-open' : 'is-collapsed-mobile'}`}>
            <div className="sidebar-section-label">
              <span>Semaines importées</span>
              <span className="sidebar-section-count">{sources.length}</span>
            </div>
            <div className={`sources-strip ${showSourcesDrawer ? 'is-open' : 'is-collapsed-mobile'}`} data-testid="sources-strip">
              {[...sources]
                .sort((a, b) => shortName(a.name).localeCompare(shortName(b.name), 'fr', { numeric: true }))
                .map(s => (
                  <span className="source-pill" key={s.name} data-testid={`source-${s.name}`}>
                    <span className="dot" />
                    <span className="source-pill-name" title={s.name}>{shortName(s.name)}</span>
                    <span className="source-pill-count">· {s.recordCount}</span>
                    <button
                      aria-label={`Retirer ${s.name}`}
                      data-testid={`btn-remove-${s.name}`}
                      onClick={() => removeSource(s.name)}
                    >×</button>
                  </span>
                ))}
              <button
                type="button"
                className="mobile-drawer-add-btn"
                onClick={() => fileRef.current?.click()}
                disabled={loading}
                title="Ajouter d'autres plannings PDF"
              >
                {loading ? 'Lecture…' : '+ Ajouter PDF'}
              </button>
            </div>
          </div>
        )}

        <div className="sidebar-nav-block" style={{ marginTop: sources.length > 0 ? 4 : 8, marginBottom: 4 }}>
          <nav className="seg" role="tablist" aria-label="Catégories">
            <button
              role="tab"
              aria-selected={tab === 'recherche'}
              data-testid="tab-recherche"
              title="Planning individuel"
              aria-label="Planning individuel"
              onClick={() => setTab('recherche')}
            >
              <IconUser />
              <span className="tab-label-full">Planning individuel</span>
              <span className="tab-label-short">Individuel</span>
            </button>
            <button
              role="tab"
              aria-selected={tab === 'daily'}
              data-testid="tab-daily"
              onClick={() => setTab('daily')}
            >
              <IconCalendar />
              <span className="tab-label-full">Vue globale</span>
              <span className="tab-label-short">Global</span>
            </button>
            <button
              role="tab"
              aria-selected={tab === 'shows'}
              className="sidebar-shows-tab"
              data-testid="tab-shows"
              onClick={() => {
                if (tab === 'recherche' || tab === 'daily') setPreviousTab(tab);
                setTab('shows');
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
              <span className="tab-label-full">Shows</span>
              <span className="tab-label-short">Shows</span>
            </button>
            <button
              role="tab"
              aria-selected={tab === 'weather'}
              className="sidebar-weather-tab"
              data-testid="tab-weather"
              onClick={() => {
                if (tab === 'recherche' || tab === 'daily') setPreviousTab(tab);
                setTab('weather');
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9.59 4.59A2 2 0 1 1 11 8H2" />
                <path d="M12.59 19.41A2 2 0 1 0 14 16H2" />
                <path d="M17.73 7.73A2.5 2.5 0 1 1 19.5 12H2" />
              </svg>
              <span className="tab-label-full">Météo</span>
              <span className="tab-label-short">Météo</span>
              {homeWindAlert && (
                <span className={`tab-wind-alert-dot is-wind-${homeWindAlert.severity}`} aria-hidden="true" />
              )}
              {homeWeather && (
                <span className={`sidebar-weather-badge is-wind-${getWindSeverity(homeWeather.currentWind, homeWeather.currentGusts)}`}>
                  {homeWeather.currentGusts} km/h
                </span>
              )}
            </button>
          </nav>
        </div>

        {tab === 'daily' && sidebarDailyScenes.length > 0 && (
          <div className="sidebar-scenes-panel" aria-label="Accès rapide aux scènes du jour">
            <div className="sidebar-section-label">
              <span>Scènes du jour</span>
              <span className="sidebar-section-count">{sidebarDailyScenes.length}</span>
            </div>
            <div className="sidebar-scenes-list">
              {sidebarDailyScenes.map(sp => (
                <button
                  key={sp.scene}
                  type="button"
                  className="sidebar-scene-item"
                  onClick={() => setJumpSceneReq({ scene: sp.scene, seq: Date.now() })}
                >
                  <span className="sidebar-scene-dot" style={{ background: sp.accent }} aria-hidden="true" />
                  <span className="sidebar-scene-name">{sp.displayName}</span>
                  <span className="sidebar-scene-count">{sp.count}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="sidebar-footer-meta">
          {!alreadyInstalled && (
            <button
              type="button"
              className="sidebar-install-btn"
              onClick={() => setShowPwaBanner(true)}
            >
              <IconDownload />
              <span>Installer l’app</span>
            </button>
          )}
          <div className="sidebar-ukg-note">
            <span aria-hidden="true">⚠️</span> Contrôle obligatoire sur l’application UKG
          </div>
          <div className="sidebar-footer-links">
            <button type="button" onClick={() => setShowLegalMentions(true)}>Mentions Légales</button>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={() => setShowBugModal(true)}>Signaler un bug</button>
          </div>
        </div>
      </aside>


      <main className="app-main" data-testid="main-content">
        {error && (
          <div className="banner-error" role="alert" data-testid="error-banner" style={{ marginBottom: 16 }}>
            <div>{error}</div>
            {errorHint === 'safari' && (
              <div style={{ marginTop: 8, fontSize: 13 }}>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'inherit', textDecoration: 'underline' }}
                  data-testid="link-open-safari"
                >
                  Ouvrir dans le navigateur →
                </a>
              </div>
            )}
          </div>
        )}

        <div className="main-content-panel">
          {tab === 'shows' ? (
            <DlpShowsPanel
              records={records}
              onJumpToScene={(sceneKey, targetDate) => {
                setDailyDate(targetDate);
                setTab('daily');
                setJumpSceneReq({ scene: sceneKey, seq: Date.now() });
              }}
            />
          ) : tab === 'weather' ? (
            <DlpWeatherPanel initialWeather={homeWeather} />
          ) : records.length === 0 ? (
            <EmptyAllPanel />
          ) : tab === 'recherche' ? (
            <RecherchePanel records={records} activeDate={dailyDate} windAlert={homeWindAlert} onOpenWeather={openWeatherPanel} />
          ) : (
            <DailyPanel
              records={records}
              date={dailyDate}
              onDateChange={setDailyDate}
              jumpSceneReq={jumpSceneReq}
              homeSeq={homeSeq}
              onOpenWeather={openWeatherPanel}
            />
          )}
        </div>


        <footer className="app-footer-notice" data-testid="text-footer-notice" aria-label="Mention de fiabilité">
          <div className="footer-smoke-bg" aria-hidden="true">
            <div className="footer-smoke-cloud footer-smoke-cloud-1" />
            <div className="footer-smoke-cloud footer-smoke-cloud-2" />
          </div>
          <div className="footer-warning-card">
            <span className="warning-text">
              <strong style={{ color: 'var(--amber)', marginRight: '6px' }}>⚠️</strong>
              Contrôle obligatoire sur l’application UKG
            </span>
            <div style={{ marginTop: '8px', fontSize: '12px', textAlign: 'center' }}>
              <button onClick={() => setShowLegalMentions(true)} style={{ background: 'none', border: 'none', color: 'var(--fg-muted)', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>Mentions Légales</button>
              <span style={{ color: 'var(--fg-dim)', margin: '0 8px' }}>·</span>
              <button onClick={() => setShowBugModal(true)} style={{ background: 'none', border: 'none', color: 'var(--fg-muted)', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>Signaler un bug</button>
              {!alreadyInstalled && (
                <>
                  <span style={{ color: 'var(--fg-dim)', margin: '0 8px' }}>·</span>
                  <button onClick={() => setShowPwaBanner(true)} style={{ background: 'none', border: 'none', color: 'var(--amber)', textDecoration: 'underline', cursor: 'pointer', padding: 0, fontWeight: 600 }}>Installer l’app</button>
                </>
              )}
            </div>
          </div>
        </footer>
        {pyroPhase !== 'wrecked' && <FireworksLaunchButton onLaunch={handleFireworksLaunch} />}
        <ScrollToTop />
      </main>
      {pyroPhase === 'wrecked' && <PyroWreckOverlay onRepair={handleRepairPyro} />}

      {showResetConfirm && (
        <div className="export-overlay" data-testid="reset-confirm-overlay" onClick={() => { setResetIncludePrefs(false); setShowResetConfirm(false); }}>
          <div className="export-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '380px' }}>
            <div className="export-head">
              <div className="export-title" style={{ color: 'var(--amber)' }}>Réinitialiser ?</div>
              <button className="icon-btn" onClick={() => { setResetIncludePrefs(false); setShowResetConfirm(false); }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="export-body" style={{ textAlign: 'center', padding: '26px 24px', gap: '16px' }}>
              <div>
                <p style={{ fontSize: '16px', color: 'var(--fg)', marginBottom: '8px' }}>
                  Veux-tu vraiment tout effacer ?
                </p>
                <p style={{ fontSize: '14px', color: 'var(--fg-muted)', margin: 0 }}>
                  Cela te ramènera à l'accueil et supprimera tous les plannings importés.
                </p>
              </div>
              <label className="reset-prefs-option">
                <input
                  type="checkbox"
                  checked={resetIncludePrefs}
                  onChange={(e) => setResetIncludePrefs(e.target.checked)}
                />
                <span>Réinitialiser aussi les réglages (affichage, thème, profil ★)</span>
              </label>
            </div>
            <div className="export-foot" style={{ justifyContent: 'center', gap: '12px' }}>
              <button className="btn btn-secondary" onClick={() => { setResetIncludePrefs(false); setShowResetConfirm(false); }}>Annuler</button>
              <button
                className="btn"
                style={{ background: 'var(--amber)', color: '#fff', border: 'none' }}
                onClick={() => {
                  const includePrefs = resetIncludePrefs;
                  setResetIncludePrefs(false);
                  setShowResetConfirm(false);
                  resetAll(includePrefs);
                }}
              >
                {resetIncludePrefs ? 'Tout réinitialiser' : 'Effacer les plannings'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showLegalMentions && (
        <div className="export-overlay" data-testid="legal-mentions-overlay" onClick={() => setShowLegalMentions(false)}>
          <div className="export-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '520px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
            <div className="export-head" style={{ padding: '12px 18px' }}>
              <div className="export-title" style={{ fontSize: '16px' }}>Mentions Légales</div>
              <button className="icon-btn" onClick={() => setShowLegalMentions(false)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="export-body" style={{ overflowY: 'auto', padding: '14px 18px', gap: '10px', fontSize: '12.5px', color: 'var(--fg-muted)', lineHeight: '1.4' }}>
              <div>
                <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>1. Éditeur du site</h3>
                <p style={{ margin: 0 }}>L'application web <strong>SFX Planner</strong> est un outil interne développé à titre privé pour faciliter la visualisation des plannings.</p>
              </div>
              <div>
                <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>2. Hébergement</h3>
                <p style={{ margin: 0 }}>Le site est hébergé par <strong>GitHub Pages</strong> — GitHub Inc., 88 Colin P Kelly Jr St, San Francisco, CA 94107, États-Unis.</p>
              </div>
              <div>
                <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>3. Propriété intellectuelle</h3>
                <p style={{ margin: 0 }}>L'ensemble du code source, des graphismes, textes, et autres éléments du site sont la propriété exclusive de leur auteur. Toute reproduction, même partielle, est strictement interdite sans accord préalable.</p>
              </div>
              <div>
                <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>4. Données personnelles et Cookies</h3>
                <p style={{ margin: 0 }}>Cette application fonctionne <strong>100% en local</strong> sur votre appareil (navigateur). Aucune donnée personnelle n'est collectée, stockée sur un serveur distant, ni partagée à des tiers. Aucun cookie de traçage n'est utilisé (stockage local uniquement pour vos paramètres et plannings importés).</p>
              </div>
              <div>
                <h3 style={{ color: 'var(--fg)', fontSize: '13.5px', margin: '0 0 2px 0' }}>5. Responsabilité</h3>
                <p style={{ margin: 0 }}>L'auteur décline toute responsabilité quant à l'utilisation qui pourrait être faite des informations extraites de cette application. En cas de doute, seul le planning officiel (UKG) fait foi.</p>
              </div>
            </div>
            <div className="export-foot" style={{ justifyContent: 'flex-end', padding: '10px 18px' }}>
              <button className="btn btn-secondary" style={{ padding: '7px 16px', fontSize: '13px' }} onClick={() => setShowLegalMentions(false)}>Fermer</button>
            </div>
          </div>
        </div>
      )}

      {showBugModal && <BugReportModal onClose={() => setShowBugModal(false)} />}

      {showPwaBanner && !alreadyInstalled && (
        <PwaInstallPopup
          hasNativePrompt={Boolean(pwaPrompt)}
          onInstall={handleInstallClick}
          onClose={() => setShowPwaBanner(false)}
          onLater={handlePwaLater}
          onDismissForever={handlePwaDismissForever}
        />
      )}
      {showReadability && (
        <ReadabilityPanel
          prefs={readability}
          onUpdate={updateReadability}
          onReset={() => {
            resetReadability();
            setTheme('dark');
            showToast({ tone: 'info', message: 'Affichage réinitialisé', durationMs: 2400 });
          }}
          theme={theme}
          onSetTheme={setTheme}
          onClose={() => setShowReadability(false)}
        />
      )}
      <ToastHost />
    </div>
  );
}






function shortName(n: string): string {
  let name = n.replace(/\.pdf$/i, '');
  name = name.replace(/planning/i, '');
  name = name.replace(/semaine/i, 'S');
  name = name.replace(/week/i, 'W');
  name = name.replace(/sem/i, 'S');
  name = name.replace(/[\s\-_]+/g, ' ').trim();
  name = name.replace(/s\s*(\d+)/i, 'S$1');
  name = name.replace(/\.+$/, '').trim();
  return name || n;
}

function getCompareSavedCount(): number {
  try {
    const saved = localStorage.getItem('sfx_compare_squad_v1');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return parsed.length;
    }
  } catch { }
  return 0;
}

function NoAutofillSearchBox({
  value,
  onChange,
  placeholder,
  ariaLabel,
  className = '',
  inputRef,
  testId,
  onKeyDown,
  onFocus,
  onBlur,
  style,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  ariaLabel: string;
  className?: string;
  inputRef?: React.RefObject<HTMLDivElement | null>;
  testId?: string;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  style?: React.CSSProperties;
}) {
  const localRef = useRef<HTMLDivElement>(null);
  const elRef = inputRef ?? localRef;
  const composingRef = useRef(false);

  useEffect(() => {
    const el = elRef.current;
    if (!el || composingRef.current) return;
    const raw = el.textContent ?? '';
    const cleaned = raw.replace(/[\r\n\u200B]+/g, '');
    if (cleaned !== value) {
      el.textContent = value;
      if (!value) el.innerHTML = '';
    }
  }, [value, elRef]);

  const emitCleaned = useCallback(
    (el: HTMLDivElement) => {
      const raw = el.textContent ?? '';
      const cleaned = raw.replace(/[\r\n\u200B]+/g, '');
      if (!cleaned) {
        if (el.innerHTML !== '') el.innerHTML = '';
      } else if (cleaned !== raw) {
        el.textContent = cleaned;
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      onChange(cleaned);
    },
    [onChange]
  );

  return (
    <div
      className={`no-autofill-search-host ${className}`}
      style={style}
      onMouseDown={(e) => {
        if (e.target !== elRef.current) {
          e.preventDefault();
          elRef.current?.focus();
        }
      }}
    >
      <div className="no-autofill-search-inner">
        {!value && (
          <span className="no-autofill-search-placeholder" aria-hidden="true">
            {placeholder}
          </span>
        )}
        <div
          ref={elRef}
          className="no-autofill-search-editable"
          contentEditable
          suppressContentEditableWarning
          role="searchbox"
          aria-label={ariaLabel}
          aria-multiline={false}
          inputMode="search"
          enterKeyHint="search"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="none"
          tabIndex={0}
          data-testid={testId}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            emitCleaned(e.currentTarget);
          }}
          onInput={(e) => {
            if (!composingRef.current) emitCleaned(e.currentTarget);
          }}
          onPaste={(e) => {
            e.preventDefault();
            const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/[\r\n]+/g, ' ');
            if (!text) return;
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0) {
              const range = sel.getRangeAt(0);
              range.deleteContents();
              const node = document.createTextNode(text);
              range.insertNode(node);
              range.setStartAfter(node);
              range.collapse(true);
              sel.removeAllRanges();
              sel.addRange(range);
            } else {
              e.currentTarget.textContent = (e.currentTarget.textContent ?? '') + text;
            }
            emitCleaned(e.currentTarget);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
            if ((e.metaKey || e.ctrlKey) && ['b', 'i', 'u'].includes(e.key.toLowerCase())) {
              e.preventDefault();
            }
            onKeyDown?.(e);
          }}
          onFocus={onFocus}
          onBlur={onBlur}
        />
      </div>
    </div>
  );
}

const RecherchePanel = memo(function RecherchePanel({
  records,
  activeDate,
  windAlert,
  onOpenWeather,
}: {
  records: PlanningRecord[];
  activeDate?: string;
  windAlert?: WindPeakAlert | null;
  onOpenWeather?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [compareCount, setCompareCount] = useState<number>(() => getCompareSavedCount());
  const [myProfile, setMyProfile] = useMyProfile();
  const searchRef = useRef<HTMLDivElement>(null);

  useHistoryBack(Boolean(selected), () => setSelected(null));
  useHistoryBack(showCompareModal, () => {
    setShowCompareModal(false);
    setCompareCount(getCompareSavedCount());
  });

  useEffect(() => {
    if (selected || showCompareModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === '/' && !inEditable && !document.querySelector('.export-overlay')) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selected, showCompareModal]);

  const employees = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) set.add(r.employee);
    return Array.from(set).sort((a, b) => prettyName(a).localeCompare(prettyName(b), 'fr'));
  }, [records]);

  const pinnedEmployee = useMemo(() => {
    if (!myProfile) return null;
    return employees.find(e => isSameEmployee(e, myProfile)) || null;
  }, [employees, myProfile]);

  const pinnedSummary = useMemo(() => {
    if (!pinnedEmployee) return '';
    const todayIso = getTodayIso();
    const refDate = activeDate || todayIso;
    const todayRecs = records.filter(r => r.employee === pinnedEmployee && r.date === todayIso);
    const workingToday = todayRecs.filter(r => r.time !== 'OFF');
    if (workingToday.length > 0) {
      const first = workingToday[0];
      return `Aujourd'hui · ${formatDisplaySceneName(first.scene)} · ${first.shiftTime || first.time}`;
    }
    if (todayRecs.length > 0) {
      return `Aujourd'hui · Repos / OFF`;
    }
    const nextShift = records
      .filter(r => r.employee === pinnedEmployee && r.time !== 'OFF' && r.date >= refDate)
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))[0];
    if (nextShift) {
      const shiftStr = nextShift.shiftTime || nextShift.time;
      return `Prochain · ${formatDateShortFr(nextShift.date)} · ${formatDisplaySceneName(nextShift.scene)}${shiftStr ? ` · ${shiftStr}` : ''}`;
    }
    return `${countActiveDays(records, pinnedEmployee)} jour(s) actif(s)`;
  }, [pinnedEmployee, records, activeDate]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return employees;
    const tokens = q.split(/\s+/).filter(Boolean);
    return employees.filter(n => {
      const hay = searchHaystack(n);
      return tokens.every(t => hay.includes(t));
    });
  }, [employees, query]);

  useEffect(() => {
    if (selected && !employees.includes(selected)) {
      setSelected(null);
    }
  }, [selected, employees]);

  if (selected) {
    return (
      <EmployeeDetail
        name={selected}
        records={records.filter(r => r.employee === selected)}
        allRecords={records}
        onBack={() => setSelected(null)}
      />
    );
  }

  return (
    <div data-testid="panel-recherche" className={`recherche-panel-container ${query.trim() ? 'has-query' : ''}`}>
      {windAlert && !query.trim() && (
        <div className="home-wind-alert-wrap is-recherche">
          <button
            type="button"
            className={`home-wind-alert-pill is-wind-${windAlert.severity}`}
            data-testid="recherche-wind-alert-pill"
            onClick={onOpenWeather}
            title={`Alerte vent (${windAlert.severity === 'critical' ? '> 54 km/h' : '> 45 km/h'}) aujourd'hui : rafales jusqu'à ${windAlert.peakKmh} km/h (${windAlert.hourLabel}) · Provenance : ${windAlert.direction} · Souffle vers : ${windAlert.blowCardinal} — Cliquer pour ouvrir Météo & Vent`}
          >
            <span aria-hidden="true">⚠</span>
            <span>Vent {windAlert.peakKmh} km/h · {windAlert.hourLabel} (de {windAlert.direction} → {windAlert.blowCardinal})</span>
            <span className="home-wind-alert-cta" aria-hidden="true">Météo →</span>
          </button>
        </div>
      )}
      <div className="search-wrap" role="search">
        <span className="search-icon"><IconSearch /></span>
        <NoAutofillSearchBox
          inputRef={searchRef}
          className="search-main-field"
          value={query}
          onChange={setQuery}
          placeholder={`Rechercher un technicien (${employees.length})…`}
          ariaLabel="Rechercher"
          testId="input-search"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.stopPropagation();
              setQuery('');
            }
          }}
          style={{ flex: 1, width: '100%' }}
        />
        {query && (
          <button
            type="button"
            className="search-clear-btn"
            aria-label="Effacer la recherche"
            onClick={() => {
              setQuery('');
              searchRef.current?.focus();
            }}
          >
            ✕
          </button>
        )}
      </div>

      <div className={`recherche-quick-grid ${pinnedEmployee && !query.trim() ? 'has-two' : ''}`}>
        {pinnedEmployee && !query.trim() && (
          <div className="my-profile-card animate-fade-in" data-testid="card-my-profile">
            <button
              type="button"
              className="my-profile-main"
              onClick={() => setSelected(pinnedEmployee)}
            >
              <span className="my-profile-star" aria-hidden="true">★</span>
              <div className="my-profile-text">
                <div className="my-profile-label">Mon profil · {prettyName(pinnedEmployee)}</div>
                <div className="my-profile-summary">{pinnedSummary}</div>
              </div>
              <span className="row-arrow"><IconChevron /></span>
            </button>
            <button
              type="button"
              className="my-profile-unpin"
              title="Retirer des favoris"
              aria-label="Retirer mon profil des favoris"
              onClick={() => {
                setMyProfile(null);
                showToast({ tone: 'info', message: 'Profil retiré des favoris', durationMs: 2400 });
              }}
            >
              ✕
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn-compare-plannings"
          onClick={() => setShowCompareModal(true)}
          data-testid="btn-compare-plannings"
        >
          <div className="btn-compare-left">
            <div className="btn-compare-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </div>
            <div className="btn-compare-text">
              <div className="btn-compare-title">Croiser les plannings</div>
              <div className="btn-compare-sub">Comparez plusieurs techniciens (jours & scènes communs)</div>
            </div>
          </div>
          <div className="btn-compare-right">
            {compareCount > 0 && (
              <span className="btn-compare-count" title={`${compareCount} technicien(s) mémorisé(s)`}>
                {compareCount}
              </span>
            )}
            <span className="row-arrow"><IconChevron /></span>
          </div>
        </button>
      </div>

      {showCompareModal && (
        <SquadMatrixModal
          mode="compare"
          records={records}
          activeDate={activeDate || getTodayIso()}
          onClose={() => {
            setShowCompareModal(false);
            setCompareCount(getCompareSavedCount());
          }}
        />
      )}

      <div className="section-h">
        <div className="section-title">Techniciens</div>
        <div className="section-count" data-testid="text-count-employees">{filtered.length}</div>
      </div>

      {filtered.length === 0 ? (
        <div className="empty" data-testid="empty-search">
          <div className="empty-icon"><IconSearch /></div>
          <div className="empty-title">Aucun résultat</div>
          <div className="empty-sub">Vérifiez l'orthographe ou essayez une partie du nom.</div>
        </div>
      ) : (
        <div className="list" data-testid="list-employees">
          {filtered.map(name => {
            const isPinned = isSameEmployee(name, myProfile);
            return (
              <div className={`row row-with-star ${isPinned ? 'is-my-profile' : ''}`} key={name}>
                <button
                  type="button"
                  className="row-main-btn"
                  onClick={() => setSelected(name)}
                  data-testid={`row-employee-${name}`}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row-title">
                      {prettyName(name)}
                      {isPinned && <span className="me-badge" style={{ marginLeft: 8 }}>★ Moi</span>}
                    </div>
                    <div className="row-meta">
                      {countWeeks(records, name)} semaine(s) · {countActiveDays(records, name)} jour(s) actif(s)
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  className={`btn-star-profile ${isPinned ? 'is-pinned' : ''}`}
                  aria-label={isPinned ? `Retirer ${prettyName(name)} de mon profil` : `Épingler ${prettyName(name)} comme mon profil`}
                  title={isPinned ? 'Retirer des favoris' : 'Épingler comme mon profil'}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isPinned) {
                      setMyProfile(null);
                      showToast({ tone: 'info', message: 'Profil retiré des favoris', durationMs: 2400 });
                    } else {
                      setMyProfile(name);
                      showToast({ tone: 'success', message: `Profil épinglé : ${prettyName(name)}`, durationMs: 2800 });
                    }
                  }}
                >
                  {isPinned ? '★' : '☆'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

function searchHaystack(s: string): string {
  const pretty = prettyName(s);
  const parts = pretty.split(/\s+/);
  const reversed = parts.slice().reverse().join(' ');
  return `${s} ${pretty} ${reversed}`.toLowerCase();
}

function countWeeks(records: PlanningRecord[], name: string): number {
  const set = new Set<string>();
  for (const r of records) if (r.employee === name) set.add(r.weekLabel);
  return set.size;
}
function countActiveDays(records: PlanningRecord[], name: string): number {
  const dates = new Set<string>();
  for (const r of records) if (r.employee === name && r.time !== 'OFF' && r.date) dates.add(r.date);
  return dates.size;
}

function EmployeeDetail({ name, records, allRecords, onBack }: {
  name: string; records: PlanningRecord[]; allRecords?: PlanningRecord[]; onBack: () => void;
}) {
  useEffect(() => {
    setTimeout(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 50);
  }, [name]);

  const byWeek = useMemo(() => {
    const m = new Map<string, PlanningRecord[]>();
    for (const r of records) {
      if (!m.has(r.weekLabel)) m.set(r.weekLabel, []);
      m.get(r.weekLabel)!.push(r);
    }
    for (const [, arr] of m) arr.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
    return Array.from(m.entries()).sort((a, b) => a[1][0].date.localeCompare(b[1][0].date));
  }, [records]);

  const active = new Set(records.filter(r => r.time !== 'OFF').map(r => r.date)).size;
  const total = new Set(records.map(r => r.date)).size;

  const [openScene, setOpenScene] = useState<{ date: string; scene: string } | null>(null);
  const [openEmployee, setOpenEmployee] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [myProfile, setMyProfile] = useMyProfile();
  const isPinnedProfile = isSameEmployee(name, myProfile);

  useHistoryBack(Boolean(openScene), () => setOpenScene(null));
  useHistoryBack(Boolean(openEmployee), () => setOpenEmployee(null));

  const [viewMode, setViewMode] = useState<'calendar' | 'list'>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('sfx_indiv_view');
      if (saved === 'calendar' || saved === 'list') return saved;
    }
    return 'calendar';
  });

  const handleSetViewMode = (mode: 'calendar' | 'list') => {
    setViewMode(mode);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('sfx_indiv_view', mode);
    }
  };

  const handleExportIndiv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { exportEmployeePdf } = await import('./lib/exportPdf');
      await exportEmployeePdf(name, allRecords ?? records);
      showToast({ tone: 'success', message: `PDF généré pour ${prettyName(name)}` });
    } catch (e) {
      console.error('PDF export failed', e);
      showToast({ tone: 'error', message: 'Erreur lors de la génération du PDF.' });
    } finally {
      setExporting(false);
    }
  };

  const handleExportIcs = () => {
    const count = exportEmployeeIcs(name, records);
    if (count > 0) {
      showToast({ tone: 'success', message: `${count} shift${count > 1 ? 's' : ''} exporté${count > 1 ? 's' : ''} (.ics)` });
    } else {
      showToast({ tone: 'warn', message: 'Aucun shift travaillé à exporter.' });
    }
  };

  const employeeDates = useMemo(() => {
    const dSet = new Set<string>();
    for (const r of records) {
      if (r.date) dSet.add(r.date);
    }
    return Array.from(dSet).sort();
  }, [records]);

  const teamForOpen = useMemo(() => {
    if (!openScene || !allRecords) return [];
    if (!openScene.scene) return [];
    const dayRecs = allRecords.filter(r => r.date === openScene.date && r.time !== 'OFF');

    return dayRecs
      .filter(r => r.scene === openScene.scene)
      .sort((a, b) => {
        const timeA = getDisplayedSceneTime(a);
        const timeB = getDisplayedSceneTime(b);
        const rangeA = parseRange(timeA);
        const rangeB = parseRange(timeB);
        const startA = rangeA ? rangeA.start : 9999;
        const startB = rangeB ? rangeB.start : 9999;

        const isNightA = startA >= 18 * 60;
        const isNightB = startB >= 18 * 60;
        const isMaintA = !isNightA && isCascadeMaintenanceShift(openScene.scene, timeA);
        const isMaintB = !isNightB && isCascadeMaintenanceShift(openScene.scene, timeB);

        const tierA = isNightA ? 2 : (isMaintA ? 0 : 1);
        const tierB = isNightB ? 2 : (isMaintB ? 0 : 1);

        if (tierA !== tierB) {
          return tierA - tierB;
        }

        const timeDiff = compareShiftTimes(timeA, timeB);
        if (timeDiff !== 0) {
          return timeDiff;
        }

        return prettyName(a.employee).localeCompare(prettyName(b.employee), 'fr');
      });
  }, [openScene, allRecords]);

  const openSceneDayState = useMemo(() => {
    if (!openScene) return null;
    const dayRecs = records.filter(r => r.date === openScene.date);
    const isOff = dayRecs.length === 0 || dayRecs.every(r => r.time === 'OFF');
    const dayWorkingScenes = Array.from(new Set(dayRecs.filter(r => r.time !== 'OFF').map(r => r.scene).filter(Boolean)));
    return { isOff, dayWorkingScenes, dayRecs };
  }, [openScene, records]);

  const handleStepDay = (delta: number) => {
    if (!openScene || employeeDates.length === 0) return;
    const idx = employeeDates.indexOf(openScene.date);
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= employeeDates.length) return;
    const nextDate = employeeDates[nextIdx];

    // Find what the employee has on this date
    const dayRecs = records.filter(r => r.date === nextDate);
    const workingRecs = dayRecs.filter(r => r.time !== 'OFF');
    if (workingRecs.length > 0) {
      setOpenScene({ date: nextDate, scene: workingRecs[0].scene });
    } else {
      setOpenScene({ date: nextDate, scene: '' });
    }
  };

  if (openEmployee && allRecords) {
    return (
      <EmployeeDetail
        name={openEmployee}
        records={allRecords.filter(r => r.employee === openEmployee)}
        allRecords={allRecords}
        onBack={() => setOpenEmployee(null)}
      />
    );
  }

  if (openScene) {
    const curIdx = employeeDates.indexOf(openScene.date);
    const hasPrev = curIdx > 0;
    const hasNext = curIdx >= 0 && curIdx < employeeDates.length - 1;
    const isOff = !!openSceneDayState?.isOff;

    return (
      <SceneDetail
        scene={openScene.scene}
        date={openScene.date}
        team={teamForOpen}
        isOff={isOff}
        employeeName={name}
        availableScenes={openSceneDayState?.dayWorkingScenes}
        onSelectScene={(sc) => setOpenScene({ date: openScene.date, scene: sc })}
        onPrevDay={hasPrev ? () => handleStepDay(-1) : undefined}
        onNextDay={hasNext ? () => handleStepDay(1) : undefined}
        onBack={() => setOpenScene(null)}
        onViewEmployee={(emp) => setOpenEmployee(emp)}
      />
    );
  }

  const canOpenScene = !!allRecords;

  return (
    <div data-testid="panel-employee" className="employee-detail-panel">
      <div className="employee-back-row">
        <button className="btn-back" onClick={onBack} data-testid="btn-back-employees">
          <IconArrowLeft /> Retour
        </button>
      </div>
      <div className="employee-hero-card" style={{ marginTop: 0, marginBottom: 16 }}>
        <div className="employee-hero-row">
          <div className="employee-hero-identity">
            <div className="employee-hero-name" data-testid="text-employee-name">
              {prettyName(name)}
            </div>
            <div className="employee-hero-meta">
              <span className="hero-stat-pill">{active}/{total} jours travaillés</span>
              <span className="hero-stat-sub">sur {byWeek.length} semaine(s)</span>
            </div>
          </div>
          <div className="employee-hero-actions">
            <button
              type="button"
              className={`btn-star-hero ${isPinnedProfile ? 'is-pinned' : ''}`}
              aria-label={isPinnedProfile ? 'Retirer de mon profil' : 'Épingler comme mon profil'}
              title={isPinnedProfile ? 'Retirer de mon profil' : 'Épingler comme mon profil'}
              onClick={() => {
                if (isPinnedProfile) {
                  setMyProfile(null);
                  showToast({ tone: 'info', message: 'Profil retiré des favoris', durationMs: 2400 });
                } else {
                  setMyProfile(name);
                  showToast({ tone: 'success', message: `Profil épinglé : ${prettyName(name)}`, durationMs: 2800 });
                }
              }}
            >
              <span aria-hidden="true">{isPinnedProfile ? '★' : '☆'}</span>
              <span className="hero-btn-label-full">{isPinnedProfile ? 'Mon profil' : 'Épingler'}</span>
              <span className="hero-btn-label-short">{isPinnedProfile ? 'Profil' : 'Épingler'}</span>
            </button>
            <button
              type="button"
              className="btn-ics-export"
              data-testid="btn-export-ics"
              aria-label={`Exporter le planning de ${prettyName(name)} au format calendrier (.ics)`}
              title="Ajouter au calendrier (Apple / Google)"
              disabled={active === 0}
              onClick={handleExportIcs}
            >
              <IconCalendar />
              <span className="hero-btn-label-full">Agenda .ics</span>
              <span className="hero-btn-label-short">.ics</span>
            </button>
            <button
              type="button"
              className="btn-export-apple"
              data-testid="btn-export-indiv"
              aria-label={`Exporter le planning de ${prettyName(name)} en PDF`}
              title="Exporter en PDF"
              disabled={exporting || records.length === 0}
              onClick={handleExportIndiv}
            >
              <IconDownload />
              <span className="hero-btn-label-full">{exporting ? 'Génération…' : 'Export PDF'}</span>
              <span className="hero-btn-label-short">{exporting ? 'PDF…' : 'PDF'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* View Switcher: Calendrier vs Liste */}
      <div className="employee-view-toggle-bar">
        <div className="employee-view-toggle" role="tablist" aria-label="Mode d'affichage du planning">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'calendar'}
            className={`view-toggle-btn ${viewMode === 'calendar' ? 'active' : ''}`}
            onClick={() => handleSetViewMode('calendar')}
          >
            <IconCalendar />
            <span>Calendrier</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'list'}
            className={`view-toggle-btn ${viewMode === 'list' ? 'active' : ''}`}
            onClick={() => handleSetViewMode('list')}
          >
            <IconList />
            <span>Liste détaillée</span>
          </button>
        </div>
      </div>

      {viewMode === 'calendar' ? (
        <Suspense fallback={<div className="lazy-panel-loader"><div className="spinner" /></div>}>
          <EmployeeCalendarView
            byWeek={byWeek}
            allRecords={allRecords}
            onOpenScene={canOpenScene ? (sc, d) => setOpenScene({ date: d, scene: sc }) : undefined}
          />
        </Suspense>
      ) : (
        byWeek.map(([weekLabel, weekRecs]) => (
          <div className="week-block" key={weekLabel} data-testid={`week-${weekLabel}`}>
            <div className="week-head">
              <div className="week-name">{weekLabel}</div>
              <div className="week-range">
                {new Set(weekRecs.filter(r => r.time !== 'OFF').map(r => r.date)).size}/7 jours
              </div>
            </div>
            {(() => {
              const daysMap = new Map<string, PlanningRecord[]>();
              for (const r of weekRecs) {
                if (!daysMap.has(r.date)) daysMap.set(r.date, []);
                daysMap.get(r.date)!.push(r);
              }
              const days = Array.from(daysMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));
              return days.map(([dDate, dayRecs]) => (
                <DayCard
                  key={dDate}
                  date={dDate}
                  records={dayRecs}
                  allRecords={allRecords}
                  onOpenScene={canOpenScene ? (sc) => setOpenScene({ date: dDate, scene: sc }) : undefined}
                />
              ));
            })()}
          </div>
        ))
      )}
    </div>
  );
}

function DayCard({
  date,
  records,
  allRecords,
  onOpenScene,
}: {
  date: string;
  records: PlanningRecord[];
  allRecords?: PlanningRecord[];
  onOpenScene?: (scene: string) => void;
}) {
  const isOff = records.every(r => r.time === 'OFF');
  const first = records[0];
  const dayPart = date.split('-')[2] || date;
  const dayName = first?.day || 'lundi';
  const shiftTime = first?.shiftTime;
  const isMulti = records.length > 1 || (!!shiftTime && shiftTime !== first.time);

  const todayIso = getTodayIso();
  const isToday = date === todayIso;

  if (isOff) {
    return (
      <div className={`day-card ${isToday ? 'is-today' : ''}`} data-off="true" data-testid={`day-${date}`}>
        <div className="day-tag">
          <span className="d">{DAY_FR_SHORT[dayName] ?? dayName.slice(0, 3).toUpperCase()}</span>
          <span className="n">{dayPart}</span>
        </div>
        <div style={{ minWidth: 0, flex: 1, paddingLeft: 4 }}>
          <div className="day-scene off" data-testid={`scene-${date}`}>
            Repos / congé {isToday && <span className="badge-today">Aujourd'hui</span>}
          </div>
          <div className="row-meta" style={{ marginTop: 2, fontSize: '11px', color: 'var(--fg-dim)' }}>
            {formatDateLong(date)}
          </div>
        </div>
        <span className="time-pill off" data-testid={`time-${date}`}>
          OFF
        </span>
      </div>
    );
  }

  if (!isMulti) {
    const rec = first;
    const interactive = !!onOpenScene && !!rec.scene;
    let assocScenes: string[] | undefined;
    if (allRecords && isTrainingScene(rec.scene)) {
      const dayRecs = allRecords.filter(dr => dr.date === rec.date && dr.time !== 'OFF' && !isTrainingScene(dr.scene));
      const scenesOfDay = new Set<string>();
      for (const dr of dayRecs) {
        if (timesMatch(dr.time, rec.time, 5)) {
          let clean = cleanSceneName(dr.scene);
          if (clean && clean.toLowerCase() !== 'fo' && clean.toLowerCase() !== 'formation') {
            scenesOfDay.add(clean);
          }
        }
      }
      scenesOfDay.add('Formation autre');
      if (scenesOfDay.size > 0) assocScenes = Array.from(scenesOfDay).sort();
    }

    const scColor = getSceneColor(cleanSceneName(rec.scene));

    return (
      <div
        className={`day-card ${isToday ? 'is-today' : ''}`}
        data-off="false"
        data-interactive={interactive ? 'true' : 'false'}
        data-testid={`day-${rec.date}`}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-label={interactive ? `Voir l'équipe de ${cleanSceneName(rec.scene)} le ${formatDateLong(rec.date)}` : undefined}
        onClick={interactive ? () => onOpenScene!(rec.scene) : undefined}
        style={{
          '--scene-accent': scColor.accent,
          cursor: interactive ? 'pointer' : undefined,
        } as React.CSSProperties}
      >
        <div className="day-tag">
          <span className="d">{DAY_FR_SHORT[rec.day] ?? rec.day.slice(0, 3).toUpperCase()}</span>
          <span className="n">{dayPart}</span>
        </div>
        <div style={{ minWidth: 0, flex: 1, paddingLeft: 4 }}>
          <div className="day-scene" data-testid={`scene-${rec.date}`}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="day-scene-name" style={{ fontWeight: 700, fontSize: '15px' }}>
                {isTrainingScene(rec.scene) ? `🎓 ${formatDisplaySceneName(rec.scene)}` : formatDisplaySceneName(rec.scene)}
              </span>
              {rec.role && (
                <span
                  className={`role-pill ${rec.role.toLowerCase().includes('tech sfx') ? 'role-tech' : 'role-special'}`}
                  title={rec.role}
                >
                  {cleanRoleLabel(rec.role)}
                </span>
              )}
              {isToday && <span className="badge-today">Aujourd'hui</span>}
            </div>

            {isToday && (() => {
              const liveStatus = getShiftLiveStatus(rec.time);
              if (!liveStatus) return null;
              return (
                <div className={`ma3-cue-bar-wrapper state-${liveStatus.state}`}>
                  <div className="ma3-cue-bar-header">
                    <span className="ma3-cue-state-text">
                      <span className={`ma3-status-led led-${liveStatus.state}`} />
                      {liveStatus.label}
                    </span>
                    {liveStatus.timeRemaining && (
                      <span className="ma3-cue-timer">{liveStatus.timeRemaining}</span>
                    )}
                  </div>
                  {liveStatus.state === 'live' && (
                    <div className="ma3-cue-progress-track">
                      <div className="ma3-cue-progress-fill" style={{ width: `${liveStatus.progress}%` }} />
                    </div>
                  )}
                </div>
              );
            })()}
            {assocScenes && assocScenes.length > 0 && (
              <div style={{ fontSize: '0.82em', color: 'var(--muted)', marginTop: 2, fontWeight: 'normal' }}>
                Peut correspondre à {assocScenes.join(', ')}
              </div>
            )}
          </div>
          <div className="row-meta" style={{ marginTop: 2, fontSize: '11px', color: 'var(--fg-dim)' }}>
            {formatDateLong(rec.date)}
          </div>
        </div>
        <span
          className={timePillClass(rec.time, rec.scene, isTrainingScene(rec.scene))}
          data-testid={`time-${rec.date}`}
          aria-hidden={interactive ? 'true' : undefined}
        >
          {rec.time}
        </span>
      </div>
    );
  }



  // Multi-créneaux ou vacation globale distincte
  const primaryMultiColor = getSceneColor(cleanSceneName(first?.scene || '')).accent;
  return (
    <div
      className={`day-card multi-day-card ${isToday ? 'is-today' : ''}`}
      data-off="false"
      data-testid={`day-${date}`}
      style={{
        '--scene-accent': primaryMultiColor,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: 10,
        padding: '12px 14px',
      } as React.CSSProperties}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--border)', paddingBottom: 8, flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="day-tag" style={{ margin: 0 }}>
            <span className="d">{DAY_FR_SHORT[dayName] ?? dayName.slice(0, 3).toUpperCase()}</span>
            <span className="n">{dayPart}</span>
            <div className="day-date">{date.split('-').length === 3 ? `${date.split('-')[2]}/${date.split('-')[1]}` : date}</div>
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--fg)', textTransform: 'capitalize' }}>
                {formatDateLong(date)}
              </div>
              {isToday && <span className="badge-today">Aujourd'hui</span>}
            </div>

            <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>
              {records.length} créneau{records.length > 1 ? 'x' : ''}
            </div>
          </div>
        </div>
        {shiftTime && (
          <div
            style={{
              background: 'rgba(255, 255, 255, 0.08)',
              border: '1px solid var(--border)',
              padding: '4px 10px',
              borderRadius: 8,
              fontSize: 12.5,
              fontWeight: 600,
              color: 'var(--fg)',
              display: 'flex',
              alignItems: 'center',
              gap: 6
            }}
          >
            <span style={{ color: 'var(--fg-muted)', fontWeight: 500 }}>Journée :</span>
            <span style={{ fontFamily: 'var(--font-mono, monospace)', color: 'var(--accent)', fontWeight: 700 }}>{shiftTime}</span>
          </div>
        )}
      </div>

      {isToday && (() => {
        const targetTime = shiftTime || records[0]?.time;
        if (!targetTime) return null;
        const liveStatus = getShiftLiveStatus(targetTime);
        if (!liveStatus) return null;
        return (
          <div className={`ma3-cue-bar-wrapper state-${liveStatus.state}`} style={{ margin: '0 0 6px 0' }}>
            <div className="ma3-cue-bar-header">
              <span className="ma3-cue-state-text">
                <span className={`ma3-status-led led-${liveStatus.state}`} />
                {liveStatus.label}
              </span>
              {liveStatus.timeRemaining && (
                <span className="ma3-cue-timer">{liveStatus.timeRemaining}</span>
              )}
            </div>
            {liveStatus.state === 'live' && (
              <div className="ma3-cue-progress-track">
                <div className="ma3-cue-progress-fill" style={{ width: `${liveStatus.progress}%` }} />
              </div>
            )}
          </div>
        );
      })()}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>

        {records.map((rec, idx) => {
          const interactive = !!onOpenScene && !!rec.scene;
          let assocScenes: string[] | undefined;
          if (allRecords && isTrainingScene(rec.scene)) {
            const dayRecs = allRecords.filter(dr => dr.date === rec.date && dr.time !== 'OFF' && !isTrainingScene(dr.scene));
            const scenesOfDay = new Set<string>();
            for (const dr of dayRecs) {
              if (timesMatch(dr.time, rec.time, 5)) {
                let clean = cleanSceneName(dr.scene);
                if (clean && clean.toLowerCase() !== 'fo' && clean.toLowerCase() !== 'formation') {
                  scenesOfDay.add(clean);
                }
              }
            }
            scenesOfDay.add('Formation autre');
            if (scenesOfDay.size > 0) assocScenes = Array.from(scenesOfDay).sort();
          }

          return (
            <div
              key={`${rec.time}-${rec.scene}-${idx}`}
              onClick={interactive ? () => onOpenScene!(rec.scene) : undefined}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 10px',
                background: 'rgba(255, 255, 255, 0.03)',
                borderRadius: 8,
                borderLeft: `4px solid ${getSceneColor(cleanSceneName(rec.scene)).accent}`,
                cursor: interactive ? 'pointer' : 'default',
                gap: 8
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--fg)' }}>
                    {isTrainingScene(rec.scene) ? `🎓 ${formatDisplaySceneName(rec.scene)}` : formatDisplaySceneName(rec.scene)}
                  </span>
                  {rec.role && (
                    <span
                      className={`role-pill ${rec.role.toLowerCase().includes('tech sfx') ? 'role-tech' : 'role-special'}`}
                      title={rec.role}
                    >
                      {cleanRoleLabel(rec.role)}
                    </span>
                  )}
                </div>
                {assocScenes && assocScenes.length > 0 && (
                  <div style={{ fontSize: '0.82em', color: 'var(--muted)', marginTop: 2 }}>
                    Peut correspondre à {assocScenes.join(', ')}
                  </div>
                )}
              </div>
              <span className={timePillClass(rec.time, rec.scene, isTrainingScene(rec.scene))} style={{ margin: 0, flexShrink: 0 }}>
                {rec.time}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SceneDetail({
  scene,
  date,
  team,
  isOff = false,
  employeeName,
  availableScenes,
  onSelectScene,
  onPrevDay,
  onNextDay,
  onBack,
  onViewEmployee
}: {
  scene: string;
  date: string;
  team: PlanningRecord[];
  isOff?: boolean;
  employeeName?: string;
  availableScenes?: string[];
  onSelectScene?: (scene: string) => void;
  onPrevDay?: () => void;
  onNextDay?: () => void;
  onBack: () => void;
  onViewEmployee: (employee: string) => void;
}) {
  const cleanName = cleanSceneName(scene);
  const color = getSceneColor(cleanName);
  const [myProfile] = useMyProfile();

  const swipeHandlers = useHorizontalSwipe({
    onSwipeLeft: onNextDay,
    onSwipeRight: onPrevDay,
    enabled: Boolean(onNextDay || onPrevDay),
  });

  useEffect(() => {
    if (!onPrevDay && !onNextDay) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('.export-overlay')) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (e.key === 'ArrowLeft' && onPrevDay) {
        e.preventDefault();
        onPrevDay();
      } else if (e.key === 'ArrowRight' && onNextDay) {
        e.preventDefault();
        onNextDay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onPrevDay, onNextDay]);

  return (
    <div data-testid="panel-scene-detail" {...swipeHandlers}>
      {/* Top action row with Back + Day Navigation */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        marginBottom: 10,
        flexWrap: 'wrap'
      }}>
        <button className="btn-back" onClick={onBack} data-testid="btn-back-scenes">
          <IconArrowLeft /> Retour
        </button>

        {(onPrevDay !== undefined || onNextDay !== undefined) && (
          <div style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            background: 'var(--bg-1)',
            padding: '4px 6px',
            borderRadius: 'var(--r-md)',
            border: '1px solid var(--line)',
            boxShadow: 'var(--shadow-soft)'
          }}>
            <button
              type="button"
              className="btn-back"
              disabled={!onPrevDay}
              onClick={onPrevDay}
              data-testid="btn-prev-day"
              title="Jour précédent"
              style={{
                padding: '6px 12px',
                fontSize: '13px',
                opacity: onPrevDay ? 1 : 0.4,
                cursor: onPrevDay ? 'pointer' : 'not-allowed',
                boxShadow: 'none'
              }}
            >
              <IconArrowLeft />
              <span>Jour préc.</span>
            </button>

            <button
              type="button"
              className="btn-back"
              disabled={!onNextDay}
              onClick={onNextDay}
              data-testid="btn-next-day"
              title="Jour suivant"
              style={{
                padding: '6px 12px',
                fontSize: '13px',
                opacity: onNextDay ? 1 : 0.4,
                cursor: onNextDay ? 'pointer' : 'not-allowed',
                boxShadow: 'none'
              }}
            >
              <span>Jour suiv.</span>
              <IconArrowRight />
            </button>
          </div>
        )}
      </div>

      {/* Main card */}
      {isOff ? (
        <div
          className="card scene-detail-card"
          data-testid="scene-detail-off"
          style={{
            marginTop: 4,
            marginBottom: 16,
            padding: '24px 20px',
            borderLeft: '5px solid #475569',
            background: 'var(--bg-soft)',
            textAlign: 'center'
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <span style={{
              background: 'var(--on-bg)',
              color: 'var(--on-fg)',
              border: '1px solid var(--on-line)',
              padding: '6px 14px',
              borderRadius: '999px',
              fontSize: '14.5px',
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6
            }}>
              📅 {formatDateLong(date)}
            </span>
          </div>

          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: '16px 0'
          }}>
            <span
              className="time-pill off"
              style={{
                fontSize: '16px',
                padding: '8px 22px',
                borderRadius: '8px',
                letterSpacing: '0.05em'
              }}
            >
              OFF
            </span>
            <div style={{
              fontFamily: 'var(--font-display)',
              fontSize: '19px',
              fontWeight: 700,
              color: 'var(--fg)',
              marginTop: 4
            }}>
              Repos / Congé
            </div>
            <div style={{ fontSize: '13.5px', color: 'var(--fg-muted)', maxWidth: 360, lineHeight: 1.4 }}>
              {employeeName ? `${prettyName(employeeName)} n'a` : "Aucun"} service planifié ce jour.
            </div>
          </div>
        </div>
      ) : (
        <>
          <div
            className="modern-scene-card"
            style={{
              marginTop: 4,
              marginBottom: 16,
              '--scene-accent': color.accent
            } as React.CSSProperties}
          >
            <div className="modern-scene-head modern-scene-head-static" style={{ padding: '12px 16px' }}>
              <div className="modern-scene-info">
                <span className="modern-scene-accent-bar" style={{ background: color.accent }} aria-hidden="true" />
                <div className="modern-scene-title-block">
                  <div
                    className="modern-scene-name"
                    style={{ fontSize: 17 }}
                    data-testid="text-scene-name"
                  >
                    <span>{formatDisplaySceneName(scene)}</span>
                  </div>
                  <div className="modern-scene-amplitude">
                    {formatDateLong(date)}
                  </div>
                </div>
              </div>
              <div className="modern-scene-head-right">
                <span
                  className="modern-scene-badge"
                  style={{
                    background: `${color.accent}20`,
                    color: color.accent,
                    borderColor: `${color.accent}40`,
                  }}
                >
                  {team.length}
                </span>
              </div>
            </div>

            {/* Multiple scenes for technician on this day switcher if applicable */}
            {availableScenes && availableScenes.length > 1 && onSelectScene && (
              <div style={{ display: 'flex', gap: 6, padding: '10px 18px', borderBottom: '1px solid rgba(255,255,255,0.05)', flexWrap: 'wrap' }}>
                {availableScenes.map((sc) => {
                  const isCurrent = sc === scene;
                  const scCol = getSceneColor(cleanSceneName(sc));
                  return (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => onSelectScene(sc)}
                      style={{
                        padding: '4px 10px',
                        fontSize: '12.5px',
                        fontWeight: isCurrent ? 700 : 500,
                        borderRadius: '6px',
                        border: isCurrent ? `1.5px solid ${scCol.accent}` : '1px solid var(--line)',
                        background: isCurrent ? `${scCol.accent}25` : 'var(--bg-2)',
                        color: isCurrent ? 'var(--fg)' : 'var(--fg-muted)',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      {cleanSceneName(sc)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {team.length === 0 ? (
            <div className="empty"><div className="empty-title">Personne sur cette scène ce jour.</div></div>
          ) : (
            <div className="modern-scene-card" data-testid="list-team">
              {(() => {
                const sortedTeam = [...team].sort((a, b) => {
                  const timeA = getDisplayedSceneTime(a);
                  const timeB = getDisplayedSceneTime(b);
                  const tier = (tStr: string) => {
                    const rng = parseRange(tStr);
                    if (rng && rng.start >= 18 * 60) return 2;
                    if (isCascadeMaintenanceShift(scene, tStr)) return 0;
                    return 1;
                  };
                  const tierDiff = tier(timeA) - tier(timeB);
                  if (tierDiff !== 0) return tierDiff;
                  const timeDiff = compareShiftTimes(timeA, timeB);
                  if (timeDiff !== 0) return timeDiff;
                  return prettyName(a.employee).localeCompare(prettyName(b.employee), 'fr');
                });
                return sortedTeam.map((rec, rIdx) => {
                  const isFOVirtual = (rec as any).isFOVirtual;
                  const assocScenes = (rec as any).assocScenes;
                  const originalScene = (rec as any).originalScene;
                  const isFO = isTrainingScene(rec.scene) || isFOVirtual;

                  const displayedTime = getDisplayedSceneTime(rec);
                  const prevDisplayedTime = rIdx > 0 ? getDisplayedSceneTime(sortedTeam[rIdx - 1]) : '';
                  const range = parseRange(displayedTime);
                  const isNight = range ? range.start >= 18 * 60 : false;
                  const prevRange = rIdx > 0 ? parseRange(prevDisplayedTime) : null;
                  const prevIsNight = prevRange ? prevRange.start >= 18 * 60 : false;
                  const showNightHeader = isNight && !prevIsNight && rIdx > 0;

                  const isMaint = !isNight && isCascadeMaintenanceShift(scene, displayedTime);
                  const prevIsMaint = rIdx > 0 && !prevIsNight && isCascadeMaintenanceShift(scene, prevDisplayedTime);
                  const showMaintHeader = isMaint && !prevIsMaint;
                  const showAfterMaintShowHeader = !isMaint && prevIsMaint && !showNightHeader;
                  const isNewShiftGroup =
                    rIdx > 0 &&
                    !showMaintHeader &&
                    !showAfterMaintShowHeader &&
                    !showNightHeader &&
                    compareShiftTimes(prevDisplayedTime, displayedTime) !== 0;

                  const targetEmp = (rec as any).originalEmployeeName || rec.employee;
                  const isMe = isSameEmployee(targetEmp, myProfile);
                  const { last, first } = splitPrettyName(prettyName(rec.employee));
                  const cleanedRole = rec.role ? cleanRoleLabel(rec.role) : '';
                  const showRolePill = isFO || (!!cleanedRole && cleanedRole.toLowerCase() !== 'tech');

                  return (
                    <div key={`${rec.employee}-${rec.time}-${rec.scene}`}>
                      {showMaintHeader && (
                        <div className="maintenance-shift-divider">
                          <span>🔧 Maintenance</span>
                        </div>
                      )}
                      {showAfterMaintShowHeader && (
                        <div className="show-shift-divider">
                          <span>✨ Show</span>
                        </div>
                      )}
                      {showNightHeader && (
                        <div className="night-shift-divider">
                          <span>🌙 Équipe de nuit</span>
                        </div>
                      )}
                      <div
                        className={`compact-team-row is-clickable ${isNewShiftGroup ? 'is-shift-group-start' : ''} ${isMe ? 'is-my-profile' : ''}`}
                        role="button"
                        tabIndex={0}
                        data-testid={`team-${rec.employee}`}
                        aria-label={`Voir le planning de ${prettyName(rec.employee)}`}
                        onClick={() => onViewEmployee(targetEmp)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onViewEmployee(targetEmp);
                          }
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div className="team-name compact-name">
                            {isFOVirtual ? `🎓 ` : ''}
                            <span className="tech-name-last">{last}</span>
                            {first && <span className="tech-name-first"> {first}</span>}
                            {isMe && <span className="me-badge">★ Moi</span>}
                          </div>
                          {isFOVirtual && originalScene && (
                            <div className="team-meta compact-meta">
                              <span>En formation ({originalScene})</span>
                            </div>
                          )}
                        </div>
                        <div className="compact-right-group">
                          {showRolePill && (
                            <div className="compact-role-cell">
                              {isFO ? (
                                <span
                                  className="role-pill"
                                  style={{
                                    background: 'rgba(168, 85, 247, 0.16)',
                                    color: '#c084fc',
                                    borderColor: 'rgba(168, 85, 247, 0.4)',
                                  }}
                                  title={assocScenes && assocScenes.length > 0 ? `Peut correspondre à ${assocScenes.join(', ')}` : undefined}
                                >
                                  🎓 {rec.time && rec.shiftTime && rec.time !== rec.shiftTime ? `Séance ${rec.time}` : 'Formation'}
                                </span>
                              ) : (
                                <span
                                  className="role-pill"
                                  style={{
                                    background: getRoleBadgeStyle(rec.role || '').bg,
                                    color: getRoleBadgeStyle(rec.role || '').color,
                                    borderColor: getRoleBadgeStyle(rec.role || '').border,
                                  }}
                                  title={rec.role}
                                >
                                  {cleanedRole}
                                </span>
                              )}
                            </div>
                          )}
                          <span className={timePillClass(isFO && rec.shiftTime ? rec.shiftTime : rec.time, rec.scene, isFO)}>
                            {isFO && rec.shiftTime ? rec.shiftTime : rec.time}
                          </span>
                          <span className="compact-row-chevron" aria-hidden="true">›</span>
                        </div>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </>
      )}
    </div>
  );
}

type DailySearchResult =
  | {
      kind: 'scene';
      id: string;
      sceneKey: string;
      displayScene: string;
      accent: string;
      count: number;
      amplitude: string;
    }
  | {
      kind: 'tech';
      id: string;
      sceneKey: string;
      displayScene: string;
      accent: string;
      rawEmp: string;
      last: string;
      first: string;
      role: string;
      time: string;
      isMe: boolean;
    };

function DailyDateBar({
  records,
  date,
  onDateChange,
  searchOpen,
  searchValue = '',
  searchMatchCount = 0,
  searchResults = [],
  activeMatchIdx = 0,
  onPrevMatch,
  onNextMatch,
  onOpenSearch,
  onSearchChange,
  onCloseSearch,
  onPickResult,
  onOpenEmployee,
  searchInputRef,
}: {
  records: PlanningRecord[];
  date: string;
  onDateChange: (d: string) => void;
  searchOpen?: boolean;
  searchValue?: string;
  searchMatchCount?: number;
  searchResults?: DailySearchResult[];
  activeMatchIdx?: number;
  onPrevMatch?: () => void;
  onNextMatch?: () => void;
  onOpenSearch?: () => void;
  onSearchChange?: (val: string) => void;
  onCloseSearch?: () => void;
  onPickResult?: (item: DailySearchResult) => void;
  onOpenEmployee?: (rawEmp: string) => void;
  searchInputRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const dates = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) if (r.date) set.add(r.date);
    return Array.from(set).sort();
  }, [records]);

  useEffect(() => {
    if (dates.length === 0) return;
    if (!date || !dates.includes(date)) onDateChange(resolveDefaultDate(dates));
  }, [dates, date, onDateChange]);

  if (dates.length === 0) return null;

  const showSearchInput = Boolean(searchOpen || searchValue.trim());
  const hasQuery = Boolean(searchValue.trim());
  const clampedActive = searchResults.length > 0 ? Math.min(activeMatchIdx, searchResults.length - 1) : 0;

  return (
    <div className="daily-date-bar" data-testid="daily-date-bar">
      {!showSearchInput ? (
        <DatePicker
          dates={dates}
          date={date}
          records={records}
          onChange={onDateChange}
          hasSearchTrigger={Boolean(onOpenSearch)}
          searchActive={false}
          searchValue={searchValue}
          onToggleSearch={() => onOpenSearch?.()}
        />
      ) : (
        onSearchChange && (
          <div className="inline-daily-search-bar" role="search">
            <span className="inline-search-icon" aria-hidden="true">
              <IconSearch />
            </span>
            <NoAutofillSearchBox
              inputRef={searchInputRef}
              className="inline-daily-search-input"
              value={searchValue}
              onChange={onSearchChange}
              placeholder="Nom, rôle ou scène sur ce jour..."
              ariaLabel="Rechercher sur cette journée"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  onCloseSearch?.();
                } else if (e.key === 'ArrowDown' && searchResults.length > 0) {
                  e.preventDefault();
                  onNextMatch?.();
                } else if (e.key === 'ArrowUp' && searchResults.length > 0) {
                  e.preventDefault();
                  onPrevMatch?.();
                } else if (e.key === 'Enter' && searchResults.length > 0) {
                  e.preventDefault();
                  onPickResult?.(searchResults[clampedActive]);
                }
              }}
            />
            {hasQuery && (
              <span className={searchMatchCount > 0 ? 'search-match-badge' : 'search-no-match-badge'}>
                {searchMatchCount}
              </span>
            )}
            <button
              type="button"
              className="inline-daily-search-close"
              onClick={() => onCloseSearch?.()}
              aria-label="Fermer la recherche"
            >
              ✕
            </button>
          </div>
        )
      )}

      {showSearchInput && hasQuery && (
        <div className="daily-search-results-panel" role="listbox" aria-label="Résultats de recherche">
          {searchResults.length === 0 ? (
            <div className="daily-search-empty">
              <strong>Aucun technicien ou scène trouvé ce jour</strong>
              <span>Change de date ou utilise l’onglet Individuel</span>
            </div>
          ) : (
            searchResults.map((item, idx) => {
              const isActive = idx === clampedActive;
              if (item.kind === 'scene') {
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={`daily-search-result-row is-scene ${isActive ? 'is-active' : ''}`}
                    onClick={() => onPickResult?.(item)}
                  >
                    <span className="daily-search-dot" style={{ background: item.accent }} aria-hidden="true" />
                    <span className="daily-search-result-main">
                      <span className="daily-search-result-name">
                        <strong>{item.displayScene}</strong>
                        <span className="daily-search-kind-tag">Scène</span>
                      </span>
                      <span className="daily-search-result-meta">
                        {item.amplitude && <span className="daily-search-result-time">{item.amplitude}</span>}
                        <span>{item.count} tech{item.count > 1 ? 's' : ''}</span>
                      </span>
                    </span>
                    <span className="daily-search-go-arrow" aria-hidden="true">→</span>
                  </button>
                );
              }
              return (
                <div
                  key={item.id}
                  role="option"
                  aria-selected={isActive}
                  className={`daily-search-result-row is-tech ${isActive ? 'is-active' : ''}`}
                >
                  <button
                    type="button"
                    className="daily-search-result-hit"
                    onClick={() => onPickResult?.(item)}
                  >
                    <span className="daily-search-dot" style={{ background: item.accent }} aria-hidden="true" />
                    <span className="daily-search-result-main">
                      <span className="daily-search-result-name">
                        {item.isMe && <span className="daily-search-star" aria-hidden="true">★ </span>}
                        <strong>{item.last}</strong>
                        {item.first ? ` ${item.first}` : ''}
                      </span>
                      <span className="daily-search-result-meta">
                        <span
                          className="daily-search-scene-tag"
                          style={{
                            borderColor: `${item.accent}55`,
                            background: `${item.accent}1a`,
                            color: item.accent,
                          }}
                        >
                          {item.displayScene}
                        </span>
                        {item.role && <span className="daily-search-role-tag">{item.role}</span>}
                        {item.time && <span className="daily-search-result-time">{item.time}</span>}
                      </span>
                    </span>
                  </button>
                  {onOpenEmployee && (
                    <button
                      type="button"
                      className="daily-search-fiche-btn"
                      aria-label={`Ouvrir le planning individuel de ${item.last}${item.first ? ` ${item.first}` : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenEmployee(item.rawEmp);
                      }}
                    >
                      Fiche
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

const DailyPanel = memo(function DailyPanel({
  records,
  date,
  onDateChange: _onDateChange,
  jumpSceneReq,
  homeSeq,
  onOpenWeather,
}: {
  records: PlanningRecord[];
  date: string;
  onDateChange: (d: string) => void;
  jumpSceneReq?: { scene: string; seq: number } | null;
  homeSeq?: number;
  onOpenWeather?: () => void;
}) {
  const [selectedEmployee, setSelectedEmployee] = useState<string | null>(null);
  const scrollPos = useRef(0);
  const [showExport, setShowExport] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [dailySearch, setDailySearch] = useState('');
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchInputRef = useRef<HTMLDivElement>(null);
  const [timelineCollapsed, setTimelineCollapsed] = useState<boolean>(true);
  const [collapsedScenes, setCollapsedScenes] = useState<Set<string>>(() => new Set());
  const [highlightedScene, setHighlightedScene] = useState<string | null>(null);
  const [highlightedRowKey, setHighlightedRowKey] = useState<string | null>(null);
  const highlightRowTimerRef = useRef<number | null>(null);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [onlyActiveNow, setOnlyActiveNow] = useState(false);
  const [myProfile] = useMyProfile();
  const [todayWeather, setTodayWeather] = useState<DailyWeatherSummary | null>(null);
  const isViewingToday = date === getTodayIso();

  useEffect(() => {
    if (!isViewingToday) return;
    let active = true;
    fetchDlpWeather(false)
      .then(data => {
        if (active) setTodayWeather(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isViewingToday]);

  const dailyWindAlert = isViewingToday ? getDailyWindPeakAlert(todayWeather) : null;

  useEffect(() => {
    if (!homeSeq) return;
    setSelectedEmployee(null);
    setShowExport(false);
    setShowMap(false);
    setDailySearch('');
    setSearchExpanded(false);
    setOnlyActiveNow(false);
  }, [homeSeq]);

  useEffect(() => {
    if (!jumpSceneReq) return;
    const { scene } = jumpSceneReq;
    setSelectedEmployee(null);
    setOnlyActiveNow(false);
    setCollapsedScenes(prev => {
      if (!prev.has(scene)) return prev;
      const next = new Set(prev);
      next.delete(scene);
      return next;
    });
    setHighlightedScene(scene);
    const hlTimer = window.setTimeout(() => {
      setHighlightedScene(cur => (cur === scene ? null : cur));
    }, 1500);
    const scTimer = window.setTimeout(() => {
      const el = document.querySelector(`[data-testid="scene-group-${scene}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 70);
    return () => {
      window.clearTimeout(hlTimer);
      window.clearTimeout(scTimer);
    };
  }, [jumpSceneReq]);

  const availableDates = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) if (r.date) set.add(r.date);
    return Array.from(set).sort();
  }, [records]);

  const stepDate = useCallback((delta: number) => {
    const idx = availableDates.indexOf(date);
    if (idx === -1) return;
    const nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < availableDates.length) {
      _onDateChange(availableDates[nextIdx]);
    }
  }, [availableDates, date, _onDateChange]);

  const dailySwipeHandlers = useHorizontalSwipe({
    onSwipeLeft: () => stepDate(1),
    onSwipeRight: () => stepDate(-1),
    enabled: !selectedEmployee && !showExport && !showMap && availableDates.length > 1,
  });

  useEffect(() => {
    setCollapsedScenes(new Set());
    setActiveMatchIdx(0);
  }, [date]);

  useEffect(() => {
    setActiveMatchIdx(0);
  }, [dailySearch]);

  const toggleTimeline = () => {
    setTimelineCollapsed(prev => !prev);
  };

  const jumpToScene = (scene: string) => {
    if (collapsedScenes.has(scene)) {
      toggleSceneCollapse(scene);
    }
    setHighlightedScene(scene);
    window.setTimeout(() => {
      setHighlightedScene(cur => (cur === scene ? null : cur));
    }, 1500);
    const el = document.querySelector(`[data-testid="scene-group-${scene}"]`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const toggleSceneCollapse = (sceneKey: string) => {
    setCollapsedScenes(prev => {
      const next = new Set(prev);
      if (next.has(sceneKey)) next.delete(sceneKey);
      else next.add(sceneKey);
      return next;
    });
  };

  const handleOpenSearch = useCallback(() => {
    setSearchExpanded(true);
    setTimeout(() => {
      searchInputRef.current?.focus();
    }, 40);
  }, []);

  const handleCloseSearch = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    setDailySearch('');
    setSearchExpanded(false);
    setActiveMatchIdx(0);
    searchInputRef.current?.blur();
  }, []);

  const handleSelectEmployee = useCallback((emp: string) => {
    scrollPos.current = window.scrollY;
    setSelectedEmployee(emp);
  }, []);

  const handleBackFromEmployee = useCallback(() => {
    setSelectedEmployee(null);
    setTimeout(() => {
      window.scrollTo({ top: scrollPos.current, behavior: 'instant' });
    }, 0);
  }, []);

  useHistoryBack(Boolean(selectedEmployee), handleBackFromEmployee);
  useHistoryBack(showExport, () => setShowExport(false));
  useHistoryBack(searchExpanded, () => handleCloseSearch());

  useEffect(() => {
    return () => {
      if (highlightRowTimerRef.current !== null) {
        window.clearTimeout(highlightRowTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (selectedEmployee || showExport) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('.export-overlay')) return;
      const target = e.target as HTMLElement | null;
      const inEditable = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        handleOpenSearch();
        return;
      }
      if (inEditable) return;
      if (e.key === '/') {
        e.preventDefault();
        handleOpenSearch();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepDate(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepDate(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedEmployee, showExport, handleOpenSearch, stepDate]);



  const allWorkingForDate = useMemo(() => {
    return records.filter(r => r.date === date && r.time !== 'OFF').sort((a, b) => {
      const byScene = a.scene.localeCompare(b.scene, 'fr');
      if (byScene !== 0) return byScene;
      return prettyName(a.employee).localeCompare(prettyName(b.employee), 'fr');
    });
  }, [records, date]);

  const uniqueTechs = useMemo(() => {
    return new Set(allWorkingForDate.map(r => r.employee)).size;
  }, [allWorkingForDate]);

  const searchMatchingEmployees = useMemo(() => {
    const q = dailySearch.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (!q) return new Set<string>();
    const matches = new Set<string>();
    for (const r of allWorkingForDate) {
      const cleanEmp = prettyName(r.employee).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      if (cleanEmp.includes(q)) {
        matches.add(r.employee);
      }
    }
    return matches;
  }, [allWorkingForDate, dailySearch]);

  const isSearching = !!dailySearch.trim();

  const byScene = useMemo(() => {
    const dateToScenes = new Map<string, Array<{ time: string, clean: string }>>();
    for (const r of records) {
      if (r.time !== 'OFF' && !isTrainingScene(r.scene)) {
        let clean = cleanSceneName(r.scene);
        if (clean && clean.toLowerCase() !== 'fo' && clean.toLowerCase() !== 'formation') {
          if (!dateToScenes.has(r.date)) dateToScenes.set(r.date, []);
          dateToScenes.get(r.date)!.push({ time: r.time, clean });
        }
      }
    }

    const groups = new Map<string, Array<PlanningRecord & { assocScenes?: string[] }>>();
    for (const rec of allWorkingForDate) {
      let groupName = cleanSceneName(rec.scene);
      let displayName = prettyName(rec.employee);

      let assocScenes: string[] | undefined;

      if (isTrainingScene(rec.scene)) {
        groupName = 'Formations';
        if (rec.scene.toLowerCase() !== 'formation' && rec.scene.toLowerCase() !== 'fo') {
          let detail = rec.scene.replace(/^(formation|fo)\s*(-\s*)?/i, '');
          detail = cleanSceneName(detail);
          if (detail) displayName = `${displayName} (${detail})`;
        }
        const scenesOfDate = dateToScenes.get(rec.date) || [];
        const matched = new Set<string>();
        for (const sc of scenesOfDate) {
          if (timesMatch(sc.time, rec.time, 5)) matched.add(sc.clean);
        }
        matched.add('Formation autre');
        if (matched.size > 0) assocScenes = Array.from(matched).sort();
      }

      if (!groups.has(groupName)) groups.set(groupName, []);
      // We pass a cloned record with the updated display name so the UI shows it
      groups.get(groupName)!.push({ ...rec, employee: displayName, assocScenes, originalEmployeeName: rec.employee } as any);
    }

    // Sort technicians inside each scene group:
    // 1. Cascade Maintenance (12:00-21:00) -> Day/Show (< 18:00) -> Night (>= 18:00)
    // 2. Similar shift times grouped together (start time, then end time in 5-min buckets)
    // 3. Name alphabetical
    for (const [groupName, teamList] of groups.entries()) {
      teamList.sort((a, b) => {
        const timeA = getDisplayedSceneTime(a);
        const timeB = getDisplayedSceneTime(b);
        const rangeA = parseRange(timeA);
        const rangeB = parseRange(timeB);
        const startA = rangeA ? rangeA.start : 9999;
        const startB = rangeB ? rangeB.start : 9999;

        const isNightA = startA >= 18 * 60;
        const isNightB = startB >= 18 * 60;
        const isMaintA = !isNightA && isCascadeMaintenanceShift(groupName, timeA);
        const isMaintB = !isNightB && isCascadeMaintenanceShift(groupName, timeB);

        const tierA = isNightA ? 2 : (isMaintA ? 0 : 1);
        const tierB = isNightB ? 2 : (isMaintB ? 0 : 1);

        if (tierA !== tierB) {
          return tierA - tierB;
        }

        const timeDiff = compareShiftTimes(timeA, timeB);
        if (timeDiff !== 0) {
          return timeDiff;
        }

        return prettyName(a.employee).localeCompare(prettyName(b.employee), 'fr');
      });
    }

    return Array.from(groups.entries()).sort((a, b) => {
      const aFO = isTrainingScene(a[0]);
      const bFO = isTrainingScene(b[0]);
      if (aFO && !bFO) return 1;
      if (!aFO && bFO) return -1;
      // Sort by team size descending (biggest teams first)
      const countDiff = b[1].length - a[1].length;
      if (countDiff !== 0) return countDiff;
      return a[0].localeCompare(b[0], 'fr');
    });
  }, [allWorkingForDate, records]);

  // Live clock for playhead needle
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const updateNow = () => setNowMs(Date.now());
    const iv = setInterval(updateNow, 30000);
    const onVisibility = () => {
      if (!document.hidden) updateNow();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const timelineData = useMemo(() => {
    if (byScene.length === 0) return null;

    let minStart = Infinity;
    let maxEnd = -Infinity;

    interface SceneSpan {
      scene: string;
      cleanName: string;
      displayName: string;
      techCount: number;
      accent: string;
      minS: number;
      maxE: number;
      segments: Array<{ start: number; end: number }>;
      startLabel: string;
      endLabel: string;
    }

    const fmtMin = (m: number) => {
      const norm = ((m % 1440) + 1440) % 1440;
      const hh = Math.floor(norm / 60).toString().padStart(2, '0');
      const mm = (norm % 60).toString().padStart(2, '0');
      return `${hh}:${mm}`;
    };

    const spans: SceneSpan[] = [];

    for (const [scene, recs] of byScene) {
      let sMin = Infinity;
      let sMax = -Infinity;
      const rawIntervals: Array<{ start: number; end: number }> = [];

      for (const r of recs) {
        const tStr = (r as PlanningRecord & { shiftTime?: string }).shiftTime || r.time;
        const rng = parseRange(tStr);
        if (!rng) continue;
        const s = rng.start;
        let e = rng.end;
        if (e <= s) e += 24 * 60; // overnight shift
        if (s < sMin) sMin = s;
        if (e > sMax) sMax = e;
        rawIntervals.push({ start: s, end: e });
      }

      if (sMin < Infinity && sMax > -Infinity) {
        if (sMin < minStart) minStart = sMin;
        if (sMax > maxEnd) maxEnd = sMax;

        // Merge overlapping intervals for this scene
        rawIntervals.sort((a, b) => a.start - b.start);
        const merged: Array<{ start: number; end: number }> = [];
        for (const iv of rawIntervals) {
          if (merged.length === 0) {
            merged.push({ ...iv });
          } else {
            const last = merged[merged.length - 1];
            if (iv.start <= last.end + 15) {
              last.end = Math.max(last.end, iv.end);
            } else {
              merged.push({ ...iv });
            }
          }
        }

        const clean = cleanSceneName(scene);
        const display = formatDisplaySceneName(scene);
        const color = getSceneColor(clean);
        spans.push({
          scene,
          cleanName: clean,
          displayName: display,
          techCount: recs.length,
          accent: color.accent,
          minS: sMin,
          maxE: sMax,
          segments: merged,
          startLabel: fmtMin(sMin),
          endLabel: fmtMin(sMax),
        });
      }
    }

    if (minStart === Infinity || maxEnd <= minStart) return null;

    // Sort tracks chronologically by start time so the ruler flows naturally from left to right
    spans.sort((a, b) => a.minS - b.minS || a.maxE - b.maxE);

    const totalSpan = maxEnd - minStart;

    // Playhead calculation (active ONLY when real current timestamp falls within [date + minStart, date + maxEnd])
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    let showPlayhead = false;
    let effNow = -1;
    let playheadPct = 0;

    if (dateMatch) {
      const y = Number(dateMatch[1]);
      const m = Number(dateMatch[2]);
      const d = Number(dateMatch[3]);
      const shiftStartMs = new Date(y, m - 1, d, 0, minStart, 0, 0).getTime();
      const shiftEndMs = new Date(y, m - 1, d, 0, maxEnd, 0, 0).getTime();

      if (nowMs >= shiftStartMs && nowMs <= shiftEndMs) {
        showPlayhead = true;
        const dayStartDate = new Date(y, m - 1, d, 0, 0, 0, 0);
        const nowDate = new Date(nowMs);
        const dstDeltaMin = dayStartDate.getTimezoneOffset() - nowDate.getTimezoneOffset();
        effNow = (nowMs - dayStartDate.getTime()) / 60_000 + dstDeltaMin;
        playheadPct = Math.max(0, Math.min(100, ((effNow - minStart) / totalSpan) * 100));
      }
    }

    const clampedBadgePct = Math.max(12, Math.min(88, playheadPct));

    // Fine 1-hour ruler graduations + major labeled ticks (every 2h or 3h)
    const stepHours = totalSpan > 14 * 60 ? 3 : 2;
    const firstWholeHour = Math.ceil(minStart / 60) * 60;
    const ticks: Array<{ pct: number; label: string; isMajor: boolean; showLabel: boolean; showGrid: boolean }> = [];

    for (let m = firstWholeHour; m <= maxEnd; m += 60) {
      const pct = ((m - minStart) / totalSpan) * 100;
      if (pct < 2.5 || pct > 97.5) continue;
      const normMin = ((m % 1440) + 1440) % 1440;
      const normH = Math.floor(normMin / 60);
      const isMajor = normH % stepHours === 0;

      // Avoid colliding with left/right bound badges (08:30 / 01:30) or with the live playhead pill (only when shown)
      const farFromBounds = pct >= 16 && pct <= 84;
      const farFromPlayhead = !showPlayhead || Math.abs(pct - clampedBadgePct) >= 14;

      ticks.push({
        pct,
        label: `${normH.toString().padStart(2, '0')}h`,
        isMajor,
        showLabel: isMajor && farFromBounds && farFromPlayhead,
        showGrid: isMajor && pct >= 7 && pct <= 93,
      });
    }

    const startOccluded = showPlayhead && clampedBadgePct < 22;
    const endOccluded = showPlayhead && clampedBadgePct > 78;
    const nowDate = new Date(nowMs);
    const nowLabel = `${nowDate.getHours().toString().padStart(2, '0')}:${nowDate.getMinutes().toString().padStart(2, '0')}`;

    // Greedy interval bin-packing for compact Gantt lanes
    const laneGap = Math.max(40, totalSpan * 0.04);
    const lanes: SceneSpan[][] = [];
    for (const sp of spans) {
      let placed = false;
      for (const lane of lanes) {
        const last = lane[lane.length - 1];
        if (last.maxE + laneGap <= sp.minS) {
          lane.push(sp);
          placed = true;
          break;
        }
      }
      if (!placed) {
        lanes.push([sp]);
      }
    }

    const activeScenesCount = showPlayhead
      ? spans.filter(sp => sp.segments.some(seg => effNow >= seg.start && effNow <= seg.end)).length
      : 0;

    return {
      minStart,
      maxEnd,
      totalSpan,
      minLabel: fmtMin(minStart),
      maxLabel: fmtMin(maxEnd),
      spans,
      lanes,
      activeScenesCount,
      ticks,
      showPlayhead,
      effNow,
      playheadPct,
      startOccluded,
      endOccluded,
      nowLabel,
    };
  }, [byScene, date, nowMs]);






  useEffect(() => {
    if (!timelineData?.showPlayhead && onlyActiveNow) {
      setOnlyActiveNow(false);
    }
  }, [timelineData?.showPlayhead, onlyActiveNow]);

  const activeNowCount = useMemo(() => {
    if (!timelineData?.showPlayhead) return 0;
    const activeSet = new Set<string>();
    for (const [, recs] of byScene) {
      for (const rec of recs) {
        const tStr = (rec as PlanningRecord & { shiftTime?: string }).shiftTime || rec.time;
        const rng = parseRange(tStr);
        if (!rng) continue;
        const s = rng.start;
        const e = rng.end <= s ? rng.end + 1440 : rng.end;
        if (timelineData.effNow >= s && timelineData.effNow <= e) {
          const rawEmp = (rec as PlanningRecord & { originalEmployeeName?: string }).originalEmployeeName || rec.employee;
          activeSet.add(rawEmp);
        }
      }
    }
    return activeSet.size;
  }, [byScene, timelineData?.showPlayhead, timelineData?.effNow]);

  const displayedByScene = useMemo(() => {
    if (!onlyActiveNow || !timelineData?.showPlayhead) return byScene;
    const effNow = timelineData.effNow;
    const filtered: typeof byScene = [];
    for (const [scene, recs] of byScene) {
      const activeRecs = recs.filter(rec => {
        const tStr = (rec as PlanningRecord & { shiftTime?: string }).shiftTime || rec.time;
        const rng = parseRange(tStr);
        if (!rng) return false;
        const s = rng.start;
        const e = rng.end <= s ? rng.end + 1440 : rng.end;
        return effNow >= s && effNow <= e;
      });
      if (activeRecs.length > 0) filtered.push([scene, activeRecs]);
    }
    return filtered;
  }, [byScene, onlyActiveNow, timelineData?.showPlayhead, timelineData?.effNow]);

  const dailySearchResults = useMemo<DailySearchResult[]>(() => {
    const q = dailySearch.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (!q) return [];
    const results: DailySearchResult[] = [];
    const fmtMinClock = (m: number) => {
      const norm = ((m % 1440) + 1440) % 1440;
      return `${Math.floor(norm / 60).toString().padStart(2, '0')}:${(norm % 60).toString().padStart(2, '0')}`;
    };
    const normalizeStr = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

    for (const [scene, recs] of byScene) {
      const displayScene = formatDisplaySceneName(scene);
      const cleanScene = cleanSceneName(scene);
      const accent = getSceneColor(cleanScene).accent;
      if (normalizeStr(displayScene).includes(q) || normalizeStr(cleanScene).includes(q)) {
        let sMin = Infinity;
        let sMax = -Infinity;
        for (const r of recs) {
          const rng = parseRange(getDisplayedSceneTime(r));
          if (!rng) continue;
          const s = rng.start;
          const e = rng.end <= s ? rng.end + 1440 : rng.end;
          if (s < sMin) sMin = s;
          if (e > sMax) sMax = e;
        }
        results.push({
          kind: 'scene',
          id: `scene-${scene}`,
          sceneKey: scene,
          displayScene,
          accent,
          count: recs.length,
          amplitude: sMin < Infinity && sMax > -Infinity ? `${fmtMinClock(sMin)}–${fmtMinClock(sMax)}` : '',
        });
      }
    }

    for (const [scene, recs] of byScene) {
      const displayScene = formatDisplaySceneName(scene);
      const accent = getSceneColor(cleanSceneName(scene)).accent;
      for (const rec of recs) {
        const rawEmp = (rec as PlanningRecord & { originalEmployeeName?: string }).originalEmployeeName || rec.employee;
        const prettyEmp = prettyName(rec.employee);
        const cleanedRole = rec.role ? cleanRoleLabel(rec.role) : '';
        const showRole = cleanedRole && cleanedRole.toLowerCase() !== 'tech' ? cleanedRole : '';
        const hay = `${normalizeStr(prettyEmp)} ${normalizeStr(rawEmp)} ${normalizeStr(showRole)}`;
        if (hay.includes(q)) {
          const { last, first } = splitPrettyName(prettyEmp);
          const dispTime = getDisplayedSceneTime(rec);
          results.push({
            kind: 'tech',
            id: `tech-${scene}-${rawEmp}-${dispTime}`,
            sceneKey: scene,
            displayScene,
            accent,
            rawEmp,
            last,
            first,
            role: showRole,
            time: dispTime,
            isMe: isSameEmployee(rawEmp, myProfile),
          });
        }
      }
    }

    return results;
  }, [byScene, dailySearch, myProfile]);

  const stepSearchMatch = useCallback((delta: number) => {
    if (dailySearchResults.length <= 1) return;
    setActiveMatchIdx(prev => (prev + delta + dailySearchResults.length) % dailySearchResults.length);
  }, [dailySearchResults.length]);

  const handlePickSearchResult = useCallback((item: DailySearchResult) => {
    setDailySearch('');
    setSearchExpanded(false);
    setActiveMatchIdx(0);
    searchInputRef.current?.blur();

    if (onlyActiveNow) {
      setOnlyActiveNow(false);
    }

    setCollapsedScenes(prev => {
      if (!prev.has(item.sceneKey)) return prev;
      const next = new Set(prev);
      next.delete(item.sceneKey);
      return next;
    });

    if (item.kind === 'scene') {
      window.setTimeout(() => jumpToScene(item.sceneKey), 60);
      return;
    }

    const rowKey = `${item.sceneKey}||${item.rawEmp}`;
    setHighlightedRowKey(rowKey);
    if (highlightRowTimerRef.current !== null) {
      window.clearTimeout(highlightRowTimerRef.current);
    }
    highlightRowTimerRef.current = window.setTimeout(() => {
      setHighlightedRowKey(cur => (cur === rowKey ? null : cur));
    }, 2200);

    window.setTimeout(() => {
      const target = Array.from(document.querySelectorAll('[data-search-row-key]')).find(
        el => el.getAttribute('data-search-row-key') === rowKey
      );
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        const sceneEl = document.querySelector(`[data-testid="scene-group-${item.sceneKey}"]`);
        if (sceneEl) sceneEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 70);
  }, [onlyActiveNow]);

  const allScenesCollapsed = useMemo(() => {
    if (displayedByScene.length === 0) return false;
    return displayedByScene.every(([scene]) => collapsedScenes.has(scene));
  }, [displayedByScene, collapsedScenes]);

  const myTodayScenes = useMemo(() => {
    const set = new Set<string>();
    if (!myProfile) return set;
    for (const [scene, recs] of byScene) {
      if (recs.some(rec => {
        const rawEmp = (rec as PlanningRecord & { originalEmployeeName?: string }).originalEmployeeName || rec.employee;
        return isSameEmployee(rawEmp, myProfile);
      })) {
        set.add(scene);
      }
    }
    return set;
  }, [byScene, myProfile]);

  const toggleAllScenes = useCallback(() => {
    setCollapsedScenes(prev => {
      const everyCollapsed = displayedByScene.length > 0 && displayedByScene.every(([scene]) => prev.has(scene));
      if (everyCollapsed) return new Set();
      return new Set(displayedByScene.map(([scene]) => scene));
    });
  }, [displayedByScene]);

  if (selectedEmployee) {
    return (
      <EmployeeDetail
        name={selectedEmployee}
        records={records.filter(r => r.employee === selectedEmployee)}
        allRecords={records}
        onBack={handleBackFromEmployee}
      />
    );
  }

  return (
    <>
      {(searchExpanded || Boolean(dailySearch.trim())) && (
        <div
          className="daily-search-backdrop"
          onClick={() => handleCloseSearch()}
          aria-hidden="true"
        />
      )}
      <div className="main-date-bar">
        <DailyDateBar
          records={records}
          date={date}
          onDateChange={_onDateChange}
          searchOpen={searchExpanded}
          searchValue={dailySearch}
          searchMatchCount={dailySearchResults.length}
          searchResults={dailySearchResults}
          activeMatchIdx={activeMatchIdx}
          onPrevMatch={() => stepSearchMatch(-1)}
          onNextMatch={() => stepSearchMatch(1)}
          onOpenSearch={handleOpenSearch}
          onSearchChange={setDailySearch}
          onCloseSearch={handleCloseSearch}
          onPickResult={handlePickSearchResult}
          onOpenEmployee={(emp) => {
            handleCloseSearch();
            handleSelectEmployee(emp);
          }}
          searchInputRef={searchInputRef}
        />
      </div>
      <div data-testid="panel-daily" className="modern-daily-panel" {...dailySwipeHandlers}>
        <div className="modern-daily-header">
          <div className="modern-daily-compact-bar">
            {(() => {
              const parts = formatDateParts(date);
              const isTodayDate = date === getTodayIso();
              return (
                <>
                  <h1 className="modern-daily-date">
                    {isTodayDate && <span className="modern-today-inline-dot" title="Aujourd'hui" aria-hidden="true" />}
                    {parts ? (
                      <>
                        <span className="modern-daily-weekday">{parts.dayName}</span>{' '}
                        <span className="modern-daily-daynum">{parts.dayNum}</span>{' '}
                        <span className="modern-daily-month">{parts.monthName}</span>{' '}
                        <span className="modern-daily-year">{parts.year}</span>
                      </>
                    ) : (
                      formatDateLong(date)
                    )}
                  </h1>
                  <div className="modern-daily-meta-row">
                    <div className="modern-presence-chip" title={`${uniqueTechs} techniciens présents sur cette journée`}>
                      <span className="modern-pulse-dot" />
                      <span className="modern-presence-count">{uniqueTechs}</span>
                      <span className="modern-presence-label modern-presence-label-full">présents</span>
                      <span className="modern-presence-label modern-presence-label-short">prés.</span>
                    </div>
                    {dailyWindAlert && (
                      <button
                        type="button"
                        className={`modern-wind-alert-pill is-wind-${dailyWindAlert.severity}`}
                        data-testid="daily-wind-alert-pill"
                        onClick={onOpenWeather}
                        title={`Alerte vent (${dailyWindAlert.severity === 'critical' ? '> 54 km/h' : '> 45 km/h'}) aujourd'hui : rafales jusqu'à ${dailyWindAlert.peakKmh} km/h (${dailyWindAlert.hourLabel}) · Provenance : ${dailyWindAlert.direction} · Souffle vers : ${dailyWindAlert.blowCardinal} — Cliquer pour ouvrir Météo & Vent`}
                      >
                        <span aria-hidden="true">⚠</span>
                        <span>{dailyWindAlert.peakKmh} km/h · {dailyWindAlert.hourLabel}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="modern-btn-map"
                      data-testid="btn-open-map"
                      aria-label="Ouvrir la carte des scènes"
                      onClick={() => setShowMap(true)}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                        <circle cx="12" cy="10" r="3" />
                      </svg>
                      <span>Carte</span>
                    </button>
                    <button
                      type="button"
                      className="modern-btn-export"
                      data-testid="btn-export-pdf"
                      aria-label="Exporter en PDF"
                      onClick={() => setShowExport(true)}
                    >
                      <IconDownload />
                      <span className="modern-btn-export-text-full">Exporter PDF</span>
                      <span className="modern-btn-export-text-short">PDF</span>
                    </button>
                  </div>
                </>
              );
            })()}
          </div>

          {timelineData && (
            <div
              className={`daily-timecode-ruler ${timelineCollapsed ? 'is-collapsed' : ''}`}
              aria-label="Amplitude horaire de la journée"
              role={timelineCollapsed ? 'button' : undefined}
              tabIndex={timelineCollapsed ? 0 : undefined}
              aria-expanded={!timelineCollapsed}
              onClick={() => {
                if (timelineCollapsed) toggleTimeline();
              }}
              onKeyDown={(e) => {
                if (timelineCollapsed && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  toggleTimeline();
                }
              }}
            >
              <div
                className="tc-ruler-header"
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  if (!timelineCollapsed) {
                    e.stopPropagation();
                    toggleTimeline();
                  }
                }}
              >
                <div className="tc-ruler-summary">
                  <span className="tc-ruler-title">Amplitude</span>
                  <span className="tc-ruler-range">{timelineData.minLabel}–{timelineData.maxLabel}</span>
                  {timelineData.showPlayhead ? (
                    <span className="tc-ruler-active-pill">
                      {timelineData.activeScenesCount}/{timelineData.spans.length} actives
                    </span>
                  ) : (
                    <span className="tc-ruler-count">· {timelineData.spans.length} scènes</span>
                  )}
                </div>
                <div className="tc-ruler-actions">
                  {displayedByScene.length >= 2 && (
                    <button
                      type="button"
                      className="btn-toggle-all-scenes"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleAllScenes();
                      }}
                    >
                      {allScenesCollapsed ? 'Tout déplier ▾' : 'Tout replier ▴'}
                    </button>
                  )}
                  <span className="tc-collapse-btn" aria-hidden="true">
                    {timelineCollapsed ? 'Afficher ▾' : 'Masquer ▴'}
                  </span>
                </div>
              </div>

              <div className={`accordion-collapse ${!timelineCollapsed ? 'is-open' : ''}`} aria-hidden={timelineCollapsed}>
                <div className="accordion-collapse-inner">
                  <div className="timecode-scale-bar">
                    <span className={`tc-bound tc-bound-start ${timelineData.startOccluded ? 'is-occluded' : ''}`}>
                      {timelineData.minLabel}
                    </span>

                    <div className="tc-ticks-area">
                      {timelineData.ticks.map((t, idx) => (
                        <div
                          key={`${t.label}-${idx}`}
                          className={`tc-tick-node ${t.isMajor ? 'is-major' : 'is-minor'}`}
                          style={{ left: `${t.pct}%` }}
                        >
                          {t.showLabel && <span className="tc-tick-label">{t.label}</span>}
                          <span className="tc-tick-mark" />
                        </div>
                      ))}
                    </div>

                    {/* Bulle de l'heure en direct (affichée uniquement sur la journée et la plage horaire actives) */}
                    {timelineData.showPlayhead && (
                      <div
                        className="tc-playhead-badge is-live"
                        style={{ left: `clamp(30px, ${timelineData.playheadPct}%, calc(100% - 30px))` }}
                        title={`Heure actuelle : ${timelineData.nowLabel}`}
                      >
                        <span className="tc-playhead-badge-dot" />
                        <span className="tc-playhead-badge-time">{timelineData.nowLabel}</span>
                      </div>
                    )}

                    <span className={`tc-bound tc-bound-end ${timelineData.endOccluded ? 'is-occluded' : ''}`}>
                      {timelineData.maxLabel}
                    </span>
                  </div>

                  {/* Zone des pistes Gantt empilées & estompées (proposition 2) */}
                  <div className="timecode-tracks-box">
                    {/* Lignes de repère verticales */}
                    {timelineData.ticks.filter((t) => t.showGrid).map((t, idx) => (
                      <div
                        key={`grid-${t.label}-${idx}`}
                        className="tc-grid-line"
                        style={{ left: `${t.pct}%` }}
                        aria-hidden="true"
                      />
                    ))}

                    <div className="tc-tracks-stack">
                      {timelineData.lanes.map((lane, laneIdx) => (
                        <div key={laneIdx} className="tc-track-row">
                          {lane.map((sp) => (
                            sp.segments.map((seg, idx) => {
                              const leftPct = ((seg.start - timelineData.minStart) / timelineData.totalSpan) * 100;
                              const widthPct = Math.max(4, ((seg.end - seg.start) / timelineData.totalSpan) * 100);
                              const isActiveNow =
                                timelineData.showPlayhead &&
                                timelineData.effNow >= seg.start &&
                                timelineData.effNow <= seg.end;
                              const isDone =
                                timelineData.showPlayhead &&
                                timelineData.effNow > seg.end;
                              const isUpcoming =
                                timelineData.showPlayhead &&
                                timelineData.effNow < seg.start;
                              const isMyScene = idx === 0 && myTodayScenes.has(sp.scene);
                              return (
                                <div
                                  key={`${sp.scene}-${idx}`}
                                  role="button"
                                  tabIndex={0}
                                  className={`tc-track-segment ${isActiveNow ? 'is-active-now' : ''} ${isDone ? 'is-done' : ''} ${isUpcoming ? 'is-upcoming' : ''} ${myTodayScenes.has(sp.scene) ? 'is-my-scene' : ''}`}
                                  style={{
                                    left: `${leftPct}%`,
                                    width: `${widthPct}%`,
                                    '--tc-color': sp.accent,
                                  } as React.CSSProperties}
                                  onClick={() => jumpToScene(sp.scene)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      jumpToScene(sp.scene);
                                    }
                                  }}
                                  title={`${sp.displayName} : ${sp.startLabel} → ${sp.endLabel} (${sp.techCount})`}
                                >
                                  <span className="tc-segment-label">
                                    {isMyScene && <span className="tc-segment-star" title="Votre scène aujourd'hui">★</span>}
                                    {sp.displayName}
                                  </span>
                                  {idx === 0 && widthPct >= 16 && (
                                    <span className="tc-segment-count">{sp.techCount}</span>
                                  )}
                                </div>
                              );
                            })
                          ))}
                        </div>
                      ))}
                    </div>

                    {/* Aiguille Live / Playhead (uniquement sur la journée et la plage horaire actives) */}
                    {timelineData.showPlayhead && (
                      <div
                        className="tc-playhead is-live"
                        style={{ left: `${timelineData.playheadPct}%` }}
                        title={`Heure actuelle : ${timelineData.nowLabel}`}
                      >
                        <div className="tc-playhead-head" />
                        <div className="tc-playhead-line" />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {(Boolean(timelineData?.showPlayhead && activeNowCount > 0) || (!timelineData && displayedByScene.length >= 2)) && (
          <div className="daily-quick-bar">
            {timelineData?.showPlayhead && activeNowCount > 0 ? (
              <button
                type="button"
                className={`btn-active-now-filter ${onlyActiveNow ? 'is-active' : ''}`}
                aria-pressed={onlyActiveNow}
                onClick={() => setOnlyActiveNow(v => !v)}
              >
                <span className="active-now-dot" aria-hidden="true" />
                <span>En poste maintenant</span>
                <span className="active-now-count">{activeNowCount}</span>
              </button>
            ) : (
              <span />
            )}
            {!timelineData && displayedByScene.length >= 2 && (
              <button
                type="button"
                className="btn-toggle-all-scenes"
                onClick={toggleAllScenes}
              >
                {allScenesCollapsed ? 'Tout déplier ▾' : 'Tout replier ▴'}
              </button>
            )}
          </div>
        )}

        {showExport && (
          <ExportDialog
            records={records}
            date={date}
            onClose={() => setShowExport(false)}
          />
        )}

        {showMap && (
          <Suspense fallback={<div className="export-overlay"><div className="spinner" /></div>}>
            <SceneMapModal
              dateLabel={formatDateLong(date)}
              byScene={byScene}
              myTodayScenes={myTodayScenes}
              isToday={date === getTodayIso()}
              onClose={() => setShowMap(false)}
              onSelectScene={(sceneKey) => {
                setShowMap(false);
                window.setTimeout(() => jumpToScene(sceneKey), 60);
              }}
              onSelectEmployee={(emp) => {
                setShowMap(false);
                window.setTimeout(() => handleSelectEmployee(emp), 60);
              }}
            />
          </Suspense>
        )}

        {displayedByScene.length === 0 ? (
          <div className="empty" data-testid="empty-daily">
            <div className="empty-icon"><IconCalendar /></div>
            <div className="empty-title">
              {onlyActiveNow ? 'Personne en poste à cette heure' : (dailySearch.trim() ? "Aucun technicien trouvé" : "Personne présent ce jour")}
            </div>
            <div className="empty-sub">
              {onlyActiveNow
                ? 'Désactivez le filtre pour revoir toute la journée.'
                : (dailySearch.trim() ? `Aucun technicien ne correspond à la recherche "${dailySearch}".` : "Aucun technicien avec une scène planifiée sur cette date.")}
            </div>
          </div>
        ) : (
          <div className="daily-groups" data-testid="list-daily-scenes">
            {displayedByScene.map(([scene, sceneRecords], sIndex) => {
              const scColor = getSceneColor(cleanSceneName(scene));
              const displayScene = formatDisplaySceneName(scene);
              const fmtMinClock = (m: number) => {
                const norm = ((m % 1440) + 1440) % 1440;
                return `${Math.floor(norm / 60).toString().padStart(2, '0')}:${(norm % 60).toString().padStart(2, '0')}`;
              };
              let sMin = Infinity;
              let sMax = -Infinity;
              for (const r of sceneRecords) {
                const tStr = (r as PlanningRecord & { shiftTime?: string }).shiftTime || r.time;
                const rng = parseRange(tStr);
                if (!rng) continue;
                const s = rng.start;
                const e = rng.end <= s ? rng.end + 1440 : rng.end;
                if (s < sMin) sMin = s;
                if (e > sMax) sMax = e;
              }
              const sceneAmp = sMin < Infinity && sMax > -Infinity ? `${fmtMinClock(sMin)}–${fmtMinClock(sMax)}` : '';
              const hasSearchMatchInScene = isSearching && sceneRecords.some(rec => {
                const rawEmp = (rec as PlanningRecord & { originalEmployeeName?: string }).originalEmployeeName || rec.employee;
                return searchMatchingEmployees.has(rawEmp);
              });
              const isCollapsed = collapsedScenes.has(scene) && !hasSearchMatchInScene;
              const isJumpHighlighted = highlightedScene === scene;

              return (
                <section
                  className={`modern-scene-card animate-fade-in ${isJumpHighlighted ? 'is-jump-highlight' : ''} ${isCollapsed ? 'is-collapsed' : ''}`}
                  key={scene}
                  data-testid={`scene-group-${scene}`}
                  style={{
                    animationDelay: `${sIndex * 0.03}s`,
                    '--scene-accent': scColor.accent
                  } as React.CSSProperties}
                >
                  <button
                    type="button"
                    className="modern-scene-head"
                    data-testid={`scene-card-${scene}`}
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleSceneCollapse(scene)}
                  >
                    <div className="modern-scene-info">
                      <span className="modern-scene-accent-bar" style={{ background: scColor.accent }} aria-hidden="true" />
                      <div className="modern-scene-title-block">
                        <div className="modern-scene-name">
                          <span>{displayScene}</span>
                        </div>
                        {sceneAmp && (
                          <div className="modern-scene-amplitude">{sceneAmp}</div>
                        )}
                      </div>
                    </div>
                    <div className="modern-scene-head-right">
                      <span
                        className="modern-scene-badge"
                        style={{
                          background: `${scColor.accent}20`,
                          color: scColor.accent,
                          borderColor: `${scColor.accent}40`
                        }}
                      >
                        {sceneRecords.length}
                      </span>
                      <span className={`modern-scene-chevron ${isCollapsed ? 'is-collapsed' : ''}`} aria-hidden="true">▾</span>
                    </div>
                  </button>
                  <div className={`accordion-collapse ${!isCollapsed ? 'is-open' : ''}`} aria-hidden={isCollapsed}>
                    <div className="accordion-collapse-inner">
                      <div className="compact-list-wrapper expanded">
                        <div className="compact-list" data-testid={`scene-team-${scene}`}>
                          {sceneRecords.map((rec, rIdx) => {
                            const extRec = rec as PlanningRecord & { isFOVirtual?: boolean; assocScenes?: string[]; originalScene?: string; originalEmployeeName?: string };
                            const isFOVirtual = extRec.isFOVirtual;
                            const assocScenes = extRec.assocScenes;
                            const originalScene = extRec.originalScene;
                            const isFO = isTrainingScene(rec.scene) || isFOVirtual;

                            const displayedTime = getDisplayedSceneTime(rec);
                            const prevDisplayedTime = rIdx > 0 ? getDisplayedSceneTime(sceneRecords[rIdx - 1]) : '';
                            const range = parseRange(displayedTime);
                            const isNight = range ? range.start >= 18 * 60 : false;
                            const prevRange = rIdx > 0 ? parseRange(prevDisplayedTime) : null;
                            const prevIsNight = prevRange ? prevRange.start >= 18 * 60 : false;
                            const showNightHeader = isNight && !prevIsNight && rIdx > 0;

                            const isMaint = !isNight && isCascadeMaintenanceShift(scene, displayedTime);
                            const prevIsMaint = rIdx > 0 && !prevIsNight && isCascadeMaintenanceShift(scene, prevDisplayedTime);
                            const showMaintHeader = isMaint && !prevIsMaint;
                            const showAfterMaintShowHeader = !isMaint && prevIsMaint && !showNightHeader;
                            const isNewShiftGroup =
                              rIdx > 0 &&
                              !showMaintHeader &&
                              !showAfterMaintShowHeader &&
                              !showNightHeader &&
                              compareShiftTimes(prevDisplayedTime, displayedTime) !== 0;

                            const rawEmp = extRec.originalEmployeeName || rec.employee;
                            const isMatch = isSearching && searchMatchingEmployees.has(rawEmp);
                            const isMe = isSameEmployee(rawEmp, myProfile);
                            const { last, first } = splitPrettyName(prettyName(rec.employee));
                            const cleanedRole = rec.role ? cleanRoleLabel(rec.role) : '';
                            const showRolePill = isFO || (!!cleanedRole && cleanedRole.toLowerCase() !== 'tech');

                            return (
                              <div key={`${rec.employee}-${rec.date}-${rec.time}-${rec.scene}`}>
                                {showMaintHeader && (
                                  <div className="maintenance-shift-divider">
                                    <span>🔧 Maintenance</span>
                                  </div>
                                )}
                                {showAfterMaintShowHeader && (
                                  <div className="show-shift-divider">
                                    <span>✨ Show</span>
                                  </div>
                                )}
                                {showNightHeader && (
                                  <div className="night-shift-divider">
                                    <span>🌙 Équipe de nuit</span>
                                  </div>
                                )}
                                <div
                                  className={`compact-team-row is-clickable ${isNewShiftGroup ? 'is-shift-group-start' : ''} ${isMe ? 'is-my-profile' : ''} ${isMatch ? 'is-highlighted' : ''} ${highlightedRowKey === `${scene}||${rawEmp}` ? 'is-active-match' : ''}`}
                                  role="button"
                                  tabIndex={0}
                                  data-search-row-key={`${scene}||${rawEmp}`}
                                  data-testid={`scene-tech-${scene}-${rec.employee}`}
                                  aria-label={`Voir le planning de ${prettyName(rec.employee)}`}
                                  onClick={() => handleSelectEmployee(rawEmp)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      handleSelectEmployee(rawEmp);
                                    }
                                  }}
                                >
                                  <div style={{ minWidth: 0 }}>
                                    <div className="team-name compact-name">
                                      {isMatch && <span className="highlight-ping-dot" aria-hidden="true" />}
                                      {isFOVirtual ? `🎓 ` : ''}
                                      <span className="tech-name-last">{last}</span>
                                      {first && <span className="tech-name-first"> {first}</span>}
                                      {isMe && <span className="me-badge">★ Moi</span>}
                                    </div>
                                    {isFOVirtual && originalScene && (
                                      <div className="team-meta compact-meta">
                                        <span style={{ color: 'var(--muted)' }}>En formation ({originalScene})</span>
                                      </div>
                                    )}
                                  </div>
                                  <div className="compact-right-group">
                                    {showRolePill && (
                                      <div className="compact-role-cell">
                                        {isFO ? (
                                          <span
                                            className="role-pill"
                                            style={{
                                              background: 'rgba(168, 85, 247, 0.16)',
                                              color: '#c084fc',
                                              borderColor: 'rgba(168, 85, 247, 0.4)',
                                            }}
                                            title={assocScenes && assocScenes.length > 0 ? `Peut correspondre à ${assocScenes.join(', ')}` : undefined}
                                          >
                                            🎓 {rec.time && rec.shiftTime && rec.time !== rec.shiftTime ? `Séance ${rec.time}` : 'Formation'}
                                          </span>
                                        ) : (
                                          <span
                                            className="role-pill"
                                            style={{
                                              background: getRoleBadgeStyle(rec.role || '').bg,
                                              color: getRoleBadgeStyle(rec.role || '').color,
                                              borderColor: getRoleBadgeStyle(rec.role || '').border,
                                            }}
                                            title={rec.role}
                                          >
                                            {cleanedRole}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                    <span className={timePillClass(isFO && rec.shiftTime ? rec.shiftTime : rec.time, rec.scene, isFO)}>
                                      {isFO && rec.shiftTime ? rec.shiftTime : rec.time}
                                    </span>
                                    <span className="compact-row-chevron" aria-hidden="true">›</span>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
});

function DatePicker({
  dates,
  date,
  records,
  onChange,
  hasSearchTrigger,
  searchActive,
  searchValue,
  onToggleSearch,
}: {
  dates: string[];
  date: string;
  records: PlanningRecord[];
  onChange: (date: string) => void;
  hasSearchTrigger?: boolean;
  searchActive?: boolean;
  searchValue?: string;
  onToggleSearch?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const todayIso = getTodayIso();

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY !== 0) {
        const maxScroll = el.scrollWidth - el.clientWidth;
        // Only prevent default if we can actually scroll horizontally
        if ((e.deltaY > 0 && el.scrollLeft < maxScroll) || (e.deltaY < 0 && el.scrollLeft > 0)) {
          e.preventDefault();
          el.scrollLeft += e.deltaY;
        }
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Auto-center active date pill when date changes or on initial load
  useEffect(() => {
    if (!date) return;
    const timer = setTimeout(() => {
      const container = scrollRef.current;
      if (!container) return;
      const pill = container.querySelector(`[data-testid="date-pill-${date}"]`) as HTMLElement | null;
      if (pill) {
        const targetLeft = pill.offsetLeft - container.clientWidth / 2 + pill.offsetWidth / 2;
        container.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
      }
    }, 40);
    return () => clearTimeout(timer);
  }, [date, dates.length]);

  const isOnToday = date === todayIso;

  return (
    <div className="date-picker-wrapper" style={{
      display: 'flex', alignItems: 'center',
      width: '100%', minWidth: 0
    }}>
      <button
        type="button"
        className={`date-pill ma3-btn-today-live modern-today-btn ${isOnToday ? 'is-on-today' : ''}`}
        onClick={() => {
          const targetDate = resolveDefaultDate(dates);
          if (targetDate) {
            onChange(targetDate);
          }
        }}
        title="Aller à aujourd'hui"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
          <line x1="16" y1="2" x2="16" y2="6"></line>
          <line x1="8" y1="2" x2="8" y2="6"></line>
          <line x1="3" y1="10" x2="21" y2="10"></line>
        </svg>
        <span>Auj.</span>
      </button>

      <div className="modern-date-divider" aria-hidden="true" />

      <div ref={scrollRef} className="date-row modern-date-row" role="tablist" data-testid="date-row">
        {dates.map((d, idx) => {
          const sel = d === date;
          const isTodayPill = d === todayIso;
          const m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
          const dn = m ? m[3] : d;
          const monthNum = m ? m[2] : '';
          const recForDay = records.find(r => r.date === d);
          const day = recForDay?.day ?? '';
          const dayShort = DAY_FR_SHORT[day] ?? '';
          const weekMatch = recForDay?.weekLabel?.match(/Sem(?:aine)?\.?\s*(\d{1,2})/i);
          const weekNum = weekMatch ? weekMatch[1].padStart(2, '0') : '';

          let sepLabel: string | null = null;
          if (idx > 0) {
            const prevD = dates[idx - 1];
            const prevRec = records.find(r => r.date === prevD);
            const prevMonth = prevD.match(/^(\d{4})-(\d{2})-(\d{2})$/)?.[2] || '';
            const prevWeekMatch = prevRec?.weekLabel?.match(/Sem(?:aine)?\.?\s*(\d{1,2})/i);
            const prevWeekNum = prevWeekMatch ? prevWeekMatch[1].padStart(2, '0') : '';
            const monthChanged = Boolean(monthNum && prevMonth && monthNum !== prevMonth);
            const weekChanged = Boolean(weekNum && prevWeekNum && weekNum !== prevWeekNum);
            const monthLabel = (MONTH_FR[monthNum] || monthNum).replace('.', '').toUpperCase();
            if (monthChanged && weekChanged) {
              sepLabel = `${monthLabel} · S${weekNum}`;
            } else if (weekChanged) {
              sepLabel = `S${weekNum}`;
            } else if (monthChanged) {
              sepLabel = monthLabel;
            }
          }

          return (
            <div key={d} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {sepLabel && (
                <span className="modern-dp-week-sep" aria-hidden="true">
                  {sepLabel}
                </span>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={sel}
                className={`modern-date-pill ${isTodayPill ? 'is-today-pill' : ''}`}
                data-testid={`date-pill-${d}`}
                onClick={() => onChange(d)}
              >
                <span className="modern-dp-day">{dayShort}</span>
                <span className="modern-dp-num">{dn}</span>
                {isTodayPill && <span className="modern-dp-today-dot" aria-hidden="true" />}
              </button>
            </div>
          );
        })}
      </div>

      {hasSearchTrigger && onToggleSearch && (
        <>
          <div className="modern-date-divider" aria-hidden="true" />
          <button
            type="button"
            className={`modern-search-trigger ${searchActive ? 'is-active' : ''}`}
            onClick={onToggleSearch}
            title="Rechercher un technicien"
            aria-label="Rechercher un technicien"
            aria-expanded={searchActive}
            data-testid="btn-daily-search"
          >
            <IconSearch />
            {Boolean(searchValue?.trim()) && <span className="modern-search-trigger-dot" aria-hidden="true" />}
          </button>
        </>
      )}
    </div>
  );
}



function EmptyAllPanel() {
  return <div className="empty" data-testid="empty-root" />;
}

function ExportDialog({ records, date, onClose }: { records: PlanningRecord[]; date: string; onClose: () => void }) {
  const [mode, setMode] = useState<'day' | 'scene' | 'global'>('day');
  const scenes = useMemo(() => listScenes(records), [records]);
  const [selectedScene, setSelectedScene] = useState<string>('ALL');
  const [bwMode, setBwMode] = useState<boolean>(() => {
    try { return localStorage.getItem('sfx_export_bw') === 'true'; } catch { return false; }
  });
  const [busy, setBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState<string | null>(null);

  useEscapeKey(true, onClose);
  useHistoryBack(true, onClose);

  const daySceneCount = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) {
      if (r.date === date && r.time !== 'OFF' && r.scene) set.add(r.scene);
    }
    return set.size;
  }, [records, date]);

  const totalDates = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) {
      if (r.date && r.time !== 'OFF') set.add(r.date);
    }
    return set.size;
  }, [records]);

  const toggleBw = () => {
    setBwMode(prev => {
      const next = !prev;
      try { localStorage.setItem('sfx_export_bw', String(next)); } catch {}
      return next;
    });
  };

  const handleExport = async () => {
    if (busy) return;
    setBusy(true);
    setExportProgress(null);
    try {
      const { exportDayPdf, exportScenePdf, exportGlobalRecapPdf } = await import('./lib/exportPdf');
      const opts = { bw: bwMode };
      if (mode === 'day') {
        setExportProgress('Génération…');
        await exportDayPdf(date, records, opts);
        showToast({ tone: 'success', message: `PDF journée exporté (${formatDateLong(date)})` });
      } else if (mode === 'scene' && selectedScene) {
        if (selectedScene === 'ALL') {
          for (let i = 0; i < scenes.length; i++) {
            const s = scenes[i];
            setExportProgress(`Génération ${i + 1}/${scenes.length}…`);
            await exportScenePdf(s, records, opts);
            if (i < scenes.length - 1) {
              await new Promise(r => setTimeout(r, 420));
            }
          }
          showToast({ tone: 'success', message: `${scenes.length} PDF de scènes exportés` });
        } else {
          setExportProgress('Génération…');
          await exportScenePdf(selectedScene, records, opts);
          showToast({ tone: 'success', message: `PDF scène exporté (${formatDisplaySceneName(selectedScene)})` });
        }
      } else if (mode === 'global') {
        setExportProgress('Génération…');
        await exportGlobalRecapPdf(records, opts);
        showToast({ tone: 'success', message: 'PDF Master Roster exporté' });
      }
      onClose();
    } catch (e) {
      console.error('PDF export failed', e);
      showToast({ tone: 'error', message: 'Erreur lors de l’export PDF.' });
    } finally {
      setBusy(false);
      setExportProgress(null);
    }
  };

  const ctaLabel = busy
    ? (exportProgress || 'Génération…')
    : mode === 'day'
      ? 'Télécharger · Feuille du jour'
      : mode === 'scene'
        ? (selectedScene === 'ALL'
            ? `Télécharger · ${scenes.length} PDF`
            : `Télécharger · ${formatDisplaySceneName(selectedScene)}`)
        : 'Télécharger · Master Roster';

  return (
    <div className="export-overlay export-pdf-overlay" data-testid="export-overlay" onClick={onClose}>
      <div className="export-modal export-pdf-modal" role="dialog" aria-modal="true" aria-label="Exporter en PDF" onClick={(e) => e.stopPropagation()}>
        <div className="export-head">
          <div className="export-title">Exporter en PDF</div>
          <button type="button" className="export-close" aria-label="Fermer" onClick={onClose}>×</button>
        </div>

        <div className="export-body export-pdf-body">
          {/* Card 1: Feuille du jour */}
          <div className={`export-choice-card ${mode === 'day' ? 'is-on' : ''}`}>
            <button
              type="button"
              className="export-choice-trigger"
              aria-pressed={mode === 'day'}
              onClick={() => setMode('day')}
            >
              <span className="export-choice-icon" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="18" rx="3" />
                  <path d="M8 2v4M16 2v4M3 10h18" />
                </svg>
              </span>
              <span className="export-choice-text">
                <span className="export-choice-title">Feuille du jour</span>
                <span className="export-choice-sub">{formatDateLong(date)} · {daySceneCount} scène{daySceneCount > 1 ? 's' : ''} sur A4</span>
              </span>
              <span className="export-choice-radio" aria-hidden="true" />
            </button>
          </div>

          {/* Card 2: Planning par scène + inline tactile chips */}
          <div className={`export-choice-card ${mode === 'scene' ? 'is-on' : ''}`}>
            <button
              type="button"
              className="export-choice-trigger"
              aria-pressed={mode === 'scene'}
              onClick={() => setMode('scene')}
            >
              <span className="export-choice-icon" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2L2 7l10 5 10-5-10-5z" />
                  <path d="M2 17l10 5 10-5" />
                  <path d="M2 12l10 5 10-5" />
                </svg>
              </span>
              <span className="export-choice-text">
                <span className="export-choice-title">Planning par scène</span>
                <span className="export-choice-sub">Toutes les dates importées ({totalDates} j) · 1 ou toutes les scènes</span>
              </span>
              <span className="export-choice-radio" aria-hidden="true" />
            </button>

            <div className={`accordion-collapse ${mode === 'scene' ? 'is-open' : ''}`} aria-hidden={mode !== 'scene'}>
              <div className="accordion-collapse-inner">
                <div className="export-scene-chips-wrap">
                  <div className="export-scene-chips" role="group" aria-label="Choisir une scène à exporter">
                    <button
                      type="button"
                      className={`export-scene-chip is-all ${selectedScene === 'ALL' ? 'is-selected' : ''}`}
                      aria-pressed={selectedScene === 'ALL'}
                      onClick={() => setSelectedScene('ALL')}
                    >
                      <span>Toutes ({scenes.length} PDF)</span>
                    </button>
                    {scenes.map(s => {
                      const active = selectedScene === s;
                      const dotColor = getSceneColor(cleanSceneName(s)).accent;
                      return (
                        <button
                          key={s}
                          type="button"
                          className={`export-scene-chip ${active ? 'is-selected' : ''}`}
                          style={{ '--chip-accent': dotColor } as React.CSSProperties}
                          aria-pressed={active}
                          onClick={() => setSelectedScene(s)}
                        >
                          <span className="export-scene-chip-dot" style={{ background: dotColor }} aria-hidden="true" />
                          <span>{formatDisplaySceneName(s)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Card 3: Master Roster complet */}
          <div className={`export-choice-card ${mode === 'global' ? 'is-on' : ''}`}>
            <button
              type="button"
              className="export-choice-trigger"
              aria-pressed={mode === 'global'}
              onClick={() => setMode('global')}
            >
              <span className="export-choice-icon" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <path d="M3 9h18M3 15h18M9 3v18" />
                </svg>
              </span>
              <span className="export-choice-text">
                <span className="export-choice-title">Master Roster complet</span>
                <span className="export-choice-sub">Récapitulatif global de l’équipe ({totalDates} jour{totalDates > 1 ? 's' : ''})</span>
              </span>
              <span className="export-choice-radio" aria-hidden="true" />
            </button>
          </div>

          {/* Eco-ink toggle */}
          <button
            type="button"
            role="switch"
            aria-checked={bwMode}
            className={`readability-toggle-row export-bw-toggle ${bwMode ? 'is-on' : ''}`}
            onClick={toggleBw}
          >
            <div className="readability-toggle-text">
              <strong>Impression N&amp;B / Éco-encre</strong>
              <span>Fonds allégés et contours nets pour imprimante bureau</span>
            </div>
            <span className="readability-switch" aria-hidden="true">
              <span className="readability-switch-thumb" />
            </span>
          </button>
        </div>

        <div className="export-foot export-pdf-foot">
          <button type="button" className="btn-link" onClick={onClose} disabled={busy}>Annuler</button>
          <button
            type="button"
            className="btn export-pdf-cta"
            disabled={busy || (mode === 'scene' && !selectedScene)}
            onClick={handleExport}
          >
            {busy && <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} />}
            <span>{ctaLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function IconSun() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

function IconMoon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

function IconHome() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" />
    </svg>
  );
}

function IconReset() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

function IconEye() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function IconUser() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}
function IconCalendar() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2v4M16 2v4M3 10h18" />
      <rect x="3" y="4" width="18" height="18" rx="3" />
      <path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01" />
    </svg>
  );
}
function IconList() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" />
      <line x1="3" y1="12" x2="3.01" y2="12" />
      <line x1="3" y1="18" x2="3.01" y2="18" />
    </svg>
  );
}
function IconChevron() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}
function IconArrowLeft() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}
function IconArrowRight() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
function IconDownload() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" />
    </svg>
  );
}

function ScrollToTop() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 400);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  if (!visible) return null;
  return (
    <button
      type="button"
      className="scroll-to-top-btn"
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      aria-label="Remonter en haut"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 15l-6-6-6 6" />
      </svg>
    </button>
  );
}

function Logo() {
  const logoSrc = `${import.meta.env.BASE_URL}sfx-dragon-logo.jpg?v=5`;
  return (
    <img className="logo-img" src={logoSrc} alt="" width="56" height="56" decoding="async" aria-hidden="true" />
  );
}

interface ReportedBug {
  id: string;
  date: string;
  description: string;
  screenshot?: string; // base64 data url
  device?: string;
}

function BugReportModal({ onClose }: { onClose: () => void }) {
  const [description, setDescription] = useState('');
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [clickCount, setClickCount] = useState(0);
  const [showBugList, setShowBugList] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [bugs, setBugs] = useState<ReportedBug[]>(() => {
    try {
      const saved = localStorage.getItem('sfx_reported_bugs');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEscapeKey(true, () => {
    if (previewImage) setPreviewImage(null);
    else onClose();
  });

  const handleLogoClick = () => {
    const next = clickCount + 1;
    setClickCount(next);
    if (next >= 5) {
      setShowBugList(prev => !prev);
      setClickCount(0);
    }
  };

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Rescale image if needed to keep localStorage light (max 1000px)
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        const maxDim = 1000;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
          setScreenshot(dataUrl);
        }
      };
      if (typeof event.target?.result === 'string') {
        img.src = event.target.result;
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim()) return;

    const newBug: ReportedBug = {
      id: Date.now().toString(36) + Math.random().toString(36).substring(2, 6),
      date: new Date().toLocaleString('fr-FR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
      description: description.trim(),
      screenshot: screenshot || undefined,
      device: typeof navigator !== 'undefined' ? (navigator.userAgent.includes('iPhone') ? 'iPhone' : navigator.userAgent.includes('iPad') ? 'iPad' : navigator.userAgent.includes('Android') ? 'Android' : 'Desktop/Autre') : undefined,
    };

    const updated = [newBug, ...bugs];
    setBugs(updated);
    try {
      localStorage.setItem('sfx_reported_bugs', JSON.stringify(updated));
    } catch (err) {
      console.error('Failed to save bug report', err);
    }

    setSubmitted(true);
    setDescription('');
    setScreenshot(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setTimeout(() => {
      setSubmitted(false);
    }, 3500);
  };

  const handleDeleteBug = (id: string) => {
    const updated = bugs.filter(b => b.id !== id);
    setBugs(updated);
    try {
      localStorage.setItem('sfx_reported_bugs', JSON.stringify(updated));
    } catch (err) {
      console.error('Failed to update bugs', err);
    }
  };

  const handleClearAllBugs = () => {
    if (window.confirm('Supprimer définitivement tous les bugs signalés ?')) {
      setBugs([]);
      try {
        localStorage.removeItem('sfx_reported_bugs');
      } catch (err) {
        console.error('Failed to clear bugs', err);
      }
    }
  };

  return (
    <div className="export-overlay" data-testid="bug-report-overlay" onClick={onClose}>
      <div
        className="export-modal"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: showBugList ? '580px' : '440px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
      >
        <div className="export-head">
          <div className="export-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>{showBugList ? '🛠️ Bugs signalés (Admin)' : 'Signaler un bug'}</span>
            {showBugList && (
              <span style={{ fontSize: '11px', background: 'var(--amber)', color: '#000', padding: '2px 8px', borderRadius: '12px', fontWeight: 700 }}>
                {bugs.length}
              </span>
            )}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Fermer">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="export-body" style={{ overflowY: 'auto', padding: '20px', fontSize: '14px', lineHeight: '1.5' }}>
          {/* Logo compact, parfaitement rond et cliquable comme bouton caché */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '16px' }}>
            <div
              onClick={handleLogoClick}
              style={{
                width: '68px',
                height: '68px',
                borderRadius: '50%',
                overflow: 'hidden',
                cursor: 'pointer',
                border: '2px solid var(--border)',
                boxShadow: '0 4px 14px rgba(0,0,0,0.3)',
                userSelect: 'none',
                WebkitUserSelect: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: '#000',
              }}
              title="SFX Dragon"
            >
              <img
                src={`${import.meta.env.BASE_URL}sfx-dragon-logo.jpg?v=5`}
                alt=""
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  display: 'block',
                }}
              />
            </div>
          </div>

          {showBugList ? (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                <span style={{ fontSize: '13px', color: 'var(--fg-muted)', fontWeight: 500 }}>
                  Commentaires enregistrés ({bugs.length}) :
                </span>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {bugs.length > 0 && (
                    <button
                      onClick={handleClearAllBugs}
                      style={{
                        background: 'rgba(239, 68, 68, 0.15)',
                        border: '1px solid rgba(239, 68, 68, 0.3)',
                        color: '#f87171',
                        borderRadius: '6px',
                        padding: '4px 10px',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      Tout effacer
                    </button>
                  )}
                  <button
                    onClick={() => setShowBugList(false)}
                    style={{
                      background: 'var(--bg-card)',
                      border: '1px solid var(--border)',
                      color: 'var(--fg)',
                      borderRadius: '6px',
                      padding: '4px 10px',
                      fontSize: '12px',
                      cursor: 'pointer',
                    }}
                  >
                    ← Formulaire
                  </button>
                </div>
              </div>

              {bugs.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '32px 16px', color: 'var(--fg-dim)', background: 'var(--bg-card)', borderRadius: '8px', border: '1px solid var(--border)' }}>
                  Aucun bug ou commentaire pour le moment.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {bugs.map((b) => (
                    <div
                      key={b.id}
                      style={{
                        background: 'var(--bg-card)',
                        border: '1px solid var(--border)',
                        borderRadius: '8px',
                        padding: '12px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: 'var(--fg-muted)' }}>
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                          <span style={{ fontWeight: 600, color: 'var(--fg)' }}>{b.date}</span>
                          {b.device && (
                            <span style={{ background: 'rgba(255,255,255,0.06)', padding: '2px 6px', borderRadius: '4px', fontSize: '11px' }}>
                              {b.device}
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => handleDeleteBug(b.id)}
                          style={{
                            background: 'rgba(239, 68, 68, 0.1)',
                            border: '1px solid rgba(239, 68, 68, 0.25)',
                            color: '#f87171',
                            cursor: 'pointer',
                            fontSize: '12px',
                            borderRadius: '4px',
                            padding: '2px 8px',
                          }}
                          title="Supprimer ce commentaire"
                        >
                          Supprimer
                        </button>
                      </div>

                      <div style={{ whiteSpace: 'pre-wrap', color: 'var(--fg)', fontSize: '13px', lineHeight: '1.45' }}>
                        {b.description}
                      </div>

                      {b.screenshot && (
                        <div style={{ marginTop: '4px' }}>
                          <img
                            src={b.screenshot}
                            alt="Capture d'écran"
                            onClick={() => setPreviewImage(b.screenshot!)}
                            style={{
                              maxWidth: '120px',
                              maxHeight: '80px',
                              borderRadius: '6px',
                              border: '1px solid var(--border)',
                              cursor: 'pointer',
                              display: 'block',
                              objectFit: 'cover',
                            }}
                            title="Cliquer pour agrandir"
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {submitted && (
                <div
                  style={{
                    background: 'rgba(34, 197, 94, 0.15)',
                    border: '1px solid rgba(34, 197, 94, 0.4)',
                    color: '#4ade80',
                    padding: '10px 14px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    textAlign: 'center',
                    fontWeight: 500,
                  }}
                >
                  ✓ Merci ! Votre commentaire a bien été envoyé.
                </div>
              )}

              <div>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Écrivez votre commentaire, remarque ou bug ici..."
                  rows={4}
                  required
                  autoFocus
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: 'var(--bg-input, var(--bg-card))',
                    border: '1px solid var(--border)',
                    borderRadius: '8px',
                    padding: '12px',
                    color: 'var(--fg)',
                    fontSize: '13px',
                    fontFamily: 'inherit',
                    resize: 'vertical',
                    lineHeight: '1.5',
                  }}
                />
              </div>

              {/* Input fichier caché pour joindre capture */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleImageChange}
                style={{ display: 'none' }}
              />

              {/* Zone prévisualisation capture jointe */}
              {screenshot ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', background: 'var(--bg-card)', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                  <img
                    src={screenshot}
                    alt="Aperçu"
                    style={{ width: '48px', height: '48px', objectFit: 'cover', borderRadius: '4px', border: '1px solid var(--border)' }}
                  />
                  <div style={{ flex: 1, fontSize: '12px', color: 'var(--fg-muted)' }}>
                    Capture jointe ✓
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setScreenshot(null);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--fg-dim)',
                      cursor: 'pointer',
                      fontSize: '16px',
                      padding: '4px',
                    }}
                    title="Retirer la capture"
                  >
                    ✕
                  </button>
                </div>
              ) : (
                <div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      background: 'var(--bg-card)',
                      border: '1px dashed var(--border)',
                      borderRadius: '8px',
                      color: 'var(--fg-muted)',
                      padding: '8px 14px',
                      fontSize: '12px',
                      cursor: 'pointer',
                      transition: 'background 0.15s ease',
                    }}
                  >
                    <span>📷</span>
                    <span>Joindre une capture d'écran</span>
                  </button>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '4px' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={onClose}
                  style={{ fontSize: '13px', padding: '8px 16px' }}
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!description.trim()}
                  style={{ fontSize: '13px', padding: '8px 20px', opacity: !description.trim() ? 0.6 : 1 }}
                >
                  Envoyer
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Modal zoom capture d'écran */}
      {previewImage && (
        <div
          onClick={(e) => {
            e.stopPropagation();
            setPreviewImage(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.85)',
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            cursor: 'zoom-out',
          }}
        >
          <img
            src={previewImage}
            alt="Capture plein écran"
            style={{ maxWidth: '95vw', maxHeight: '95vh', borderRadius: '8px', boxShadow: '0 8px 32px rgba(0,0,0,0.5)', objectFit: 'contain' }}
          />
        </div>
      )}
    </div>
  );
}



interface FireworkParticle {
  x: number; y: number; vx: number; vy: number; color: string; alpha: number; decay: number; size: number;
}
interface FireworkRocket {
  x: number; y: number; tx: number; ty: number; vx: number; vy: number; color: string; size: number;
}

const FIREWORK_COLORS = ['#ff3366', '#ff9933', '#ffff33', '#33ff66', '#33ccff', '#cc33ff', '#ff00aa', '#00ffcc'];
const FIREWORK_COLORS_LIGHT = ['#e11d48', '#d97706', '#9333ea', '#0284c7', '#db2777', '#059669'];

function FireworksLaunchButton({ onLaunch }: { onLaunch: () => void }) {
  return (
    <button
      type="button"
      className="fireworks-fab-btn"
      data-testid="btn-fireworks-launch"
      onClick={onLaunch}
      aria-label="Lancer les feux d’artifice"
      title="Lancer les feux d’artifice"
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2v4" />
        <path d="M12 18v4" />
        <path d="M4.93 4.93l2.83 2.83" />
        <path d="M16.24 16.24l2.83 2.83" />
        <path d="M2 12h4" />
        <path d="M18 12h4" />
        <path d="M4.93 19.07l2.83-2.83" />
        <path d="M16.24 7.76l2.83-2.83" />
        <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
      </svg>
    </button>
  );
}

function PyroWreckOverlay({ onRepair }: { onRepair: () => void }) {
  return (
    <div className="pyro-wreck-overlay" data-testid="pyro-wreck-overlay" role="dialog" aria-modal="true" aria-labelledby="pyro-wreck-title">
      <div className="pyro-wreck-card">
        <div className="pyro-wreck-emoji" aria-hidden="true">💥</div>
        <h3 id="pyro-wreck-title" className="pyro-wreck-title">Oups ! Surcharge pyrotechnique</h3>
        <button
          type="button"
          className="pyro-repair-btn"
          data-testid="btn-pyro-repair"
          onClick={onRepair}
        >
          🔧 Réparer l’application
        </button>
      </div>
    </div>
  );
}

function FireworksCanvas({ triggerCount, finaleTrigger = 0 }: { triggerCount: number; finaleTrigger?: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<FireworkParticle[]>([]);
  const rocketsRef = useRef<FireworkRocket[]>([]);
  const animationFrameId = useRef<number | null>(null);
  const burstTimerRef = useRef<number | null>(null);
  const [isRunning, setIsRunning] = useState(false);

  const startLoop = useCallback(() => {
    if (animationFrameId.current !== null) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    setIsRunning(true);

    const update = () => {
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = isLight ? 'source-over' : 'lighter';

      const rockets = rocketsRef.current;
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.x += r.vx;
        r.y += r.vy;
        ctx.fillStyle = r.color;
        ctx.globalAlpha = 0.25;
        ctx.beginPath();
        ctx.arc(r.x, r.y, r.size * 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(r.x, r.y, r.size, 0, Math.PI * 2);
        ctx.fill();
        if (r.vy >= 0 || r.y <= r.ty) {
          spawnExplosion(r.x, r.y, r.color);
          rockets.splice(i, 1);
        }
      }

      const particles = particlesRef.current;
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.045;
        p.vx *= 0.985;
        p.vy *= 0.985;
        p.alpha -= p.decay;
        if (p.alpha <= 0) {
          particles.splice(i, 1);
          continue;
        }
        ctx.fillStyle = p.color;
        ctx.globalAlpha = p.alpha * 0.25;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = p.alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      if (rockets.length > 0 || particles.length > 0) {
        animationFrameId.current = requestAnimationFrame(update);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        animationFrameId.current = null;
        setIsRunning(false);
      }
    };

    animationFrameId.current = requestAnimationFrame(update);
  }, []);

  const spawnExplosion = useCallback((x: number, y: number, color?: string) => {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const palette = isLight ? FIREWORK_COLORS_LIGHT : FIREWORK_COLORS;
    const count = 36 + Math.floor(Math.random() * 24);
    const baseColor = color || palette[Math.floor(Math.random() * palette.length)];
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 1 + Math.random() * 4.5;
      particlesRef.current.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.5,
        color: baseColor,
        alpha: 1,
        decay: 0.014 + Math.random() * 0.015,
        size: 1 + Math.random() * 2,
      });
    }
    startLoop();
  }, [startLoop]);

  const spawnRocket = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const palette = isLight ? FIREWORK_COLORS_LIGHT : FIREWORK_COLORS;
    const tx = 100 + Math.random() * (canvas.width - 200);
    const ty = 80 + Math.random() * (canvas.height * 0.4);
    const x = tx + (Math.random() - 0.5) * 50;
    const y = canvas.height;
    const dy = ty - y;
    const dx = tx - x;
    const duration = 40 + Math.random() * 20;
    rocketsRef.current.push({
      x,
      y,
      tx,
      ty,
      vx: dx / duration,
      vy: dy / duration,
      color: palette[Math.floor(Math.random() * palette.length)],
      size: 2.2,
    });
    startLoop();
  }, [startLoop]);

  useEffect(() => {
    if (triggerCount <= 0) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    if (burstTimerRef.current !== null) {
      window.clearInterval(burstTimerRef.current);
      burstTimerRef.current = null;
    }
    spawnRocket();
    let count = 4 + Math.floor(Math.random() * 2);
    burstTimerRef.current = window.setInterval(() => {
      spawnRocket();
      count--;
      if (count <= 0 && burstTimerRef.current !== null) {
        window.clearInterval(burstTimerRef.current);
        burstTimerRef.current = null;
      }
    }, 150);

    return () => {
      if (burstTimerRef.current !== null) {
        window.clearInterval(burstTimerRef.current);
        burstTimerRef.current = null;
      }
    };
  }, [triggerCount, spawnRocket]);

  useEffect(() => {
    if (finaleTrigger <= 0) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    spawnRocket();
    spawnRocket();
    spawnRocket();
    let count = 14;
    const finaleTimer = window.setInterval(() => {
      spawnRocket();
      count--;
      if (count <= 0) window.clearInterval(finaleTimer);
    }, 80);

    return () => {
      window.clearInterval(finaleTimer);
    };
  }, [finaleTrigger, spawnRocket]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      if (burstTimerRef.current !== null) {
        window.clearInterval(burstTimerRef.current);
        burstTimerRef.current = null;
      }
      if (animationFrameId.current !== null) {
        cancelAnimationFrame(animationFrameId.current);
        animationFrameId.current = null;
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100vw',
        height: '100vh',
        pointerEvents: 'none',
        zIndex: 9999,
        display: isRunning ? 'block' : 'none',
      }}
    />
  );
}

interface SquadMemberDef {
  id: string;
  name: string;
  short: string;
  tokens: string[];
  color: string;
}

const SQUAD_STORAGE_KEY = 'sfx_custom_squad_v1';
const COMPARE_STORAGE_KEY = 'sfx_compare_squad_v1';

const SQUAD_COLOR_PALETTE = [
  '#38bdf8', '#f59e0b', '#10b981', '#a855f7', '#f43f5e', '#06b6d4',
  '#ec4899', '#84cc16', '#f97316', '#6366f1', '#14b8a6', '#eab308',
];

const DEFAULT_SQUAD_MEMBERS: SquadMemberDef[] = [
  { id: 'al', name: 'Aurélien Leroy', short: 'Aurélien L.', tokens: ['leroy', 'aurelien'], color: '#38bdf8' },
  { id: 'ar', name: 'Alexandre ROUX', short: 'Alexandre R.', tokens: ['roux', 'alexandre'], color: '#f59e0b' },
  { id: 'dl', name: 'Damien LACOM', short: 'Damien L.', tokens: ['lacom', 'damien'], color: '#10b981' },
  { id: 'jms', name: 'Jean-Marc SCOLARI', short: 'Jean-Marc S.', tokens: ['scolari', 'jean', 'marc'], color: '#a855f7' },
  { id: 'ed', name: 'Erwan DESRUELS', short: 'Erwan D.', tokens: ['desruels', 'erwan'], color: '#f43f5e' },
  { id: 'ac', name: 'Alexandre CALMETTE', short: 'Alexandre C.', tokens: ['calmette', 'alexandre'], color: '#06b6d4' },
  { id: 'mb', name: 'Morgane BERNAL', short: 'Morgane B.', tokens: ['bernal', 'morgane'], color: '#ec4899' },
];

function normalizeTokens(str: string): string[] {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function buildSquadMember(rawName: string, existing: SquadMemberDef[]): SquadMemberDef {
  const pretty = prettyName(rawName);
  const { last, first } = splitPrettyName(pretty);
  let displayName = first ? `${first} ${last}` : last;
  let shortNameStr = first ? `${first} ${last.charAt(0).toUpperCase()}.` : last;

  if (!first) {
    const words = pretty.trim().split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      const fPart = words.slice(0, -1).join(' ');
      const lPart = words[words.length - 1];
      const fTitle = fPart.charAt(0).toUpperCase() + fPart.slice(1).toLowerCase();
      displayName = `${fTitle} ${lPart.toUpperCase()}`;
      shortNameStr = `${fTitle} ${lPart.charAt(0).toUpperCase()}.`;
    }
  }

  const tokens = normalizeTokens(pretty || rawName);
  const baseId = `custom_${tokens.join('_') || Date.now()}`;
  let id = baseId;
  let suffix = 2;
  while (existing.some(m => m.id === id)) {
    id = `${baseId}_${suffix++}`;
  }

  const usedColors = new Set(existing.map(m => m.color));
  const color =
    SQUAD_COLOR_PALETTE.find(c => !usedColors.has(c)) ||
    SQUAD_COLOR_PALETTE[existing.length % SQUAD_COLOR_PALETTE.length];

  return {
    id,
    name: displayName,
    short: shortNameStr,
    tokens,
    color,
  };
}

function recordMatchesSquadMember(employeeRaw: string, member: SquadMemberDef): boolean {
  const words = new Set(normalizeTokens(`${employeeRaw} ${prettyName(employeeRaw)}`));
  return member.tokens.every(t => words.has(t));
}

function formatSquadSceneShort(sceneRaw: string): string {
  const clean = cleanSceneName(sceneRaw);
  const lower = clean.toLowerCase();
  if (isTrainingScene(sceneRaw) || lower === 'fo' || lower.includes('formation')) return 'Formation';
  if (lower.includes('cascade')) return 'Cascade';
  if (lower.includes('illumination')) return 'Illuminations';
  if (lower.includes('arendelle')) return 'Arendelle';
  if (lower.includes('marvel')) return 'Marvel';
  if (lower.includes('pooltechn')) return 'Pool SFX';
  if (lower.includes('studiotsh')) return 'Studio T';
  if (lower.includes('matmops')) return 'MATM';
  if (lower.includes('dfact')) return 'DFact S6';
  if (lower.includes('lionking')) return 'Lion King';
  if (lower.includes('xmas')) return 'Xmas';
  if (lower.includes('halloween')) return 'Halloween';
  if (lower.includes('castle')) return 'Castle';
  if (lower.includes('videopolis')) return 'Videopolis';
  if (lower.includes('new year') || lower.includes('newyear')) return 'New Year Eve';
  return clean;
}

function canonicalSceneKey(sceneRaw: string): string {
  const clean = cleanSceneName(sceneRaw).trim();
  if (isTrainingScene(sceneRaw)) return 'formations';
  return clean.toLowerCase();
}

interface SquadCellData {
  techId: string;
  date: string;
  records: PlanningRecord[];
  primaryScene: string;      // Full clean scene name e.g. "CascadeofLights"
  shortScene: string;        // Short table label e.g. "Cascade"
  sceneKey: string;          // Canonical lowercase key for matching
  allSceneKeys: string[];    // All canonical scene keys worked that day
  hours: string;             // Shift hours e.g. "14:00-23:03"
  role: string;              // Cleaned role if any
}

function SquadMatrixModal({
  records,
  activeDate,
  onClose,
  mode = 'squad',
  isStandby,
  isAdminBypass,
  onToggleAdminBypass,
}: {
  records: PlanningRecord[];
  activeDate: string;
  onClose: () => void;
  mode?: 'squad' | 'compare';
  isStandby?: boolean;
  isAdminBypass?: boolean;
  onToggleAdminBypass?: (newVal: boolean) => void;
}) {
  const isCompareMode = mode === 'compare';
  const storageKey = isCompareMode ? COMPARE_STORAGE_KEY : SQUAD_STORAGE_KEY;
  const [myProfile] = useMyProfile();

  const [selectedCell, setSelectedCell] = useState<{ techId: string; date: string } | null>(null);
  useEscapeKey(true, () => {
    if (selectedCell) setSelectedCell(null);
    else onClose();
  });
  const [members, setMembers] = useState<SquadMemberDef[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (
          Array.isArray(parsed) &&
          parsed.every(
            (m: any) =>
              m &&
              typeof m.id === 'string' &&
              typeof m.name === 'string' &&
              typeof m.short === 'string' &&
              Array.isArray(m.tokens) &&
              typeof m.color === 'string'
          )
        ) {
          return parsed;
        }
      }
    } catch { }
    return isCompareMode ? [] : DEFAULT_SQUAD_MEMBERS;
  });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(members));
    } catch { }
  }, [storageKey, members]);

  const [addQuery, setAddQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const availableEmployees = useMemo(() => {
    const empSet = new Set<string>();
    for (const r of records) {
      if (r.employee) empSet.add(r.employee);
    }
    return Array.from(empSet)
      .filter(emp => !members.some(m => recordMatchesSquadMember(emp, m)))
      .sort((a, b) => prettyName(a).localeCompare(prettyName(b), 'fr'));
  }, [records, members]);

  const myProfileInRecords = useMemo(() => {
    if (!myProfile) return null;
    for (const r of records) {
      if (r.employee && isSameEmployee(r.employee, myProfile)) return r.employee;
    }
    return null;
  }, [records, myProfile]);

  const canQuickAddMe = Boolean(
    myProfileInRecords && !members.some(m => recordMatchesSquadMember(myProfileInRecords, m))
  );

  const suggestions = useMemo(() => {
    const qTokens = normalizeTokens(addQuery);
    if (qTokens.length === 0) {
      return isCompareMode && members.length === 0 ? availableEmployees.slice(0, 6) : [];
    }
    return availableEmployees
      .filter(emp => {
        const hayTokens = normalizeTokens(`${emp} ${prettyName(emp)}`);
        return qTokens.every(qt => hayTokens.some(ht => ht.includes(qt)));
      })
      .slice(0, 6);
  }, [availableEmployees, addQuery, isCompareMode, members.length]);

  const handleAddEmployee = useCallback((empRaw: string) => {
    setMembers(prev => {
      if (prev.some(m => recordMatchesSquadMember(empRaw, m))) return prev;
      return [...prev, buildSquadMember(empRaw, prev)];
    });
    setAddQuery('');
    setDropdownOpen(false);
  }, []);

  const handleAddAction = useCallback(() => {
    if (suggestions.length > 0) {
      handleAddEmployee(suggestions[0]);
      return;
    }
    const trimmed = addQuery.trim();
    if (trimmed.length >= 2) {
      const qTokens = normalizeTokens(trimmed);
      if (qTokens.length > 0) {
        setMembers(prev => {
          const alreadyExists = prev.some(m => qTokens.every(t => m.tokens.includes(t)));
          if (alreadyExists) return prev;
          return [...prev, buildSquadMember(trimmed, prev)];
        });
      }
      setAddQuery('');
      setDropdownOpen(false);
    }
  }, [suggestions, addQuery, handleAddEmployee]);

  const handleRemoveMember = useCallback((id: string) => {
    setMembers(prev => prev.filter(m => m.id !== id));
    setSelectedCell(cur => (cur?.techId === id ? null : cur));
  }, []);

  const handleResetDefault = useCallback(() => {
    setMembers(isCompareMode ? [] : DEFAULT_SQUAD_MEMBERS);
    setSelectedCell(null);
    setAddQuery('');
    setDropdownOpen(false);
  }, [isCompareMode]);

  const isCustomSquad = useMemo(() => {
    if (isCompareMode) return members.length > 0;
    if (members.length !== DEFAULT_SQUAD_MEMBERS.length) return true;
    return members.some((m, idx) => m.id !== DEFAULT_SQUAD_MEMBERS[idx].id);
  }, [isCompareMode, members]);

  // Group all available dates into weeks
  const weeks = useMemo(() => {
    const weekMap = new Map<string, Set<string>>();
    for (const r of records) {
      if (!r.date) continue;
      const wl = r.weekLabel || 'Période';
      if (!weekMap.has(wl)) weekMap.set(wl, new Set());
      weekMap.get(wl)!.add(r.date);
    }
    const entries = Array.from(weekMap.entries())
      .map(([label, dSet]) => {
        const dates = Array.from(dSet).sort();
        return { label, dates, firstDate: dates[0] || '' };
      })
      .filter(w => w.dates.length > 0)
      .sort((a, b) => a.firstDate.localeCompare(b.firstDate));
    return entries;
  }, [records]);

  const allDates = useMemo(() => {
    const s = new Set<string>();
    for (const r of records) if (r.date) s.add(r.date);
    return Array.from(s).sort();
  }, [records]);

  const [selectedWeekIdx, setSelectedWeekIdx] = useState<number | 'ALL'>(() => {
    if (weeks.length === 0) return 'ALL';
    const target = activeDate || getTodayIso();
    const foundIdx = weeks.findIndex(w => w.dates.includes(target));
    return foundIdx >= 0 ? foundIdx : 0;
  });

  const visibleDates = useMemo(() => {
    if (selectedWeekIdx === 'ALL' || !weeks[selectedWeekIdx]) return allDates;
    return weeks[selectedWeekIdx].dates;
  }, [selectedWeekIdx, weeks, allDates]);

  // Build lookup: date -> techId -> SquadCellData
  const matrixData = useMemo(() => {
    const byDateTech = new Map<string, Map<string, SquadCellData>>();

    for (const r of records) {
      if (!r.date || r.time === 'OFF') continue;
      const matchedMember = members.find(m => recordMatchesSquadMember(r.employee, m));
      if (!matchedMember) continue;

      if (!byDateTech.has(r.date)) {
        byDateTech.set(r.date, new Map());
      }
      const dateMap = byDateTech.get(r.date)!;
      const existing = dateMap.get(matchedMember.id);
      const recs = existing ? [...existing.records, r] : [r];

      // Pick primary non-training scene if available, otherwise first scene
      const primaryRec = recs.find(x => !isTrainingScene(x.scene)) || recs[0];
      const cleanPrimary = isTrainingScene(primaryRec.scene)
        ? 'Formations'
        : cleanSceneName(primaryRec.scene);
      const shortScene = formatSquadSceneShort(primaryRec.scene);
      const sceneKey = canonicalSceneKey(primaryRec.scene);
      const allSceneKeys = Array.from(new Set(recs.map(x => canonicalSceneKey(x.scene))));
      const hours = primaryRec.shiftTime || primaryRec.time;
      const role = cleanRoleLabel(primaryRec.role || '');

      dateMap.set(matchedMember.id, {
        techId: matchedMember.id,
        date: r.date,
        records: recs,
        primaryScene: cleanPrimary,
        shortScene,
        sceneKey,
        allSceneKeys,
        hours,
        role,
      });
    }

    return byDateTech;
  }, [records, members]);

  // Helper to get scene counts on a given date among squad members
  const getDayStats = useCallback((date: string) => {
    const dateMap = matrixData.get(date);
    const presentIds: string[] = [];
    const sceneToTechs = new Map<string, { sceneName: string; shortScene: string; techIds: string[] }>();

    if (dateMap) {
      for (const m of members) {
        const cell = dateMap.get(m.id);
        if (cell) {
          presentIds.push(m.id);
          const key = cell.sceneKey;
          if (!sceneToTechs.has(key)) {
            sceneToTechs.set(key, {
              sceneName: cell.primaryScene,
              shortScene: cell.shortScene,
              techIds: [],
            });
          }
          sceneToTechs.get(key)!.techIds.push(m.id);
        }
      }
    }

    const sharedScenes = Array.from(sceneToTechs.entries())
      .filter(([, info]) => info.techIds.length >= 2)
      .sort((a, b) => b[1].techIds.length - a[1].techIds.length);

    const maxSameScene = sharedScenes.length > 0 ? sharedScenes[0][1].techIds.length : 0;

    return {
      presentCount: presentIds.length,
      presentIds,
      sceneToTechs,
      sharedScenes,
      maxSameScene,
    };
  }, [matrixData, members]);

  const sharedDaysCount = useMemo(
    () => visibleDates.filter(d => getDayStats(d).sharedScenes.length > 0).length,
    [visibleDates, getDayStats]
  );

  // Compute selected cell detail data
  const selectedData = useMemo(() => {
    if (!selectedCell) return null;
    const { techId, date } = selectedCell;
    const member = members.find(m => m.id === techId);
    if (!member) return null;
    const dateMap = matrixData.get(date);
    const cell = dateMap?.get(techId);
    if (!cell) return null;

    const sameSceneMates = members.filter(m => {
      if (m.id === techId) return false;
      const other = dateMap?.get(m.id);
      if (!other) return false;
      return other.allSceneKeys.some(k => cell.allSceneKeys.includes(k));
    }).map(m => ({
      member: m,
      cell: dateMap!.get(m.id)!,
    }));

    const otherSceneMates = members.filter(m => {
      if (m.id === techId) return false;
      const other = dateMap?.get(m.id);
      if (!other) return false;
      return !other.allSceneKeys.some(k => cell.allSceneKeys.includes(k));
    }).map(m => ({
      member: m,
      cell: dateMap!.get(m.id)!,
    }));

    const offMates = members.filter(m => m.id !== techId && !dateMap?.has(m.id));

    return {
      member,
      date,
      cell,
      sameSceneMates,
      otherSceneMates,
      offMates,
    };
  }, [selectedCell, matrixData, members]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (dropdownOpen) {
          setDropdownOpen(false);
        } else if (selectedCell) {
          setSelectedCell(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dropdownOpen, selectedCell, onClose]);

  const todayIso = getTodayIso();

  const formatShortDayHeader = (iso: string) => {
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return { dayShort: iso, ddmm: '' };
    const dObj = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
    const dayName = DAY_FR_FULL_MAP[dObj.getDay()]?.toLowerCase() || '';
    const dayShort = DAY_FR_SHORT[dayName] || dayName.slice(0, 3).toUpperCase();
    return { dayShort, ddmm: `${m[3]}/${m[2]}` };
  };

  return (
    <div className="export-overlay" data-testid="squad-matrix-overlay" onClick={onClose}>
      <div
        className="export-modal squad-matrix-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isCompareMode ? 'Croiser les plannings' : 'Planning Escouade Spéciale'}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="export-head squad-modal-head">
          <div className="squad-head-brand">
            <div className="squad-head-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </div>
            <div className="squad-head-titles">
              <div className="export-title">
                {isCompareMode ? 'Croiser les plannings' : 'Planning Escouade Spéciale'}
              </div>
              <div className="squad-head-sub">
                {members.length >= 2
                  ? `${members.length} techniciens · ${sharedDaysCount} jour${sharedDaysCount > 1 ? 's' : ''} en commun`
                  : 'Comparez jours & scènes en commun'}
              </div>
            </div>
          </div>
          <div className="squad-head-actions">
            <button
              type="button"
              className="squad-export-pdf-btn"
              disabled={members.length === 0 || visibleDates.length === 0}
              title="Exporter ce tableau en PDF"
              onClick={async () => {
                try {
                  const { exportSquadPdf } = await import('./lib/exportPdf');
                  const sub = visibleDates.length > 0
                    ? `${formatDateLong(visibleDates[0])} — ${formatDateLong(visibleDates[visibleDates.length - 1])}`
                    : 'Comparatif';
                  await exportSquadPdf({
                    title: isCompareMode ? 'Croiser les plannings' : 'Escouade Spéciale',
                    subtitle: sub,
                    members: members.map(m => ({ id: m.id, name: m.name })),
                    dates: visibleDates,
                    records,
                    matchMember: (emp, memberId) => {
                      const m = members.find(x => x.id === memberId);
                      return m ? recordMatchesSquadMember(emp, m) : false;
                    },
                  });
                  showToast({ tone: 'success', message: 'PDF comparatif exporté' });
                } catch (err) {
                  console.error('Squad PDF export failed', err);
                  showToast({ tone: 'error', message: 'Erreur lors de l’export PDF.' });
                }
              }}
            >
              <IconDownload />
              <span>PDF</span>
            </button>
            {!isCompareMode && onToggleAdminBypass && (isStandby || isAdminBypass) && (
              <button
                type="button"
                className="squad-admin-toggle-btn"
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  padding: '4px 10px',
                  borderRadius: '6px',
                  border: isAdminBypass ? '1px solid #ef4444' : '1px solid #10b981',
                  background: isAdminBypass ? 'rgba(239, 68, 68, 0.15)' : 'rgba(16, 185, 129, 0.15)',
                  color: isAdminBypass ? '#f87171' : '#34d399',
                  cursor: 'pointer',
                }}
                onClick={() => {
                  onToggleAdminBypass(!isAdminBypass);
                  if (!isAdminBypass) {
                    onClose();
                  }
                }}
                title={isAdminBypass ? "Rétablir le mode veille sur cet appareil" : "Déverrouiller l'accès sur cet appareil sans modifier GitHub"}
              >
                {isAdminBypass ? '🔒 Rétablir veille' : '🔓 Déverrouiller'}
              </button>
            )}
            <button type="button" className="export-close" aria-label="Fermer" onClick={onClose}>×</button>
          </div>
        </div>

        {/* Body */}
        <div className="export-body squad-modal-body">
          {/* Composer Card: Search + Quick Actions + Member Chips */}
          <div className="squad-composer-card">
            <div className="squad-composer-top">
              <div className="squad-composer-label">
                <span>Équipe à comparer</span>
                <span className="squad-composer-count">{members.length}</span>
              </div>
              <div className="squad-composer-actions">
                {canQuickAddMe && myProfileInRecords && (
                  <button
                    type="button"
                    className="squad-quick-me-btn"
                    onClick={() => handleAddEmployee(myProfileInRecords)}
                  >
                    <span aria-hidden="true">★</span>
                    <span>+ Moi</span>
                  </button>
                )}
                {isCustomSquad && (
                  <button
                    type="button"
                    className="squad-reset-btn"
                    onClick={handleResetDefault}
                    title={isCompareMode ? 'Vider la sélection' : 'Revenir à la liste par défaut'}
                    data-testid="squad-reset-btn"
                  >
                    {isCompareMode ? 'Vider' : '↺ Défaut'}
                  </button>
                )}
              </div>
            </div>

            <div className="squad-add-bar">
              <div className="squad-add-input-wrap" role="search">
                <span className="squad-add-search-icon" aria-hidden="true">
                  <IconSearch />
                </span>
                <NoAutofillSearchBox
                  className="squad-add-input"
                  value={addQuery}
                  onChange={(v) => {
                    setAddQuery(v);
                    setDropdownOpen(true);
                  }}
                  placeholder="Ajouter un technicien par nom…"
                  ariaLabel="Ajouter un technicien par nom"
                  testId="squad-add-input"
                  onFocus={() => setDropdownOpen(true)}
                  onBlur={() => {
                    window.setTimeout(() => setDropdownOpen(false), 150);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      handleAddAction();
                    } else if (e.key === 'Escape') {
                      e.stopPropagation();
                      setDropdownOpen(false);
                    }
                  }}
                />
                {addQuery && (
                  <button
                    type="button"
                    className="squad-add-clear-btn"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setAddQuery('');
                    }}
                    aria-label="Effacer la saisie"
                  >
                    ✕
                  </button>
                )}
                <button
                  type="button"
                  className="squad-add-btn"
                  disabled={!addQuery.trim() && suggestions.length === 0}
                  onClick={handleAddAction}
                  title="Ajouter ce technicien"
                  aria-label="Ajouter ce technicien"
                  data-testid="squad-add-btn"
                >
                  <span aria-hidden="true">+</span>
                  <span className="squad-add-btn-label">Ajouter</span>
                </button>
              </div>

              {dropdownOpen && (addQuery.trim().length > 0 || (isCompareMode && members.length === 0 && suggestions.length > 0)) && (
                <div className="squad-add-dropdown" role="listbox">
                  {suggestions.length > 0 ? (
                    suggestions.map(emp => {
                      const { last, first } = splitPrettyName(prettyName(emp));
                      return (
                        <button
                          key={emp}
                          type="button"
                          className="squad-add-option"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleAddEmployee(emp);
                          }}
                        >
                          <span className="squad-add-option-name">
                            <strong>{last}</strong>
                            {first ? ` ${first}` : ''}
                          </span>
                          <span className="squad-add-option-pill">+ Ajouter</span>
                        </button>
                      );
                    })
                  ) : (
                    <button
                      type="button"
                      className="squad-add-option is-manual"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleAddAction();
                      }}
                    >
                      <span className="squad-add-option-name">
                        Ajouter « {addQuery.trim()} » manuellement
                      </span>
                      <span className="squad-add-option-pill">+</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {members.length > 0 && (
              <div className="squad-selected-chips" aria-label="Techniciens sélectionnés">
                {members.map(member => {
                  const workedInView = visibleDates.filter(d => matrixData.get(d)?.has(member.id)).length;
                  return (
                    <span
                      key={member.id}
                      className="squad-member-chip"
                      style={{ '--chip-color': member.color } as React.CSSProperties}
                    >
                      <span className="squad-tech-dot" style={{ background: member.color }} />
                      <span className="squad-member-chip-name">{member.short}</span>
                      <span className="squad-member-chip-days">{workedInView}j</span>
                      <button
                        type="button"
                        className="squad-member-chip-rm"
                        onClick={() => handleRemoveMember(member.id)}
                        title={`Retirer ${member.name}`}
                        aria-label={`Retirer ${member.name}`}
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>

          {/* Week Switcher */}
          {weeks.length > 1 && (
            <div className="squad-week-bar">
              <div className="squad-week-pills">
                {weeks.map((w, idx) => {
                  const firstParts = w.dates[0]?.split('-');
                  const lastParts = w.dates[w.dates.length - 1]?.split('-');
                  const rangeStr =
                    firstParts?.length === 3 && lastParts?.length === 3
                      ? `${firstParts[2]}/${firstParts[1]} → ${lastParts[2]}/${lastParts[1]}`
                      : w.label;
                  const semMatch = w.label.match(/(\d+)/);
                  const shortSem = semMatch ? `Sem. ${semMatch[1]}` : `Sem. ${idx + 1}`;
                  const active = selectedWeekIdx === idx;
                  return (
                    <button
                      key={w.label}
                      type="button"
                      className={`squad-week-pill ${active ? 'is-active' : ''}`}
                      onClick={() => setSelectedWeekIdx(idx)}
                    >
                      <strong>{shortSem}</strong>
                      <span className="squad-week-range">{rangeStr}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  className={`squad-week-pill ${selectedWeekIdx === 'ALL' ? 'is-active' : ''}`}
                  onClick={() => setSelectedWeekIdx('ALL')}
                >
                  <strong>Toutes ({allDates.length}j)</strong>
                </button>
              </div>
            </div>
          )}

          {/* Matrix Table or Inviting Empty State */}
          {members.length === 0 ? (
            <div className="squad-empty-state">
              <div className="squad-empty-icon" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                  <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                </svg>
              </div>
              <div className="squad-empty-title">
                {isCompareMode ? 'Composez votre comparatif' : 'Escouade vide'}
              </div>
              <div className="squad-empty-sub">
                {isCompareMode
                  ? 'Ajoutez 2 techniciens ou plus ci-dessus pour repérer instantanément leurs jours et scènes en commun.'
                  : 'Tapez un nom ci-dessus puis appuyez sur + Ajouter pour composer votre escouade.'}
              </div>
              {canQuickAddMe && myProfileInRecords && (
                <button
                  type="button"
                  className="squad-empty-cta"
                  onClick={() => handleAddEmployee(myProfileInRecords)}
                >
                  ★ Ajouter mon profil
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="squad-matrix-stage">
                <div className="squad-table-scroll">
                  <table className="squad-matrix-table">
                    <thead>
                      <tr>
                        <th className="squad-th-tech">
                          <div>Techniciens ({members.length})</div>
                        </th>
                        {visibleDates.map(d => {
                          const { dayShort, ddmm } = formatShortDayHeader(d);
                          const stats = getDayStats(d);
                          const isTodayCol = d === todayIso;
                          const sharedTitle = stats.sharedScenes
                            .map(([, info]) => `${info.sceneName} (${info.techIds.length})`)
                            .join(', ');
                          const highThreshold = members.length > 0 ? Math.max(2, Math.ceil(members.length * 0.6)) : 999;

                          return (
                            <th
                              key={d}
                              className={`squad-th-day ${isTodayCol ? 'is-today' : ''}`}
                            >
                              <div className="squad-th-day-label">
                                <span>{dayShort} {ddmm}</span>
                                {isTodayCol && <span className="squad-today-dot" title="Aujourd'hui" />}
                              </div>
                              <div className="squad-th-badges">
                                <span className={`squad-count-pill ${stats.presentCount >= highThreshold ? 'is-high' : ''}`}>
                                  {stats.presentCount}/{members.length}
                                </span>
                                {stats.sharedScenes.length > 0 && (
                                  <span
                                    className="squad-shared-pill"
                                    title={`Même scène : ${sharedTitle}`}
                                  >
                                    📍{stats.maxSameScene}
                                  </span>
                                )}
                              </div>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {members.map(member => {
                        const workedInView = visibleDates.filter(d => matrixData.get(d)?.has(member.id)).length;
                        return (
                          <tr key={member.id}>
                            <td className="squad-td-tech">
                              <div className="squad-td-tech-inner">
                                <span className="squad-tech-dot" style={{ background: member.color }} />
                                <span className="squad-td-tech-name">{member.short}</span>
                                <span className="squad-td-tech-days">{workedInView}j</span>
                                <button
                                  type="button"
                                  className="squad-remove-tech-btn"
                                  onClick={() => handleRemoveMember(member.id)}
                                  title={`Retirer ${member.name}`}
                                  aria-label={`Retirer ${member.name}`}
                                >
                                  ×
                                </button>
                              </div>
                            </td>
                            {visibleDates.map(d => {
                              const cell = matrixData.get(d)?.get(member.id);
                              const isTodayCol = d === todayIso;

                              if (!cell) {
                                return (
                                  <td
                                    key={d}
                                    className={`squad-td-cell is-off ${isTodayCol ? 'is-today' : ''}`}
                                  >
                                    —
                                  </td>
                                );
                              }

                              const stats = getDayStats(d);
                              const sameSceneCount = stats.sceneToTechs.get(cell.sceneKey)?.techIds.length || 1;
                              const isSharedScene = sameSceneCount >= 2;
                              const scColor = getSceneColor(cell.primaryScene);

                              return (
                                <td
                                  key={d}
                                  className={`squad-td-cell ${isTodayCol ? 'is-today' : ''}`}
                                  onClick={() => setSelectedCell({ techId: member.id, date: d })}
                                >
                                  <button
                                    type="button"
                                    className={`squad-cell-pill ${isSharedScene ? 'is-shared' : 'is-single'}`}
                                    style={{ '--cell-accent': scColor.accent } as React.CSSProperties}
                                    title={`Cliquer pour voir le détail · ${member.name} (${cell.hours})`}
                                  >
                                    {isSharedScene && <span className="squad-pin-icon" aria-hidden="true">📍</span>}
                                    <span className="squad-cell-scene-text">{cell.shortScene}</span>
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="squad-legend-bar">
                <span>📍 Même scène le même jour</span>
                <span aria-hidden="true">·</span>
                <span>Touchez une case pour le détail complet</span>
              </div>
            </>
          )}
        </div>

        {/* Modal Détail au Clic sur une Scène */}
        {selectedData && (
          <div className="squad-detail-overlay" onClick={() => setSelectedCell(null)}>
            <div
              className="squad-detail-card"
              role="dialog"
              aria-modal="true"
              aria-label="Détail du service"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div className="squad-detail-head">
                <div className="squad-detail-head-info">
                  <div className="squad-detail-tech">
                    <span className="squad-tech-dot" style={{ background: selectedData.member.color }} />
                    <span className="squad-detail-tech-name">{selectedData.member.name}</span>
                  </div>
                  <div className="squad-detail-date">
                    {formatDateLong(selectedData.date)}
                  </div>
                </div>
                <button
                  type="button"
                  className="squad-detail-close"
                  onClick={() => setSelectedCell(null)}
                  aria-label="Fermer"
                >
                  ×
                </button>
              </div>

              {/* Main Shift Hero */}
              <div
                className="squad-detail-hero"
                style={{ '--scene-accent': getSceneColor(selectedData.cell.primaryScene).accent } as React.CSSProperties}
              >
                <div className="squad-detail-hero-top">
                  <span className="squad-detail-scene-badge">
                    <span
                      className="squad-scene-mini-dot"
                      style={{ background: getSceneColor(selectedData.cell.primaryScene).accent }}
                    />
                    <span>{selectedData.cell.primaryScene}</span>
                  </span>
                  {selectedData.cell.role && (
                    <span className="squad-detail-role-badge">{selectedData.cell.role}</span>
                  )}
                </div>
                <div className="squad-detail-hero-hours">
                  <span className="squad-detail-hours-icon">🕒</span>
                  <span className="squad-detail-hours-text">{selectedData.cell.hours}</span>
                </div>
              </div>

              {/* Body Content */}
              <div className="squad-detail-body">
                {/* Même scène */}
                <div className={`squad-detail-section ${selectedData.sameSceneMates.length > 0 ? 'is-shared' : ''}`}>
                  <div className="squad-detail-section-title">
                    <span>📍 Sur la même scène ({selectedData.cell.shortScene})</span>
                    <span className={`squad-detail-section-count ${selectedData.sameSceneMates.length > 0 ? 'is-shared' : ''}`}>
                      {selectedData.sameSceneMates.length} collègue{selectedData.sameSceneMates.length > 1 ? 's' : ''}
                    </span>
                  </div>
                  {selectedData.sameSceneMates.length === 0 ? (
                    <div className="squad-detail-empty">
                      {isCompareMode
                        ? "Aucun autre collègue sélectionné sur cette scène ce jour-là."
                        : "Aucun autre collègue de l'escouade sur cette scène ce jour-là."}
                    </div>
                  ) : (
                    <div className="squad-detail-list">
                      {selectedData.sameSceneMates.map(({ member, cell }) => (
                        <div key={member.id} className="squad-detail-item">
                          <div className="squad-detail-item-left">
                            <span className="squad-tech-dot" style={{ background: member.color }} />
                            <span className="squad-detail-item-name">{member.name}</span>
                            {cell.role && <span className="squad-detail-role-mini">{cell.role}</span>}
                          </div>
                          <span className="squad-detail-item-hours">{cell.hours}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Autres scènes le même jour */}
                {selectedData.otherSceneMates.length > 0 && (
                  <div className="squad-detail-section">
                    <div className="squad-detail-section-title">
                      <span>🕒 En poste sur d'autres scènes</span>
                      <span className="squad-detail-section-count">
                        {selectedData.otherSceneMates.length}
                      </span>
                    </div>
                    <div className="squad-detail-list">
                      {selectedData.otherSceneMates.map(({ member, cell }) => {
                        const scColor = getSceneColor(cell.primaryScene);
                        return (
                          <div key={member.id} className="squad-detail-item">
                            <div className="squad-detail-item-left">
                              <span className="squad-tech-dot" style={{ background: member.color }} />
                              <span className="squad-detail-item-name">{member.name}</span>
                              <span
                                className="squad-detail-scene-tag"
                                style={{
                                  color: scColor.accent,
                                  borderColor: `${scColor.accent}55`,
                                }}
                              >
                                {cell.shortScene}
                              </span>
                              {cell.role && <span className="squad-detail-role-mini">{cell.role}</span>}
                            </div>
                            <span className="squad-detail-item-hours">{cell.hours}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Repos / OFF */}
                {selectedData.offMates.length > 0 && (
                  <div className="squad-detail-off">
                    <span className="squad-detail-off-label">Repos / OFF :</span>
                    <span className="squad-detail-off-names">
                      {selectedData.offMates.map(m => m.short).join(', ')}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


