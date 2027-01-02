import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { PlanningRecord } from './lib/parsePdf';
import { getGoogleMapsUrl, getSceneLocation, type ParkZone, type SceneLocation } from './lib/sceneLocations';
import { cleanRoleLabel, cleanSceneName, compareShiftTimes, formatDisplaySceneName, getSceneColor, getShiftLiveStatus, isTrainingScene, parseRange, prettyName, splitPrettyName } from './lib/utils';
import { useEscapeKey, useHistoryBack } from './lib/ergo';
import { fetchDlpWeather, formatWindDirection, getWindSeverity, type DailyWeatherSummary } from './lib/weather';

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

interface SceneTech {
  employee: string;
  last: string;
  first: string;
  time: string;
  role: string;
}

interface SceneEntry {
  sceneKey: string;
  displayName: string;
  techCount: number;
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
}: {
  dateLabel: string;
  byScene: [string, PlanningRecord[]][];
  myTodayScenes: Set<string>;
  isToday: boolean;
  onClose: () => void;
  onSelectScene: (sceneKey: string) => void;
}) {
  useEscapeKey(true, onClose);
  useHistoryBack(true, onClose);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileGroupRef = useRef<L.LayerGroup | null>(null);
  const markersGroupRef = useRef<L.LayerGroup | null>(null);

  const [parkFilter, setParkFilter] = useState<ParkFilter>('all');
  const [layerMode, setLayerMode] = useState<MapLayerMode>(() => {
    try {
      return localStorage.getItem('sfx_map_layer') === 'satellite' ? 'satellite' : 'plan';
    } catch {
      return 'plan';
    }
  });
  const [docTheme, setDocTheme] = useState<'dark' | 'light'>(() => readDocTheme());
  const [zoomLevel, setZoomLevel] = useState<number>(15.5);
  const [weather, setWeather] = useState<DailyWeatherSummary | null>(null);

  const { clusters, unmappedScenes } = useMemo(() => {
    const map = new Map<string, LocationCluster>();
    const unmapped: string[] = [];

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

      for (const r of recs) {
        const tStr = (r as PlanningRecord & { shiftTime?: string }).shiftTime || r.time;
        const rng = parseRange(tStr);
        if (rng) {
          const s = rng.start;
          const e = rng.end <= s ? rng.end + 1440 : rng.end;
          if (s < minS) minS = s;
          if (e > maxE) maxE = e;
        }
        if (isToday && getShiftLiveStatus(tStr)?.state === 'live') {
          isLive = true;
        }
      }

      const rangeLabel = minS < Infinity && maxE > -Infinity ? `${fmtMin(minS)}–${fmtMin(maxE)}` : '';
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
          const { last, first } = splitPrettyName(prettyName(r.employee));
          const cleanedRole = r.role ? cleanRoleLabel(r.role) : '';
          return {
            employee: r.employee,
            last,
            first,
            time: displayedTime,
            role: cleanedRole && cleanedRole.toLowerCase() !== 'tech' ? cleanedRole : '',
          };
        });

      const entry: SceneEntry = {
        sceneKey,
        displayName,
        techCount: recs.length,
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
        if (isMyScene) existing.hasMyScene = true;
        if (isLive) existing.isLiveNow = true;
      } else {
        map.set(loc.id, {
          location: loc,
          scenes: [entry],
          totalTechs: recs.length,
          primaryAccent: accent,
          hasMyScene: isMyScene,
          isLiveNow: isLive,
        });
      }
    }

    const list = Array.from(map.values()).sort(
      (a, b) => Number(b.hasMyScene) - Number(a.hasMyScene) || b.totalTechs - a.totalTechs
    );
    return { clusters: list, unmappedScenes: unmapped };
  }, [byScene, myTodayScenes, isToday]);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const mine = clusters.find(c => c.hasMyScene);
    return mine ? mine.location.id : clusters[0]?.location.id ?? null;
  });
  const [expandedSceneKey, setExpandedSceneKey] = useState<string | null>(null);

  const filteredClusters = useMemo(
    () => (parkFilter === 'all' ? clusters : clusters.filter(c => c.location.park === parkFilter)),
    [clusters, parkFilter]
  );

  const selectedCluster = useMemo(() => {
    if (selectedId) {
      const found = filteredClusters.find(c => c.location.id === selectedId);
      if (found) return found;
    }
    return filteredClusters[0] || null;
  }, [filteredClusters, selectedId]);

  const activeScene = useMemo(() => {
    if (!selectedCluster) return null;
    if (expandedSceneKey) {
      const match = selectedCluster.scenes.find(sc => sc.sceneKey === expandedSceneKey);
      if (match) return match;
    }
    if (selectedCluster.scenes.length === 1) {
      return selectedCluster.scenes[0];
    }
    return null;
  }, [selectedCluster, expandedSceneKey]);

  const parkCounts = useMemo(() => {
    const counts = { all: 0, dlp: 0, daw: 0, backstage: 0 };
    for (const c of clusters) {
      counts.all += c.totalTechs;
      counts[c.location.park] += c.totalTechs;
    }
    return counts;
  }, [clusters]);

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

  // Load cached wind telemetry for overlay
  useEffect(() => {
    let active = true;
    fetchDlpWeather(false)
      .then(data => {
        if (active) setWeather(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Initialize Leaflet map once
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
      zoomControl: true,
      attributionControl: false,
    });

    L.control.attribution({ prefix: false }).addTo(map);

    tileGroupRef.current = L.layerGroup().addTo(map);
    markersGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const handleZoomEnd = () => {
      setZoomLevel(map.getZoom());
    };
    map.on('zoomend', handleZoomEnd);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        map.invalidateSize({ animate: false });
      });
      ro.observe(el);
    }

    return () => {
      map.off('zoomend', handleZoomEnd);
      ro?.disconnect();
      map.remove();
      mapRef.current = null;
      tileGroupRef.current = null;
      markersGroupRef.current = null;
    };
  }, []);

  // Swap tile layer when layerMode changes (dark/light plan styling handled via CSS filter)
  // Falls back silently to IGN Géoplateforme (Plan IGN v2 / BD ORTHO) if primary tiles fail.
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

  // Render themed markers
  useEffect(() => {
    const group = markersGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const c of filteredClusters) {
      const isSel = selectedCluster?.location.id === c.location.id;
      const classes = [
        'sfx-map-pin',
        isSel ? 'is-selected' : '',
        c.hasMyScene ? 'is-my-scene' : '',
        c.isLiveNow ? 'is-live' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const icon = L.divIcon({
        className: 'sfx-map-marker-wrap',
        html: `
          <div class="${classes}" style="--pin-color: ${c.primaryAccent};">
            <div class="sfx-map-pin-dot">
              <span class="sfx-map-pin-pulse"></span>
              <span class="sfx-map-pin-count">${c.totalTechs}</span>
            </div>
            <span class="sfx-map-pin-label">${c.hasMyScene ? '★ ' : ''}${escapeHtml(c.location.shortName)}</span>
          </div>
        `,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      const marker = L.marker([c.location.lat, c.location.lon], {
        icon,
        zIndexOffset: isSel ? 1000 : c.hasMyScene ? 500 : 100,
        riseOnHover: true,
        title: c.location.name,
      });
      marker.on('click', () => {
        const map = mapRef.current;
        if (isSel && map && map.getZoom() < 17) {
          map.flyTo([c.location.lat, c.location.lon], 17.25, { duration: 0.45 });
        } else {
          setSelectedId(c.location.id);
        }
      });
      marker.addTo(group);
    }
  }, [filteredClusters, selectedCluster]);

  const fitCurrentBounds = useCallback(
    (animate = true) => {
      const map = mapRef.current;
      if (!map || filteredClusters.length === 0) return;

      map.invalidateSize({ animate: false });
      if (filteredClusters.length === 1) {
        const only = filteredClusters[0].location;
        map.setView([only.lat, only.lon], 17.5, { animate });
      } else {
        const bounds = L.latLngBounds(filteredClusters.map(c => [c.location.lat, c.location.lon] as [number, number]));
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 17.5, animate });
      }
      setZoomLevel(map.getZoom());
    },
    [filteredClusters]
  );

  // Fit map bounds on open / park filter change (after initial layout and modal animation)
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
  }, [parkFilter, filteredClusters, fitCurrentBounds]);

  const windDir = weather ? formatWindDirection(weather.currentWindDir) : null;
  const windSev = weather ? getWindSeverity(weather.currentWind, weather.currentGusts) : 'calm';

  return (
    <div className="export-overlay scene-map-overlay" data-testid="scene-map-overlay" onClick={onClose}>
      <div className="export-modal scene-map-modal" role="dialog" aria-modal="true" aria-label="Carte des scènes" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="export-head scene-map-head">
          <div style={{ minWidth: 0 }}>
            <div className="export-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--amber)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
              <span>Carte des scènes</span>
            </div>
            <div className="scene-map-subtitle">{dateLabel}</div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fermer la carte">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Filter & Layer Toolbar */}
        <div className="scene-map-toolbar">
          <div className="scene-map-filters" role="group" aria-label="Filtrer par secteur">
            {([
              { id: 'all', label: `Tout (${parkCounts.all})` },
              { id: 'dlp', label: `Disneyland (${parkCounts.dlp})` },
              { id: 'daw', label: `Adventure (${parkCounts.daw})` },
              { id: 'backstage', label: `Backstage (${parkCounts.backstage})` },
            ] as Array<{ id: ParkFilter; label: string }>)
              .filter(f => f.id === 'all' || parkCounts[f.id] > 0)
              .map(f => (
                <button
                  key={f.id}
                  type="button"
                  className={parkFilter === f.id ? 'active' : ''}
                  aria-pressed={parkFilter === f.id}
                  onClick={() => {
                    if (parkFilter === f.id) {
                      fitCurrentBounds(true);
                    } else {
                      setParkFilter(f.id);
                    }
                  }}
                >
                  {f.label}
                </button>
              ))}
          </div>

          <div className="scene-map-layer-switch" role="group" aria-label="Fond de carte">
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
              Satellite
            </button>
          </div>
        </div>

        {/* Interactive Map Container */}
        <div
          className={`scene-map-canvas-wrap is-${layerMode} is-${docTheme}`}
          data-zoom-detail={zoomLevel >= 16.5 ? 'full' : 'compact'}
        >
          <div ref={mapContainerRef} className="scene-map-canvas" />

          <button
            type="button"
            className="scene-map-recenter-btn"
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

          {weather && windDir && (
            <div
              className={`scene-map-wind-pill is-wind-${windSev}`}
              title={`Provenance : ${windDir.fullLabel} (${windDir.deg}°) · Souffle vers : ${windDir.blowFullLabel} (sens de la flèche)`}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                style={{ transform: `rotate(${windDir.blowDeg}deg)`, flexShrink: 0 }}
                aria-hidden="true"
              >
                <path d="M12 3l6 15-6-3.5L6 18l6-15z" fill="currentColor" />
              </svg>
              <span>{weather.currentWind}/{weather.currentGusts} km/h</span>
              <span className="scene-map-wind-dir">De {windDir.cardinal} → {windDir.blowCardinal}</span>
            </div>
          )}
        </div>

        {/* Bottom Detail Card */}
        <div className="scene-map-sheet">
          {selectedCluster ? (
            <>
              <div className="scene-map-sheet-head">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="scene-map-loc-title">
                    <span className="scene-map-loc-dot" style={{ background: selectedCluster.primaryAccent }} />
                    <span>{selectedCluster.location.name}</span>
                  </div>
                  <div className="scene-map-loc-meta">
                    <span>{selectedCluster.location.parkLabel}</span>
                    <span>·</span>
                    <span>{selectedCluster.totalTechs} tech{selectedCluster.totalTechs > 1 ? 's' : ''}</span>
                  </div>
                </div>
                <a
                  href={getGoogleMapsUrl(selectedCluster.location)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="scene-map-gmaps-btn"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                    <circle cx="12" cy="10" r="3" />
                  </svg>
                  <span>Google Maps</span>
                </a>
              </div>

              <div className="scene-map-scenes-row">
                {selectedCluster.scenes.map(sc => {
                  const isActive = activeScene?.sceneKey === sc.sceneKey;
                  return (
                    <button
                      key={sc.sceneKey}
                      type="button"
                      className={`scene-map-scene-pill ${sc.isMyScene ? 'is-my-scene' : ''} ${isActive ? 'is-active' : ''}`}
                      style={{ '--sc-color': sc.accent } as React.CSSProperties}
                      aria-expanded={isActive}
                      onClick={() => {
                        setExpandedSceneKey(prev => (prev === sc.sceneKey && selectedCluster.scenes.length > 1 ? null : sc.sceneKey));
                      }}
                    >
                      <span className="scene-map-scene-name">
                        {sc.isMyScene ? '★ ' : ''}
                        {sc.displayName}
                      </span>
                      {sc.rangeLabel && <span className="scene-map-scene-time">{sc.rangeLabel}</span>}
                      <span className="scene-map-scene-count">{sc.techCount}</span>
                    </button>
                  );
                })}
              </div>

              {activeScene && (
                <div className="scene-map-techs-panel">
                  <div className="scene-map-techs-list" aria-label={`Équipe ${activeScene.displayName}`}>
                    {activeScene.techs.map(t => (
                      <span
                        key={`${t.employee}-${t.time}`}
                        className="scene-map-tech-chip"
                        title={t.role ? `${t.last} ${t.first} · ${t.role} · ${t.time}` : `${t.last} ${t.first} · ${t.time}`}
                      >
                        <strong>{t.last}</strong>
                        {t.first ? ` ${t.first}` : ''}
                        {t.time && <span className="scene-map-tech-time">{t.time}</span>}
                      </span>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="scene-map-jump-btn"
                    onClick={() => onSelectScene(activeScene.sceneKey)}
                  >
                    Ouvrir →
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="scene-map-empty">Aucune scène géolocalisée pour ce filtre.</div>
          )}

          {unmappedScenes.length > 0 && (
            <div className="scene-map-unmapped">
              Hors carte : {unmappedScenes.join(', ')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
