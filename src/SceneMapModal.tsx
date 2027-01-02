import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { PlanningRecord } from './lib/parsePdf';
import { getGoogleMapsUrl, getSceneLocation, type ParkZone, type SceneLocation } from './lib/sceneLocations';
import {
  cleanRoleLabel,
  cleanSceneName,
  compareShiftTimes,
  formatDisplaySceneName,
  getSceneColor,
  getShiftLiveStatus,
  isTrainingScene,
  parseRange,
  prettyName,
  splitPrettyName,
} from './lib/utils';
import { useEscapeKey, useHistoryBack } from './lib/ergo';

type MapLayerMode = 'plan' | 'satellite';
type ParkFilter = 'all' | ParkZone;

const OSM_PLAN_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ESRI_SAT_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const IGN_PLAN_URL =
  'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&FORMAT=image/png&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
const IGN_SAT_URL =
  'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';

function formatTileUrl(template: string, coords: L.Coords): string {
  return template
    .replace('{z}', String(coords.z))
    .replace('{x}', String(coords.x))
    .replace('{y}', String(coords.y));
}

function getPinLabelPosition(locId: string): string {
  if (locId === 'animagique') return 'pos-top';
  if (locId === 'studio-theater') return 'pos-right';
  if (locId === 'studio-d') return 'pos-right-down';
  return 'pos-bottom';
}

function getParkBadgeColor(park: ParkZone): string {
  if (park === 'dlp') return '#ef4444';
  if (park === 'daw') return '#f97316';
  return '#6366f1';
}

function formatCompactDate(dateLabel: string): string {
  const parts = dateLabel.trim().split(/\s+/);
  if (parts.length >= 3) {
    const day = parts[0].slice(0, 3) + '.';
    const num = parts[1];
    const month = parts[2].slice(0, 4) + (parts[2].length > 4 ? '.' : '');
    const rest = parts.length >= 4 ? ` ${parts[3]}` : '';
    return `${day.charAt(0).toUpperCase()}${day.slice(1)} ${num} ${month}${rest}`;
  }
  return dateLabel;
}

interface SceneTech {
  employee: string;
  last: string;
  first: string;
  time: string;
  role: string;
  isLive: boolean;
  sceneKey: string;
  sceneDisplayName: string;
  sceneAccent: string;
}

interface SceneEntry {
  sceneKey: string;
  displayName: string;
  techCount: number;
  liveCount: number;
  rangeLabel: string;
  accent: string;
  isMyScene: boolean;
  isLive: boolean;
  techs: SceneTech[];
}

