import type { PlanningRecord } from './parsePdf';
import { cleanRoleLabel, formatDisplaySceneName, isCascadeMaintenanceShift, parseRange, prettyName } from './utils';
import { getGoogleMapsUrl, getSceneLocation } from './sceneLocations';

function slugify(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'planning';
}

function escapeIcsText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatIcsDateTime(y: number, m: number, d: number, totalMinutes: number): string {
  const dt = new Date(y, m - 1, d, 0, totalMinutes, 0, 0);
  return `${dt.getFullYear()}${pad2(dt.getMonth() + 1)}${pad2(dt.getDate())}T${pad2(dt.getHours())}${pad2(dt.getMinutes())}00`;
}

function formatUtcStamp(date: Date): string {
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
}

export function buildEmployeeIcs(employeeName: string, records: PlanningRecord[]): { ics: string; count: number; filename: string } {
  const empPretty = prettyName(employeeName);
  const empSlug = slugify(empPretty);
  const seen = new Set<string>();
  const dtStamp = formatUtcStamp(new Date());

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SFX Planner//Planning Export//FR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(`SFX · ${empPretty}`)}`,
  ];

  const sorted = [...records]
    .filter(r => r.date && r.time && r.time !== 'OFF')
    .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

  let count = 0;

  for (const r of sorted) {
    const timeStr = r.shiftTime || r.time;
    const key = `${r.date}|${timeStr}|${r.scene}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(r.date);
    const rng = parseRange(timeStr);
    if (!match || !rng) continue;

    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const startMin = rng.start;
    const endMin = rng.end <= rng.start ? rng.end + 1440 : rng.end;

    const dtStart = formatIcsDateTime(y, m, d, startMin);
    const dtEnd = formatIcsDateTime(y, m, d, endMin);

    const displayScene = formatDisplaySceneName(r.scene);
    const isMaint = isCascadeMaintenanceShift(r.scene, timeStr);
    const cleanedRole = r.role ? cleanRoleLabel(r.role) : '';
    const hasCustomRole = Boolean(cleanedRole && cleanedRole.toLowerCase() !== 'tech');

    const summaryParts = [`SFX · ${displayScene}`];
    if (isMaint) {
      summaryParts.push('(Maintenance)');
    } else if (hasCustomRole) {
      summaryParts.push(`(${cleanedRole})`);
    }

    const loc = getSceneLocation(r.scene);

    const descLines = [
      `Technicien : ${empPretty}`,
      `Scène : ${displayScene}`,
      `Horaire : ${timeStr}`,
    ];
    if (hasCustomRole) descLines.push(`Rôle : ${cleanedRole}`);
    if (r.time && r.shiftTime && r.time !== r.shiftTime) {
      descLines.push(`Créneau : ${r.time}`);
    }
    if (loc) {
      descLines.push(`Lieu : ${loc.name}`);
      descLines.push(`Google Maps : ${getGoogleMapsUrl(loc)}`);
    }
    descLines.push('', 'Contrôle obligatoire sur UKG personnel.');

    const uid = `sfx-${r.date}-${startMin}-${slugify(displayScene)}-${empSlug}@sfx-planner`;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(summaryParts.join(' '))}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descLines.join('\n'))}`);
    if (loc) {
      lines.push(`LOCATION:${escapeIcsText(loc.address)}`);
      lines.push(`GEO:${loc.lat.toFixed(6)};${loc.lon.toFixed(6)}`);
      lines.push(
        `X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-ADDRESS=${escapeIcsText(loc.address)};X-APPLE-RADIUS=60;X-TITLE=${escapeIcsText(loc.name)}:geo:${loc.lat.toFixed(6)},${loc.lon.toFixed(6)}`
      );
    }
    lines.push('END:VEVENT');
    count++;
  }

  lines.push('END:VCALENDAR');
  return {
    ics: `${lines.join('\r\n')}\r\n`,
    count,
    filename: `planning-sfx-${empSlug}.ics`,
  };
}

export function exportEmployeeIcs(employeeName: string, records: PlanningRecord[]): number {
  const { ics, count, filename } = buildEmployeeIcs(employeeName, records);
  if (count === 0) return 0;

  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return count;
}
