/**
 * Weather Service for Disneyland Paris (Chessy / Marne-la-Vallée)
 * Coordinates: Lat 48.8722, Lon 2.7758
 * Data source: Open-Meteo Free Weather API with offline/fallback resilience & localStorage caching
 */

export interface HourlyWeather {
  timeStr: string; // "14:00"
  fullIso: string; // "2026-09-26T14:00"
  temp: number; // in °C
  weatherCode: number;
  weatherLabel: string;
  weatherIcon: string;
  pop: number; // Probability of precipitation (0-100%)
  precipMm?: number; // Precipitation sum in mm for this 30-min slot
  humidity: number; // Relative humidity (0-100%)
  windSpeed: number; // km/h (constant)
  windGusts: number; // km/h (rafales)
  windDirection: number; // meteorological degrees 0-359 (coming FROM)
  windCardinal: string; // French cardinal (N, NE, SO, O...)
  isCurrentHour: boolean;
  isPast: boolean;
}

export interface DailyWeatherSummary {
  currentTemp: number;
  currentCode: number;
  currentLabel: string;
  currentIcon: string;
  currentHumidity: number;
  currentWind: number;
  currentGusts: number;
  currentWindDir: number;
  currentWindCardinal: string;
  maxWindDay: number;
  maxGustsDay: number;
  tempMin: number;
  tempMax: number;
  locationName: string; // "Disneyland Paris (Chessy)"
  sunrise?: string; // "08:42"
  sunset?: string; // "17:03"
  hourly: HourlyWeather[];
  lastUpdated: string;
  isOffline: boolean;
}

const COMPASS_16 = [
  'N', 'NNE', 'NE', 'ENE',
  'E', 'ESE', 'SE', 'SSE',
  'S', 'SSO', 'SO', 'OSO',
  'O', 'ONO', 'NO', 'NNO',
] as const;

const COMPASS_FULL: Record<string, string> = {
  N: 'Nord', NNE: 'Nord-Nord-Est', NE: 'Nord-Est', ENE: 'Est-Nord-Est',
  E: 'Est', ESE: 'Est-Sud-Est', SE: 'Sud-Est', SSE: 'Sud-Sud-Est',
  S: 'Sud', SSO: 'Sud-Sud-Ouest', SO: 'Sud-Ouest', OSO: 'Ouest-Sud-Ouest',
  O: 'Ouest', ONO: 'Ouest-Nord-Ouest', NO: 'Nord-Ouest', NNO: 'Nord-Nord-Ouest',
};

export function formatWindDirection(deg: number): {
  deg: number;
  cardinal: string;
  fullLabel: string;
  blowDeg: number;
  blowCardinal: string;
  blowFullLabel: string;
} {
  const norm = ((Math.round(deg) % 360) + 360) % 360;
  const idx = Math.round(norm / 22.5) % 16;
  const cardinal = COMPASS_16[idx];
  const blowDeg = (norm + 180) % 360;
  const blowIdx = Math.round(blowDeg / 22.5) % 16;
  const blowCardinal = COMPASS_16[blowIdx];
  return {
    deg: norm,
    cardinal,
    fullLabel: COMPASS_FULL[cardinal] || cardinal,
    blowDeg,
    blowCardinal,
    blowFullLabel: COMPASS_FULL[blowCardinal] || blowCardinal,
  };
}

export type WindSeverity = 'calm' | 'moderate' | 'warning' | 'critical';

export function getWindSeverity(windSpeed: number, windGusts: number): WindSeverity {
  const peak = Math.max(windSpeed, windGusts);
  if (peak > 54) return 'critical';          // > 54 km/h : alerte rouge animée
  if (peak >= 45) return 'warning';          // 45–54 km/h (approche 50 km/h) : alerte ambre animée
  if (peak >= 35 || windSpeed >= 25) return 'moderate';
  return 'calm';
}

export interface WindPeakAlert {
  peakKmh: number;
  timeStr: string;   // "15:00" or "" if live current is highest
  hourLabel: string; // "15h" or "Actuel"
  direction: string; // origin e.g. "SO"
  blowCardinal: string; // target e.g. "NE"
  severity: 'warning' | 'critical';
}