interface LocationCluster {
  location: SceneLocation;
  scenes: SceneEntry[];
  totalTechs: number;
  liveTechs: number;
  primaryAccent: string;
  hasMyScene: boolean;
  isLiveNow: boolean;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtMin(m: number): string {
  const norm = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(norm / 60)).padStart(2, '0')}:${String(norm % 60).padStart(2, '0')}`;
}

function readDocTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

export function SceneMapModal({
  dateLabel,
  byScene,
  myTodayScenes,
  isToday,
  onClose,
  onSelectScene,
  onSelectEmployee,
}: {
  dateLabel: string;
  byScene: [string, PlanningRecord[]][];
  myTodayScenes: Set<string>;
  isToday: boolean;
  onClose: () => void;
  onSelectScene: (sceneKey: string) => void;
  onSelectEmployee?: (employee: string) => void;
}) {
  useEscapeKey(true, onClose);
  useHistoryBack(true, onClose);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileGroupRef = useRef<L.LayerGroup | null>(null);
  const markersGroupRef = useRef<L.LayerGroup | null>(null);

  const [parkFilter, setParkFilter] = useState<ParkFilter>('all');
  const [onlyLiveNow, setOnlyLiveNow] = useState<boolean>(false);
  const [layerMode, setLayerMode] = useState<MapLayerMode>(() => {
    try {
      return localStorage.getItem('sfx_map_layer') === 'satellite' ? 'satellite' : 'plan';
    } catch {
      return 'plan';
    }
  });
  const [cardHidden, setCardHidden] = useState<boolean>(false);
  const [sheetExpanded, setSheetExpanded] = useState<boolean>(false);
  const [docTheme, setDocTheme] = useState<'dark' | 'light'>(() => readDocTheme());

  const { clusters, unmappedScenes, totalLiveAll, totalAll } = useMemo(() => {
    const map = new Map<string, LocationCluster>();
    const unmapped: string[] = [];
    let liveSum = 0;
    let allSum = 0;

    for (const [sceneKey, recs] of byScene) {
      if (recs.length === 0) continue;
      const displayName = formatDisplaySceneName(sceneKey);
      const loc = getSceneLocation(sceneKey);
      if (!loc) {
        if (!unmapped.includes(displayName)) unmapped.push(displayName);
        continue;
      }

      let minS = Infinity;
      let maxE = -Infinity;
      let isLive = false;
      let sceneLiveCount = 0;

      const accent = getSceneColor(cleanSceneName(sceneKey)).accent;
      const isMyScene = myTodayScenes.has(sceneKey);

      const techs: SceneTech[] = [...recs]
        .sort((a, b) => {
          const tA = isTrainingScene(a.scene) && a.shiftTime ? a.shiftTime : a.time;
          const tB = isTrainingScene(b.scene) && b.shiftTime ? b.shiftTime : b.time;
          const timeDiff = compareShiftTimes(tA, tB);
          if (timeDiff !== 0) return timeDiff;
          return prettyName(a.employee).localeCompare(prettyName(b.employee), 'fr');
        })
        .map(r => {
          const displayedTime = isTrainingScene(r.scene) && r.shiftTime ? r.shiftTime : r.time;
          const rng = parseRange(displayedTime);
          if (rng) {
            const s = rng.start;
            const e = rng.end <= s ? rng.end + 1440 : rng.end;
            if (s < minS) minS = s;
            if (e > maxE) maxE = e;
          }
          const techLive = isToday && getShiftLiveStatus(displayedTime)?.state === 'live';
          if (techLive) {
            isLive = true;
            sceneLiveCount += 1;
          }
          const { last, first } = splitPrettyName(prettyName(r.employee));
          const cleanedRole = r.role ? cleanRoleLabel(r.role) : '';
          return {
            employee: r.employee,
            last,
            first,
            time: displayedTime,
            role: cleanedRole && cleanedRole.toLowerCase() !== 'tech' ? cleanedRole : '',
            isLive: techLive,
            sceneKey,
            sceneDisplayName: displayName,
            sceneAccent: accent,
          };
        });

      liveSum += sceneLiveCount;
      allSum += recs.length;

      const rangeLabel = minS < Infinity && maxE > -Infinity ? `${fmtMin(minS)}–${fmtMin(maxE)}` : '';

      const entry: SceneEntry = {
        sceneKey,
        displayName,
        techCount: recs.length,
        liveCount: sceneLiveCount,
        rangeLabel,
        accent,
        isMyScene,
        isLive,
        techs,
      };

      const existing = map.get(loc.id);
      if (existing) {
        existing.scenes.push(entry);
        existing.totalTechs += recs.length;
        existing.liveTechs += sceneLiveCount;
        if (isMyScene) existing.hasMyScene = true;
        if (isLive) existing.isLiveNow = true;
      } else {
        map.set(loc.id, {
          location: loc,
          scenes: [entry],
          totalTechs: recs.length,
          liveTechs: sceneLiveCount,
          primaryAccent: accent,
          hasMyScene: isMyScene,
          isLiveNow: isLive,
        });
      }
    }

    const list = Array.from(map.values()).sort(
      (a, b) => Number(b.hasMyScene) - Number(a.hasMyScene) || b.totalTechs - a.totalTechs
    );
    return { clusters: list, unmappedScenes: unmapped, totalLiveAll: liveSum, totalAll: allSum };
  }, [byScene, myTodayScenes, isToday]);

  const effectiveClusters = useMemo(() => {
    if (!onlyLiveNow || !isToday) return clusters;
    const out: LocationCluster[] = [];
    for (const c of clusters) {
      const liveScenes = c.scenes
        .map(sc => {
          const lt = sc.techs.filter(t => t.isLive);
          if (lt.length === 0) return null;
          return { ...sc, techCount: lt.length, liveCount: lt.length, techs: lt };
        })
        .filter((x): x is SceneEntry => x !== null);
      if (liveScenes.length === 0) continue;
      const sum = liveScenes.reduce((acc, sc) => acc + sc.techCount, 0);
      out.push({
        ...c,
        scenes: liveScenes,
        totalTechs: sum,
        liveTechs: sum,
        isLiveNow: true,
      });
    }
    return out;
  }, [clusters, onlyLiveNow, isToday]);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const mine = clusters.find(c => c.hasMyScene);
    return mine ? mine.location.id : clusters[0]?.location.id ?? null;
  });
  const [selectedSceneFilter, setSelectedSceneFilter] = useState<string | null>(null);

  const parkCounts = useMemo(() => {
    const counts = { all: 0, dlp: 0, daw: 0, backstage: 0 };
    for (const c of effectiveClusters) {
      counts.all += c.totalTechs;
      counts[c.location.park] += c.totalTechs;
    }
    return counts;
  }, [effectiveClusters]);

  const filteredClusters = useMemo(
    () => (parkFilter === 'all' ? effectiveClusters : effectiveClusters.filter(c => c.location.park === parkFilter)),
    [effectiveClusters, parkFilter]
  );

  const selectedCluster = useMemo(() => {
    if (selectedId) {
      const found = filteredClusters.find(c => c.location.id === selectedId);
      if (found) return found;
    }
    return filteredClusters[0] || null;
  }, [filteredClusters, selectedId]);

  // Reset scene sub-filter when changing cluster
  useEffect(() => {
    setSelectedSceneFilter(null);
  }, [selectedCluster?.location.id]);

  const displayedTechs = useMemo(() => {
    if (!selectedCluster) return [];
    const pool = selectedSceneFilter
      ? selectedCluster.scenes.filter(sc => sc.sceneKey === selectedSceneFilter)
      : selectedCluster.scenes;
    const flat: SceneTech[] = [];
    for (const sc of pool) {
      for (const t of sc.techs) flat.push(t);
    }
    return flat.sort((a, b) => {
      if (a.isLive !== b.isLive) return Number(b.isLive) - Number(a.isLive);
      const td = compareShiftTimes(a.time, b.time);
      if (td !== 0) return td;
      return `${a.last} ${a.first}`.localeCompare(`${b.last} ${b.first}`, 'fr');
    });
  }, [selectedCluster, selectedSceneFilter]);

  const jumpTargetSceneKey = useMemo(() => {
    if (!selectedCluster) return null;
    if (selectedSceneFilter && selectedCluster.scenes.some(sc => sc.sceneKey === selectedSceneFilter)) {
      return selectedSceneFilter;
    }
    return selectedCluster.scenes[0]?.sceneKey ?? null;
  }, [selectedCluster, selectedSceneFilter]);

  const handleSetLayer = (mode: MapLayerMode) => {
    setLayerMode(mode);
    try {
      localStorage.setItem('sfx_map_layer', mode);
    } catch {}
  };

  // Sync theme if changed dynamically
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => setDocTheme(readDocTheme()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  // Initialize Leaflet map once (zoom control disabled — rendered as glass controls)
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [48.8685, 2.7755],
      zoom: 15.5,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      minZoom: 13,
      maxZoom: 19,
      zoomControl: false,
      attributionControl: false,
    });

    L.control.attribution({ prefix: false, position: 'bottomright' }).addTo(map);

    tileGroupRef.current = L.layerGroup().addTo(map);
    markersGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const handleMapTap = () => {
      if (window.innerWidth < 768) {
        setCardHidden(true);
        setSheetExpanded(false);
      }
    };
    map.on('click', handleMapTap);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        map.invalidateSize({ animate: false });
      });
      ro.observe(el);
    }

    return () => {
      map.off('click', handleMapTap);
      ro?.disconnect();
      map.remove();
      mapRef.current = null;
      tileGroupRef.current = null;
      markersGroupRef.current = null;
    };
  }, []);

  // Swap tile layer when layerMode changes with silent IGN fallback
  useEffect(() => {
    const group = tileGroupRef.current;
    if (!group) return;
    group.clearLayers();

    const isSat = layerMode === 'satellite';
    const primaryUrl = isSat ? ESRI_SAT_URL : OSM_PLAN_URL;
    const primaryAttribution = isSat ? 'Imagery © Esri' : '© OpenStreetMap';
    const fallbackUrl = isSat ? IGN_SAT_URL : IGN_PLAN_URL;
    const fallbackAttribution = '© IGN (secours)';

    const primaryLayer = L.tileLayer(primaryUrl, {
      maxZoom: 19,
      attribution: primaryAttribution,
    }).addTo(group);

    let disposed = false;
    let switchedToFallback = false;
    let errorCount = 0;

    const onTileError = (e: L.TileErrorEvent) => {
      if (disposed || !(e.tile instanceof HTMLImageElement)) return;
      if (e.tile.dataset.ignFallback === '1') return;

      e.tile.dataset.ignFallback = '1';
      e.tile.src = formatTileUrl(fallbackUrl, e.coords);

      errorCount += 1;
      if (!switchedToFallback && errorCount >= 3) {
        switchedToFallback = true;
        primaryLayer.off('tileerror', onTileError);
        group.clearLayers();
        L.tileLayer(fallbackUrl, {
          maxZoom: 19,
          attribution: fallbackAttribution,
        }).addTo(group);
      }
    };

    primaryLayer.on('tileerror', onTileError);

    return () => {
      disposed = true;
      primaryLayer.off('tileerror', onTileError);
    };
  }, [layerMode]);

  // Render themed markers with permanent anti-collision micro-labels
  useEffect(() => {
    const group = markersGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const c of filteredClusters) {
      const isSel = selectedCluster?.location.id === c.location.id;
      const isLg = c.totalTechs >= 8;
      const posClass = getPinLabelPosition(c.location.id);
      const classes = [
        'sfx-map-pin',
        isLg ? 'is-lg' : '',
        isSel ? 'is-selected' : '',
        c.hasMyScene ? 'is-my-scene' : '',
        c.isLiveNow ? 'is-live' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const iconSize = isLg ? 38 : 32;
      const icon = L.divIcon({
        className: 'sfx-map-marker-wrap',
        html: `
          <div class="${classes}" style="--pin-color: ${c.primaryAccent};">
            <div class="sfx-map-pin-dot">
              <span class="sfx-map-pin-pulse"></span>
              <span class="sfx-map-pin-count">${c.totalTechs}</span>
            </div>
            <span class="sfx-map-pin-label ${posClass}">${c.hasMyScene ? '★ ' : ''}${escapeHtml(c.location.shortName)}</span>
          </div>
        `,
        iconSize: [iconSize, iconSize],
        iconAnchor: [iconSize / 2, iconSize / 2],
      });

      const marker = L.marker([c.location.lat, c.location.lon], {
        icon,
        zIndexOffset: isSel ? 1000 : c.hasMyScene ? 500 : 100,
        riseOnHover: true,
        title: c.location.name,
      });
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        const map = mapRef.current;
        if (isSel && !cardHidden && map && map.getZoom() < 17) {
          map.flyTo([c.location.lat, c.location.lon], 17.25, { duration: 0.45 });
        } else {
          setSelectedId(c.location.id);
          setCardHidden(false);
        }
      });
      marker.addTo(group);
    }
  }, [filteredClusters, selectedCluster, cardHidden]);

  const cardHiddenRef = useRef(cardHidden);
  cardHiddenRef.current = cardHidden;

  const fitCurrentBounds = useCallback(
    (animate = true) => {
      const map = mapRef.current;
      if (!map || filteredClusters.length === 0) return;

      map.invalidateSize({ animate: false });
      const isDesktop = window.innerWidth >= 768;
      const hidden = cardHiddenRef.current;

      if (filteredClusters.length === 1) {
        const only = filteredClusters[0].location;
        map.setView([only.lat, only.lon], 17.25, { animate });
      } else {
        const bounds = L.latLngBounds(
          filteredClusters.map(c => [c.location.lat, c.location.lon] as [number, number])
        );
        const paddingTopLeft: [number, number] = isDesktop
          ? [hidden ? 64 : 408, 88]
          : [46, 122];
        const mobileSheetReserve = Math.min(410, Math.round(window.innerHeight * 0.48));
        const paddingBottomRight: [number, number] = isDesktop
          ? [120, 74]
          : [52, hidden ? 84 : mobileSheetReserve];
        map.fitBounds(bounds, {
          paddingTopLeft,
          paddingBottomRight,
          maxZoom: 17.25,
          animate,
        });
      }
    },
    [filteredClusters]
  );

  // Fit bounds when opening or changing filters
  useEffect(() => {
    if (filteredClusters.length === 0) return;

    const rafId = window.requestAnimationFrame(() => {
      fitCurrentBounds(false);
    });
    const timer = window.setTimeout(() => {
      fitCurrentBounds(false);
    }, 220);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timer);
    };
  }, [parkFilter, onlyLiveNow, filteredClusters, fitCurrentBounds]);

  const compactDate = formatCompactDate(dateLabel);
  const parkBadgeColor = selectedCluster ? getParkBadgeColor(selectedCluster.location.park) : '#f59e0b';
  const liveCountAll = isToday ? totalLiveAll : 0;

  return (
    <div className="export-overlay scene-map-overlay" data-testid="scene-map-overlay" onClick={onClose}>
      <div
        className="export-modal scene-map-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Carte des scènes"
        onClick={e => e.stopPropagation()}
      >
        {/* Full-bleed interactive map */}
        <div className={`scene-map-canvas-wrap is-${layerMode} is-${docTheme}`}>
          <div ref={mapContainerRef} className="scene-map-canvas" />
        </div>

        {/* Floating top command bar (single row desktop, compact 2-row HUD mobile) */}
        <div className="scene-map-topbar">
          {/* Brand pill */}
          <div className="scene-map-bar-group scene-map-brand-pill scene-map-glass">
            <span className="scene-map-brand-icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
            </span>
            <span className="scene-map-brand-title">Carte des scènes</span>
            <span className="scene-map-brand-date">{compactDate}</span>
          </div>

          {/* Right quick controls (reordered on mobile to share Row 1 with brand) */}
          <div className="scene-map-bar-group scene-map-controls-pill scene-map-glass">
            <div className="scene-map-seg-wrap" role="group" aria-label="Fond de carte">
              <button
                type="button"
                className={layerMode === 'plan' ? 'active' : ''}
                aria-pressed={layerMode === 'plan'}
                onClick={() => handleSetLayer('plan')}
              >
                Plan
              </button>
              <button
                type="button"
                className={layerMode === 'satellite' ? 'active' : ''}
                aria-pressed={layerMode === 'satellite'}
                onClick={() => handleSetLayer('satellite')}
              >
                Sat
              </button>
            </div>

            <button type="button" className="scene-map-close-btn" onClick={onClose} aria-label="Fermer la carte">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Center scrollable zone filter pills + En poste toggle */}
          <div className="scene-map-bar-group scene-map-filter-pill scene-map-glass" role="group" aria-label="Filtrer par secteur">
            {([
              { id: 'all', label: 'Tout', shortLabel: 'Tout' },
              { id: 'dlp', label: 'DLP', shortLabel: 'DLP' },
              { id: 'daw', label: 'DAW', shortLabel: 'DAW' },
              { id: 'backstage', label: 'Backstage', shortLabel: 'Back' },
            ] as Array<{ id: ParkFilter; label: string; shortLabel: string }>)
              .filter(f => f.id === 'all' || parkCounts[f.id] > 0)
              .map(f => (
                <button
                  key={f.id}
                  type="button"
                  className={`scene-map-fpill ${parkFilter === f.id ? 'active' : ''}`}
                  aria-pressed={parkFilter === f.id}
                  onClick={() => {
                    if (parkFilter === f.id) {
                      fitCurrentBounds(true);
                    } else {
                      setParkFilter(f.id);
                    }
                  }}
                >
                  <span className="lbl-full">{f.label}</span>
                  <span className="lbl-short">{f.shortLabel}</span>
                  <span className="cnt">{parkCounts[f.id]}</span>
                </button>
              ))}

            {isToday && liveCountAll > 0 && (
              <>
                <span className="scene-map-filter-sep" aria-hidden="true" />
                <button
                  type="button"
                  className={`scene-map-fpill is-live-toggle ${onlyLiveNow ? 'is-live-active' : ''}`}
                  aria-pressed={onlyLiveNow}
                  onClick={() => setOnlyLiveNow(v => !v)}
                  title={`Filtrer les ${liveCountAll} techniciens en poste maintenant (sur ${totalAll})`}
                >
                  <span className="scene-map-live-dot" aria-hidden="true" />
                  <span>En poste</span>
                  <span className="cnt">{liveCountAll}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Floating Zoom + Recenter Controls */}
        <div className="scene-map-bottom-right">
          <button
            type="button"
            className="scene-map-recenter-btn scene-map-glass"
            onClick={() => fitCurrentBounds(true)}
            title="Recentrer sur les scènes"
            aria-label="Recentrer la carte"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <circle cx="12" cy="12" r="8" />
              <line x1="12" y1="2" x2="12" y2="5" />
              <line x1="12" y1="19" x2="12" y2="22" />
              <line x1="2" y1="12" x2="5" y2="12" />
              <line x1="19" y1="12" x2="22" y2="12" />
            </svg>
            <span className="scene-map-recenter-label">Recentrer</span>
          </button>

          <div className="scene-map-zoom-stack scene-map-glass" role="group" aria-label="Zoom">
            <button type="button" onClick={() => mapRef.current?.zoomIn()} aria-label="Zoomer">+</button>
            <button type="button" onClick={() => mapRef.current?.zoomOut()} aria-label="Dézoomer">−</button>
          </div>
        </div>

        {/* Subtle desktop hint pill */}
        {!cardHidden && filteredClusters.length > 0 && (
          <div className="scene-map-hint-chip scene-map-glass" aria-hidden="true">
            Cliquez un nom pour ouvrir son planning · Fiche repliable
          </div>
        )}

        {/* Floating Detail Card (Desktop bottom-left) / Bottom Sheet (Mobile) */}
        {selectedCluster ? (
          cardHidden ? (
            <button
              type="button"
              className="scene-map-restore-pill scene-map-glass"
              onClick={() => setCardHidden(false)}
              style={{ '--loc-color': selectedCluster.primaryAccent } as React.CSSProperties}
            >
              <span className="scene-map-loc-dot" style={{ background: selectedCluster.primaryAccent }} />
              <strong>{selectedCluster.location.shortName}</strong>
              <span className="scene-map-restore-meta">
                {selectedCluster.totalTechs} tech{selectedCluster.totalTechs > 1 ? 's' : ''}
              </span>
              <span className="scene-map-restore-cta">Voir l’équipe ▴</span>
            </button>
          ) : (
            <section
              className={`scene-map-float-card scene-map-glass ${sheetExpanded ? 'is-expanded' : ''}`}
              style={{ '--park-color': parkBadgeColor } as React.CSSProperties}
              aria-label={`Détails ${selectedCluster.location.name}`}
            >
              {/* Mobile drag/tap handle */}
              <button
                type="button"
                className="scene-map-sheet-handle"
                onClick={() => setSheetExpanded(v => !v)}
                aria-label={sheetExpanded ? 'Réduire la fiche' : 'Agrandir la fiche'}
                aria-expanded={sheetExpanded}
              >
                <span className="scene-map-handle-bar" />
              </button>

              <div className="scene-map-fc-head">
                <div className="scene-map-fc-top">
                  <span className="scene-map-park-tag">
                    <span className="pdot" />
                    {selectedCluster.location.parkLabel}
                  </span>
                  <a
                    href={getGoogleMapsUrl(selectedCluster.location)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="scene-map-gmaps-btn"
                  >
                    Google Maps ↗
                  </a>
                </div>

                <div className="scene-map-fc-title">{selectedCluster.location.name}</div>
                <div className="scene-map-fc-meta">
                  <strong>{selectedCluster.totalTechs} tech{selectedCluster.totalTechs > 1 ? 's' : ''}</strong>
                  {isToday && selectedCluster.liveTechs > 0 && (
                    <>
                      <span>·</span>
                      <span className="is-live-text">{selectedCluster.liveTechs} en poste</span>
                    </>
                  )}
                </div>

                <div className="scene-map-scenes-row" role="tablist" aria-label="Scènes sur ce lieu">
                  {selectedCluster.scenes.length > 1 && (
                    <button
                      type="button"
                      className={`scene-map-scene-pill ${selectedSceneFilter === null ? 'is-active' : ''}`}
                      onClick={() => setSelectedSceneFilter(null)}
                    >
                      <span className="scene-map-scene-name">Tout</span>
                      <span className="scene-map-scene-count">{selectedCluster.totalTechs}</span>
                    </button>
                  )}
                  {selectedCluster.scenes.map(sc => {
                    const isActive =
                      selectedCluster.scenes.length === 1 || selectedSceneFilter === sc.sceneKey;
                    return (
                      <button
                        key={sc.sceneKey}
                        type="button"
                        className={`scene-map-scene-pill ${sc.isMyScene ? 'is-my-scene' : ''} ${isActive ? 'is-active' : ''}`}
                        style={{ '--sc-color': sc.accent } as React.CSSProperties}
                        onClick={() => {
                          if (selectedCluster.scenes.length > 1) {
                            setSelectedSceneFilter(prev => (prev === sc.sceneKey ? null : sc.sceneKey));
                          }
                        }}
                      >
                        <span className="scene-map-scene-name">
                          {sc.isMyScene ? '★ ' : ''}
                          {sc.displayName}
                        </span>
                        <span className="scene-map-scene-count">{sc.techCount}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="scene-map-crew-list" aria-label="Équipe sur ce pôle">
                {displayedTechs.map(t => {
                  const tagText =
                    selectedSceneFilter === null && selectedCluster.scenes.length > 1
                      ? t.sceneDisplayName
                      : t.role;
                  return (
                    <button
                      key={`${t.sceneKey}-${t.employee}-${t.time}`}
                      type="button"
                      className={`scene-map-crew-row ${t.isLive ? 'is-live' : ''}`}
                      onClick={() => onSelectEmployee?.(t.employee)}
                      title={`Ouvrir le planning de ${t.last} ${t.first}`}
                    >
                      <span className={`scene-map-crew-dot ${t.isLive ? 'on' : 'off'}`} aria-hidden="true" />
                      <span className="scene-map-crew-name">
                        <strong>{t.last}</strong>
                        {t.first ? <span> {t.first}</span> : null}
                      </span>
                      {tagText && (
                        <span
                          className="scene-map-crew-role"
                          style={
                            selectedSceneFilter === null && selectedCluster.scenes.length > 1
                              ? { '--tag-color': t.sceneAccent } as React.CSSProperties
                              : undefined
                          }
                        >
                          {tagText}
                        </span>
                      )}
                      {t.time && <span className="scene-map-crew-time">{t.time}</span>}
                      <svg
                        className="scene-map-crew-chev"
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </button>
                  );
                })}
              </div>

              {unmappedScenes.length > 0 && (
                <div className="scene-map-unmapped">
                  Hors carte : {unmappedScenes.join(', ')}
                </div>
              )}

              <div className="scene-map-fc-foot">
                {jumpTargetSceneKey && (
                  <button
                    type="button"
                    className="scene-map-fc-btn-main"
                    onClick={() => onSelectScene(jumpTargetSceneKey)}
                  >
                    Vue globale →
                  </button>
                )}
                <button
                  type="button"
                  className="scene-map-fc-btn-ghost"
                  onClick={() => {
                    setCardHidden(true);
                    setSheetExpanded(false);
                  }}
                >
                  × Masquer
                </button>
              </div>
            </section>
          )
        ) : (
          <div className="scene-map-empty-card scene-map-glass">
            <span>{onlyLiveNow ? 'Personne en poste sur ce secteur.' : 'Aucune scène géolocalisée pour ce filtre.'}</span>
            {onlyLiveNow && (
              <button type="button" className="scene-map-fc-btn-ghost" onClick={() => setOnlyLiveNow(false)}>
                Tout afficher
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