function formatSlotLabel(timeStr: string): string {
  const h = parseInt(timeStr.slice(0, 2), 10);
  const m = parseInt(timeStr.slice(3, 5), 10);
  return m > 0 ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

export function getDailyWindPeakAlert(weather: DailyWeatherSummary | null): WindPeakAlert | null {
  if (!weather) return null;
  let bestPeak = Math.max(weather.currentWind, weather.currentGusts);
  let bestTimeStr = '';
  let bestHourLabel = 'Actuel';
  let bestDirDeg = weather.currentWindDir;

  for (const h of weather.hourly) {
    if (h.isPast) continue;
    const p = Math.max(h.windSpeed, h.windGusts);
    if (p > bestPeak) {
      bestPeak = p;
      bestTimeStr = h.timeStr;
      bestHourLabel = formatSlotLabel(h.timeStr);
      bestDirDeg = h.windDirection;
    }
  }

  if (bestPeak <= 45) return null;
  const dirInfo = formatWindDirection(bestDirDeg);
  return {
    peakKmh: bestPeak,
    timeStr: bestTimeStr,
    hourLabel: bestHourLabel,
    direction: dirInfo.cardinal,
    blowCardinal: dirInfo.blowCardinal,
    severity: bestPeak > 54 ? 'critical' : 'warning',
  };
}

const WMO_MAP: Record<number, { label: string; icon: string; dayIcon: string; nightIcon: string }> = {
  0: { label: 'Ciel dégagé', icon: '☀️', dayIcon: '☀️', nightIcon: '🌙' },
  1: { label: 'Ensoleillé', icon: '🌤️', dayIcon: '🌤️', nightIcon: '🌤️' },
  2: { label: 'Éclaircies', icon: '⛅', dayIcon: '⛅', nightIcon: '☁️' },
  3: { label: 'Couvert', icon: '☁️', dayIcon: '☁️', nightIcon: '☁️' },
  45: { label: 'Brouillard', icon: '🌫️', dayIcon: '🌫️', nightIcon: '🌫️' },
  48: { label: 'Brouillard givrant', icon: '🌫️', dayIcon: '🌫️', nightIcon: '🌫️' },
  51: { label: 'Bruine légère', icon: '🌦️', dayIcon: '🌦️', nightIcon: '🌧️' },
  53: { label: 'Bruine modérée', icon: '🌦️', dayIcon: '🌦️', nightIcon: '🌧️' },
  55: { label: 'Bruine dense', icon: '🌧️', dayIcon: '🌧️', nightIcon: '🌧️' },
  61: { label: 'Pluie faible', icon: '🌦️', dayIcon: '🌦️', nightIcon: '🌧️' },
  63: { label: 'Pluie modérée', icon: '🌧️', dayIcon: '🌧️', nightIcon: '🌧️' },
  65: { label: 'Forte pluie', icon: '🌧️', dayIcon: '🌧️', nightIcon: '🌧️' },
  71: { label: 'Neige faible', icon: '🌨️', dayIcon: '🌨️', nightIcon: '🌨️' },
  73: { label: 'Neige modérée', icon: '🌨️', dayIcon: '🌨️', nightIcon: '🌨️' },
  75: { label: 'Forte neige', icon: '❄️', dayIcon: '❄️', nightIcon: '❄️' },
  80: { label: 'Averses faibles', icon: '🌦️', dayIcon: '🌦️', nightIcon: '🌧️' },
  81: { label: 'Averses modérées', icon: '🌧️', dayIcon: '🌧️', nightIcon: '🌧️' },
  82: { label: 'Violentes averses', icon: '⛈️', dayIcon: '⛈️', nightIcon: '⛈️' },
  95: { label: 'Orageux', icon: '⛈️', dayIcon: '⛈️', nightIcon: '⛈️' },
  96: { label: 'Orage avec grêle', icon: '⛈️', dayIcon: '⛈️', nightIcon: '⛈️' },
};

function parseClockMinutes(hhmm?: string): number | undefined {
  if (!hhmm) return undefined;
  const m = hhmm.match(/(\d{2}):(\d{2})/);
  if (!m) return undefined;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

export function getWeatherInfo(
  code: number,
  slotMin = 12 * 60,
  sunriseMin?: number,
  sunsetMin?: number,
): { label: string; icon: string } {
  const sr = sunriseMin ?? 7 * 60;
  const ss = sunsetMin ?? 20 * 60;
  // Support legacy hour-only callers (0..23) cleanly as well as minutes (0..1439)
  const mins = slotMin <= 24 ? slotMin * 60 : slotMin;
  const isNight = mins < sr || mins >= ss;
  const match = WMO_MAP[code] || { label: 'Nuageux', icon: '⛅', dayIcon: '⛅', nightIcon: '☁️' };
  let label = match.label;
  if (isNight) {
    if (code === 0) label = 'Nuit claire';
    else if (code === 1) label = 'Peu nuageux';
    else if (code === 2) label = 'Nuageux';
  }
  return {
    label,
    icon: isNight ? match.nightIcon : match.dayIcon,
  };
}

const CACHE_KEY = 'dlp_weather_cache_v5';
const CACHE_TTL = 10 * 60 * 1000; // 10 mins

function toSlotMinutes(hour: number, minute: number): number {
  return hour * 60 + (minute >= 30 ? 30 : 0);
}

// Fallback realistic weather generator for Chessy / Marne-la-Vallée based on date & current 30-min slot
function getFallbackWeather(): DailyWeatherSummary {
  const now = new Date();
  const currentHour = now.getHours();
  const currentMinute = now.getMinutes();
  const currentSlotMin = toSlotMinutes(currentHour, currentMinute);
  const todayIso = now.toISOString().split('T')[0];

  const hourly: HourlyWeather[] = [];
  const baseTemp = 17;

  for (let h = 8; h <= 23; h++) {
    for (const m of [0, 30]) {
      const slotMin = h * 60 + m;
      const tempOffset = Math.sin(((h + m / 60 - 8) / 15.5) * Math.PI) * 7;
      const temp = Math.round(baseTemp + tempOffset);
      const pop = h >= 14 && h <= 17 ? 20 : 5;
      const humidity = Math.round(72 - Math.sin(((h + m / 60 - 8) / 15.5) * Math.PI) * 18);
      const weatherCode = pop > 15 ? 2 : 1;
      const info = getWeatherInfo(weatherCode, h);
      const windSpeed = 12 + ((h + (m === 30 ? 1 : 0)) % 5);
      const windGusts = Math.round(windSpeed * 1.7 + (h % 4));
      const windDir = (225 + (h - 8) * 3 + (m === 30 ? 1 : 0)) % 360;
      const dirInfo = formatWindDirection(windDir);
      const hh = String(h).padStart(2, '0');
      const mm = String(m).padStart(2, '0');

      hourly.push({
        timeStr: `${hh}:${mm}`,
        fullIso: `${todayIso}T${hh}:${mm}`,
        temp,
        weatherCode,
        weatherLabel: info.label,
        weatherIcon: info.icon,
        pop,
        humidity,
        windSpeed,
        windGusts,
        windDirection: dirInfo.deg,
        windCardinal: dirInfo.cardinal,
        isCurrentHour: slotMin === currentSlotMin,
        isPast: slotMin < currentSlotMin,
      });
    }
  }

  const currentInfo = getWeatherInfo(1, currentHour);
  const temps = hourly.map(item => item.temp);
  const winds = hourly.map(item => item.windSpeed);
  const gusts = hourly.map(item => item.windGusts);
  const curDir = formatWindDirection(235);

  return {
    currentTemp: Math.round(baseTemp + Math.sin(((currentHour - 8) / 15) * Math.PI) * 7),
    currentCode: 1,
    currentLabel: currentInfo.label,
    currentIcon: currentInfo.icon,
    currentHumidity: 68,
    currentWind: 14,
    currentGusts: 26,
    currentWindDir: curDir.deg,
    currentWindCardinal: curDir.cardinal,
    maxWindDay: Math.max(...winds),
    maxGustsDay: Math.max(...gusts),
    tempMin: Math.min(...temps),
    tempMax: Math.max(...temps),
    locationName: 'Disneyland Paris · Chessy',
    hourly,
    lastUpdated: `${String(currentHour).padStart(2, '0')}:${String(currentMinute).padStart(2, '0')}`,
    isOffline: true,
  };
}

export async function fetchDlpWeather(forceRefresh = false): Promise<DailyWeatherSummary> {
  const now = new Date();
  const todayIso = now.toISOString().split('T')[0];
  const currentHour = now.getHours();
  const currentMinute = now.getMinutes();
  const updatedStr = `${String(currentHour).padStart(2, '0')}:${String(currentMinute).padStart(2, '0')}`;

  const currentSlotMin = toSlotMinutes(currentHour, currentMinute);

  // 1. Check local cache (skipped when user explicitly clicks refresh)
  if (!forceRefresh) {
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Date.now() - parsed.timestamp < CACHE_TTL && parsed.date === todayIso) {
          // Update isCurrentHour and isPast flags based on live 30-min slot
          parsed.data.hourly = parsed.data.hourly.map((h: HourlyWeather) => {
            const hVal = parseInt(h.timeStr.slice(0, 2), 10);
            const mVal = parseInt(h.timeStr.slice(3, 5), 10) || 0;
            const slotMin = hVal * 60 + mVal;
            return {
              ...h,
              isCurrentHour: slotMin === currentSlotMin,
              isPast: slotMin < currentSlotMin,
            };
          });
          return parsed.data;
        }
      }
    } catch {
      // Ignore localStorage parse errors
    }
  }

  // 2. Fetch live data from Open-Meteo (Météo-France AROME 1.3 km via meteofrance_seamless + real sunrise/sunset)
  try {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=48.8722&longitude=2.7758&models=meteofrance_seamless&minutely_15=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m&hourly=temperature_2m,relative_humidity_2m,precipitation_probability,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m&daily=sunrise,sunset&timezone=Europe%2FParis&forecast_days=1';
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (!data.hourly || !data.hourly.time) {
      throw new Error('Invalid Open-Meteo format');
    }

    const sunriseRaw: string | undefined = data.daily?.sunrise?.[0];
    const sunsetRaw: string | undefined = data.daily?.sunset?.[0];
    const sunrise = sunriseRaw ? sunriseRaw.slice(11, 16) : undefined;
    const sunset = sunsetRaw ? sunsetRaw.slice(11, 16) : undefined;
    const sunriseMin = parseClockMinutes(sunrise);
    const sunsetMin = parseClockMinutes(sunset);

    const times: string[] = data.hourly.time;
    const temperatures: number[] = data.hourly.temperature_2m;
    const weatherCodes: number[] = data.hourly.weather_code;
    const pops: (number | null)[] = data.hourly.precipitation_probability || [];
    const hums: number[] = data.hourly.relative_humidity_2m || [];
    const winds: number[] = data.hourly.wind_speed_10m || [];
    const gustsArr: number[] = data.hourly.wind_gusts_10m || [];
    const dirsArr: number[] = data.hourly.wind_direction_10m || [];

    const popByHour = new Map<number, number>();
    for (let i = 0; i < times.length; i++) {
      const hourPart = parseInt(times[i].slice(11, 13), 10);
      popByHour.set(hourPart, Math.round(pops[i] ?? 0));
    }

    const hourly: HourlyWeather[] = [];
    const m15 = data.minutely_15;
    if (m15 && Array.isArray(m15.time) && m15.time.length > 0) {
      const mTimes: string[] = m15.time;
      const mTemps: number[] = m15.temperature_2m || [];
      const mHum: number[] = m15.relative_humidity_2m || [];
      const mPrecip: (number | null)[] = m15.precipitation || [];
      const mCodes: number[] = m15.weather_code || [];
      const mWinds: number[] = m15.wind_speed_10m || [];
      const mGusts: number[] = m15.wind_gusts_10m || [];
      const mDirs: number[] = m15.wind_direction_10m || [];

      for (let i = 0; i < mTimes.length; i++) {
        const iso = mTimes[i];
        const hourPart = parseInt(iso.slice(11, 13), 10);
        const minPart = parseInt(iso.slice(14, 16), 10);

        if (hourPart < 8 || hourPart > 23) continue;
        if (minPart !== 0 && minPart !== 30) continue;

        const slotMin = hourPart * 60 + minPart;
        const wCode = mCodes[i] ?? 0;
        const info = getWeatherInfo(wCode, slotMin, sunriseMin, sunsetMin);
        const wSpeed = Math.round(mWinds[i] ?? 0);
        const gustA = mGusts[i] ?? wSpeed;
        const gustB = i + 1 < mGusts.length && mTimes[i + 1]?.slice(0, 13) === iso.slice(0, 13)
          ? (mGusts[i + 1] ?? gustA)
          : gustA;
        const wGust = Math.round(Math.max(gustA, gustB));
        const pA = Number(mPrecip[i] ?? 0);
        const pB = i + 1 < mPrecip.length && mTimes[i + 1]?.slice(0, 13) === iso.slice(0, 13)
          ? Number(mPrecip[i + 1] ?? 0)
          : 0;
        const precipMm = Math.round((pA + pB) * 10) / 10;
        const wDirInfo = formatWindDirection(mDirs[i] ?? 0);
        const hh = String(hourPart).padStart(2, '0');
        const mm = String(minPart).padStart(2, '0');

        hourly.push({
          timeStr: `${hh}:${mm}`,
          fullIso: iso,
          temp: Math.round(mTemps[i] ?? 0),
          weatherCode: wCode,
          weatherLabel: info.label,
          weatherIcon: info.icon,
          pop: popByHour.get(hourPart) ?? 0,
          precipMm,
          humidity: Math.round(mHum[i] ?? 0),
          windSpeed: wSpeed,
          windGusts: Math.max(wGust, wSpeed),
          windDirection: wDirInfo.deg,
          windCardinal: wDirInfo.cardinal,
          isCurrentHour: slotMin === currentSlotMin,
          isPast: slotMin < currentSlotMin,
        });
      }
    } else {
      for (let i = 0; i < times.length; i++) {
        const iso = times[i];
        const hourPart = parseInt(iso.slice(11, 13), 10);

        if (hourPart >= 8 && hourPart <= 23) {
          const slotMin = hourPart * 60;
          const wCode = weatherCodes[i] ?? 0;
          const info = getWeatherInfo(wCode, slotMin, sunriseMin, sunsetMin);
          const wSpeed = Math.round(winds[i] ?? 0);
          const wGust = Math.round(gustsArr[i] ?? wSpeed);
          const wDirInfo = formatWindDirection(dirsArr[i] ?? 0);
          hourly.push({
            timeStr: `${String(hourPart).padStart(2, '0')}:00`,
            fullIso: iso,
            temp: Math.round(temperatures[i]),
            weatherCode: wCode,
            weatherLabel: info.label,
            weatherIcon: info.icon,
            pop: Math.round(pops[i] ?? 0),
            humidity: Math.round(hums[i] ?? 0),
            windSpeed: wSpeed,
            windGusts: Math.max(wGust, wSpeed),
            windDirection: wDirInfo.deg,
            windCardinal: wDirInfo.cardinal,
            isCurrentHour: slotMin === currentSlotMin,
            isPast: slotMin < currentSlotMin,
          });
        }
      }
    }

    const currentHourItem = hourly.find(h => h.isCurrentHour);
    const currentTemp = data.current ? Math.round(data.current.temperature_2m) : (currentHourItem?.temp ?? 18);
    const currentCode = data.current ? data.current.weather_code : (currentHourItem?.weatherCode ?? 1);
    const currentHumidity = data.current && data.current.relative_humidity_2m != null
      ? Math.round(data.current.relative_humidity_2m)
      : (currentHourItem?.humidity ?? 0);
    const currentWind = data.current ? Math.round(data.current.wind_speed_10m) : (currentHourItem?.windSpeed ?? 10);
    const currentGustsRaw = data.current && data.current.wind_gusts_10m != null
      ? Math.round(data.current.wind_gusts_10m)
      : (currentHourItem?.windGusts ?? currentWind);
    const currentGusts = Math.max(currentGustsRaw, currentWind);
    const currentDirRaw = data.current && data.current.wind_direction_10m != null
      ? data.current.wind_direction_10m
      : (currentHourItem?.windDirection ?? 0);
    const currentDirInfo = formatWindDirection(currentDirRaw);
    const currentInfo = getWeatherInfo(currentCode, currentHour * 60 + currentMinute, sunriseMin, sunsetMin);

    const temps = hourly.map(h => h.temp);
    const windVals = hourly.map(h => h.windSpeed);
    const gustVals = hourly.map(h => h.windGusts);
    const summary: DailyWeatherSummary = {
      currentTemp,
      currentCode,
      currentLabel: currentInfo.label,
      currentIcon: currentInfo.icon,
      currentHumidity,
      currentWind,
      currentGusts,
      currentWindDir: currentDirInfo.deg,
      currentWindCardinal: currentDirInfo.cardinal,
      maxWindDay: Math.max(...windVals, currentWind),
      maxGustsDay: Math.max(...gustVals, currentGusts),
      tempMin: Math.min(...temps),
      tempMax: Math.max(...temps),
      locationName: 'Disneyland Paris · Chessy',
      sunrise,
      sunset,
      hourly,
      lastUpdated: updatedStr,
      isOffline: false,
    };

    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({
          timestamp: Date.now(),
          date: todayIso,
          data: summary,
        })
      );
    } catch {}

    return summary;
  } catch (err) {
    console.warn('Live weather fetch failed, using fallback:', err);
    return getFallbackWeather();
  }
}
