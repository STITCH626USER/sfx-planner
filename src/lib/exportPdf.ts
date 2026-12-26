import { jsPDF } from 'jspdf';
import type { PlanningRecord } from './parsePdf';
import { isTrainingScene, getSceneColor, timesMatch, prettyName, splitPrettyName, dayInitials, cleanSceneName, formatDisplaySceneName, isCascadeMaintenanceShift, compareShiftTimes, parseRange, cleanRoleLabel } from './utils';

/* ─── Design Tokens (matches app CSS) ─── */
const AMBER2:  [number,number,number] = [232, 130, 30];
const VIOLET:  [number,number,number] = [108, 92,  231];
const WHITE:   [number,number,number] = [255, 255, 255];
const INK:     [number,number,number] = [22,  28,  46];
const MUTED:   [number,number,number] = [100, 110, 130];
// const DIVIDER: [number,number,number] = [220, 225, 235];

const MONTH_FR: Record<string,string> = {
  '01':'janv.','02':'févr.','03':'mars','04':'avril','05':'mai',
  '06':'juin','07':'juil.','08':'août','09':'sept.','10':'oct.',
  '11':'nov.','12':'déc.',
};
const DAY_FR_FULL  = ['Dimanche','Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi'];
const DAY_FR_SHORT = ['Dim.','Lun.','Mar.','Mer.','Jeu.','Ven.','Sam.'];

function cleanText(t: string): string {
  return (t||'').replace(/[Ø<ß"«»®©]/g,'').replace(/^ENT[-_\s]+/i, '').replace(/\bENT\b[-_\s]*/gi, '').replace(/\s+/g,' ').trim();
}
function weekdayFromIso(iso: string): number|null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));
  return isNaN(d.getTime()) ? null : d.getUTCDay();
}
function fmtDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return iso;
  const wd = weekdayFromIso(iso); const pf = wd !== null ? `${DAY_FR_FULL[wd]} ` : '';
  return `${pf}${+m[3]} ${MONTH_FR[m[2]]??m[2]} ${m[1]}`;
}
function fmtDateShort(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return iso;
  const wd = weekdayFromIso(iso); const pf = wd !== null ? `${DAY_FR_SHORT[wd]} ` : '';
  return `${pf}${m[3]}/${m[2]}`;
}
function initials(name: string): string {
  return dayInitials(name);
}
function slug(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||'scene';
}

export interface PdfExportOptions {
  bw?: boolean;
}

/* ─── Eco-Ink / B&W Print Wrapper ─── */
function applyEcoBwMode(doc: jsPDF): void {
  const origFill = doc.setFillColor.bind(doc) as (...args: any[]) => jsPDF;
  const origDraw = doc.setDrawColor.bind(doc) as (...args: any[]) => jsPDF;
  const origText = doc.setTextColor.bind(doc) as (...args: any[]) => jsPDF;

  const toRgb = (args: any[]): [number, number, number] | null => {
    if (args.length >= 3 && typeof args[0] === 'number' && typeof args[1] === 'number' && typeof args[2] === 'number') {
      return [args[0], args[1], args[2]];
    }
    if (args.length === 1 && typeof args[0] === 'number') {
      return [args[0], args[0], args[0]];
    }
    return null;
  };

  const lum = ([r, g, b]: [number, number, number]) => 0.299 * r + 0.587 * g + 0.114 * b;

  (doc as any).setFillColor = (...args: any[]) => {
    const rgb = toRgb(args);
    if (!rgb) return origFill(...args);
    const l = lum(rgb);
    if (l >= 250) return origFill(255, 255, 255);
    if (l >= 225) return origFill(247, 248, 250);
    return origFill(236, 238, 242);
  };

  (doc as any).setDrawColor = (...args: any[]) => {
    const rgb = toRgb(args);
    if (!rgb) return origDraw(...args);
    const l = lum(rgb);
    if (l >= 210) return origDraw(190, 195, 202);
    return origDraw(75, 82, 94);
  };

  (doc as any).setTextColor = (...args: any[]) => {
    const rgb = toRgb(args);
    if (!rgb) return origText(...args);
    const l = lum(rgb);
    if (l >= 210) return origText(18, 22, 30);
    if (l >= 140) return origText(90, 98, 110);
    return origText(22, 26, 36);
  };
}

/* ─── Automatic Page X / Y Footer Pagination ─── */
function applyPageNumbers(doc: jsPDF, marginX: number): void {
  const totalPages = doc.getNumberOfPages();
  if (totalPages <= 0) return;
  const pageH = doc.internal.pageSize.getHeight();
  const fy = pageH - 9.0;
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    setPdfFont(doc, 'body', 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(120, 130, 146);
    doc.text(`· Page ${p}/${totalPages}`, marginX + 18.5, fy + 2.5);
  }
}

/* ─── Direct PDF Download (Mobile & Desktop) ─── */
export async function downloadOrSharePdf(doc: jsPDF, filename: string): Promise<void> {
  if (typeof window === 'undefined') {
    doc.save(filename);
    return;
  }

  const blob = doc.output('blob');
  const blobUrl = URL.createObjectURL(blob);

  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      if (document.body.contains(a)) {
        document.body.removeChild(a);
      }
      URL.revokeObjectURL(blobUrl);
    }, 4000);
  } catch {
    doc.save(filename);
  }
}

/* ─── Logo cache ─── */
let logoPromise: Promise<string|null>|null = null;
function getLogoDataUrl(): Promise<string|null> {
  if (logoPromise) return logoPromise;
  return logoPromise = (async () => {
    try {
      const base = (typeof window!=='undefined'&&(window as unknown as {__BASE_URL__:string}).__BASE_URL__)||((import.meta as unknown as {env:{BASE_URL?:string}}).env?.BASE_URL??'/');
      const res = await fetch(`${base}sfx-dragon-logo.jpg?v=5`);
      if (!res.ok) return null;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      return await new Promise<string>((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const size = Math.min(img.width, img.height);
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) return resolve(objUrl);
          
          ctx.beginPath();
          ctx.arc(size/2, size/2, size/2, 0, Math.PI * 2, true);
          ctx.closePath();
          ctx.clip();
          
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, size, size);
          
          const dx = (img.width - size) / 2;
          const dy = (img.height - size) / 2;
          ctx.drawImage(img, dx, dy, size, size, 0, 0, size, size);
          
          resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = reject;
        img.src = objUrl;
      });
    } catch { return null; }
  })();
}

/* ─── Embedded Proposition 3 Fonts (Outfit + Plus Jakarta Sans) ─── */
interface PdfFontData {
  outfitSemiBold: string;
  outfitBold: string;
  jakartaRegular: string;
  jakartaBold: string;
  jakartaItalic: string;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

let pdfFontsPromise: Promise<PdfFontData | null> | null = null;
function loadPdfFonts(): Promise<PdfFontData | null> {
  if (pdfFontsPromise) return pdfFontsPromise;
  return (pdfFontsPromise = (async () => {
    try {
      const base =
        (typeof window !== 'undefined' && (window as unknown as { __BASE_URL__: string }).__BASE_URL__) ||
        ((import.meta as unknown as { env: { BASE_URL?: string } }).env?.BASE_URL ?? '/');
      const fetchFont = async (filename: string) => {
        const res = await fetch(`${base}fonts/${filename}`);
        if (!res.ok) throw new Error(`Font fetch failed: ${filename}`);
        return arrayBufferToBase64(await res.arrayBuffer());
      };
      const [outfitSemiBold, outfitBold, jakartaRegular, jakartaBold, jakartaItalic] = await Promise.all([
        fetchFont('Outfit-SemiBold.ttf'),
        fetchFont('Outfit-Bold.ttf'),
        fetchFont('PlusJakartaSans-Regular.ttf'),
        fetchFont('PlusJakartaSans-Bold.ttf'),
        fetchFont('PlusJakartaSans-Italic.ttf'),
      ]);
      return { outfitSemiBold, outfitBold, jakartaRegular, jakartaBold, jakartaItalic };
    } catch {
      pdfFontsPromise = null;
      return null;
    }
  })());
}

async function registerPdfFonts(doc: jsPDF): Promise<void> {
  const fonts = await loadPdfFonts();
  if (!fonts) return;
  try {
    doc.addFileToVFS('Outfit-SemiBold.ttf', fonts.outfitSemiBold);
    doc.addFont('Outfit-SemiBold.ttf', 'Outfit', 'normal');
    doc.addFileToVFS('Outfit-Bold.ttf', fonts.outfitBold);
    doc.addFont('Outfit-Bold.ttf', 'Outfit', 'bold');
    doc.addFileToVFS('PlusJakartaSans-Regular.ttf', fonts.jakartaRegular);
    doc.addFont('PlusJakartaSans-Regular.ttf', 'PlusJakartaSans', 'normal');
    doc.addFileToVFS('PlusJakartaSans-Bold.ttf', fonts.jakartaBold);
    doc.addFont('PlusJakartaSans-Bold.ttf', 'PlusJakartaSans', 'bold');
    doc.addFileToVFS('PlusJakartaSans-Italic.ttf', fonts.jakartaItalic);
    doc.addFont('PlusJakartaSans-Italic.ttf', 'PlusJakartaSans', 'italic');
    (doc as unknown as { __sfxCustomFonts?: boolean }).__sfxCustomFonts = true;
    doc.setFont('PlusJakartaSans', 'normal');
  } catch {
    (doc as unknown as { __sfxCustomFonts?: boolean }).__sfxCustomFonts = false;
  }
}

function setPdfFont(
  doc: jsPDF,
  family: 'display' | 'body',
  style: 'normal' | 'bold' | 'italic' = 'normal'
): void {
  if ((doc as unknown as { __sfxCustomFonts?: boolean }).__sfxCustomFonts) {
    if (family === 'display') {
      doc.setFont('Outfit', style === 'bold' ? 'bold' : 'normal');
    } else {
      doc.setFont('PlusJakartaSans', style);
    }
  } else {
    doc.setFont('helvetica', style);
  }
}

/* ─── Premium Header (Clean SFX Planner Console Bar) ─── */
function drawPremiumHeader(doc: jsPDF, pageW: number, marginX: number, y: number,
  title: string, subtitle: string, logo: string|null, rightLabel = 'SFX PLANNER', statsBadge?: string): number {
  const h = 20;
  const innerW = pageW - marginX * 2;

  // Print-friendly Light Header: Pure white card with subtle slate-300 border
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(203, 213, 225); // Slate-300
  doc.setLineWidth(0.3);
  doc.roundedRect(marginX, y, innerW, h, 2.0, 2.0, 'FD');

  // Logo
  let tx = marginX + 6;
  if (logo) {
    try {
      const lx = marginX + 3.5;
      const ly = y + 2.8;
      const ls = 14.4;
      doc.addImage(logo, 'PNG', lx, ly, ls, ls);
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.3);
      doc.circle(lx + ls / 2, ly + ls / 2, ls / 2 + 0.2, 'S');
      tx = lx + ls + 4.5;
    } catch { /* ignore */ }
  }

  // Title (Technician name in uppercase, dark ink)
  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(13.5);
  doc.setTextColor(15, 23, 42); // Slate-900
  doc.text(cleanText(title).toUpperCase(), tx, y + 8.2);

  // Subtitle (Period readout)
  setPdfFont(doc, 'body', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105); // Slate-600
  const cleanSub = cleanText(subtitle).replace(/\s*-\s*/, ' — ');
  doc.text(cleanSub, tx, y + 14.0);

  // Stats badge (clean readout in light warm pill)
  if (statsBadge) {
    setPdfFont(doc, 'display', 'bold');
    doc.setFontSize(7.5);
    const badgeW = doc.getTextWidth(statsBadge) + 8;
    const bx = pageW - marginX - 36 - badgeW;
    const by = y + 5.0;
    doc.setFillColor(254, 243, 199); // Amber-100
    doc.setDrawColor(252, 211, 77);  // Amber-300
    doc.setLineWidth(0.25);
    doc.roundedRect(bx, by, badgeW, 8.5, 1.5, 1.5, 'FD');
    doc.setTextColor(180, 83, 9);   // Amber-700
    doc.text(statsBadge, bx + badgeW / 2, by + 5.8, { align: 'center' });
  }

  // Right label
  const rightX = pageW - marginX - 5;
  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...AMBER2);
  doc.text(rightLabel, rightX, y + 11.0, { align: 'right' });

  return y + h + 4;
}

/* ─── Premium Footer (Clean Status Bar) ─── */
function drawPremiumFooter(doc: jsPDF, pageW: number, pageH: number, marginX: number) {
  const fy = pageH - 9.0;
  // Slate dividing line
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.3);
  doc.line(marginX, fy - 2, pageW - marginX, fy - 2);

  // Left status
  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(100, 116, 139);
  doc.text("SFX PLANNER", marginX + 1, fy + 2.5);

  // Center UKG warning (exact text matching permanent bottom popup, ASCII safe)
  setPdfFont(doc, 'body', 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(...AMBER2);
  doc.text("Contrôle obligatoire sur UKG personnel. Se rapprocher de la coordination pour les formations.", pageW / 2, fy + 2.5, { align: 'center' });

  // Right date (no "Document officiel" per user request)
  setPdfFont(doc, 'body', 'normal');
  doc.setFontSize(6.2);
  doc.setTextColor(148, 163, 184);
  const now = new Date();
  const dStr = `${now.getDate().toString().padStart(2, '0')}/${(now.getMonth() + 1).toString().padStart(2, '0')}/${now.getFullYear()}`;
  doc.text(`Édité le ${dStr}`, pageW - marginX - 1, fy + 2.5, { align: 'right' });
}

/* ─── Avatar circle with initials ─── */
function drawAvatar(doc: jsPDF, x: number, y: number, name: string, color: [number,number,number], size = 4.5) {
  const cx = x + size/2; const cy = y + size/2;
  doc.setFillColor(...color); doc.circle(cx, cy, size/2, 'F');
  // Dark overlay for text contrast
  doc.setTextColor(...WHITE); setPdfFont(doc, 'display', 'bold'); doc.setFontSize(size*1.4);
  doc.text(initials(name), cx, cy, {align:'center', baseline:'middle'});
}

/* ─── Scene Card ─── */
/* ─── Night Shift & Cascade Maintenance Tokens ─── */
const NIGHT_BG: [number, number, number] = [238, 242, 255];     // Indigo-50
const NIGHT_BORDER: [number, number, number] = [165, 180, 252]; // Indigo-300
const NIGHT_PILL_BG: [number, number, number] = [30, 41, 59];   // Slate-800
const NIGHT_PILL_BORDER: [number, number, number] = [79, 70, 229]; // Indigo-600
const NIGHT_ACCENT: [number, number, number] = [67, 56, 202];   // Indigo-700

const MAINT_BG: [number, number, number] = [255, 251, 235];     // Amber-50
const MAINT_BORDER: [number, number, number] = [252, 211, 77];  // Amber-300
const MAINT_PILL_BG: [number, number, number] = [180, 83, 9];   // Amber-700
const MAINT_PILL_BORDER: [number, number, number] = [217, 119, 6]; // Amber-600

function drawMaintenanceSectionHeader(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  count?: number,
  compact = false
) {
  const barH = compact ? 3.8 : 4.2;
  const label = count && count > 1 ? `MAINTENANCE (${count})` : 'MAINTENANCE';
  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(compact ? 4.6 : 5.0);
  const textW = doc.getTextWidth(label);
  const badgeW = textW + (compact ? 4.2 : 4.8);
  const badgeH = compact ? 3.3 : 3.6;
  const by = y + (barH - badgeH) / 2;

  doc.setDrawColor(...MAINT_BORDER);
  doc.setLineWidth(0.22);
  doc.line(x, y + barH / 2, x + w, y + barH / 2);

  doc.setFillColor(...MAINT_PILL_BG);
  doc.setDrawColor(...MAINT_PILL_BORDER);
  doc.setLineWidth(0.2);
  doc.roundedRect(x, by, badgeW, badgeH, 0.9, 0.9, 'FD');

  doc.setTextColor(255, 255, 255);
  doc.text(label, x + badgeW / 2, by + badgeH * 0.71, { align: 'center' });
}

function isNightShift(timeStr: string): boolean {
  if (!timeStr || /^off$/i.test(timeStr)) return false;
  const m = timeStr.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (!m) return false;
  const startH = parseInt(m[1], 10);
  const endH = parseInt(m[3], 10);
  if (startH >= 20 || startH < 5) return true;
  if (startH >= 18 && endH >= 3 && endH <= 9) return true;
  return false;
}

function drawMoonIcon(
  doc: jsPDF,
  cx: number,
  cy: number,
  r: number,
  bgRgb: [number, number, number],
  moonRgb: [number, number, number] = [251, 191, 36]
) {
  doc.setFillColor(...moonRgb);
  doc.circle(cx, cy, r, 'F');
  doc.setFillColor(...bgRgb);
  doc.circle(cx + r * 0.42, cy - r * 0.22, r * 0.82, 'F');
}

function drawNightSectionHeader(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  count?: number,
  compact = false
) {
  const barH = compact ? 3.8 : 4.2;
  const label = count && count > 1 ? `ÉQUIPE DE NUIT (${count})` : 'ÉQUIPE DE NUIT';
  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(compact ? 4.6 : 5.0);
  const textW = doc.getTextWidth(label);
  const badgeW = textW + (compact ? 6.2 : 6.8);
  const badgeH = compact ? 3.3 : 3.6;
  const by = y + (barH - badgeH) / 2;

  // Horizontal accent line across full width
  doc.setDrawColor(...NIGHT_BORDER);
  doc.setLineWidth(0.22);
  doc.line(x, y + barH / 2, x + w, y + barH / 2);

  // Dark indigo pill on left
  doc.setFillColor(...NIGHT_PILL_BG);
  doc.setDrawColor(...NIGHT_PILL_BORDER);
  doc.setLineWidth(0.2);
  doc.roundedRect(x, by, badgeW, badgeH, 0.9, 0.9, 'FD');

  // Crescent moon icon
  drawMoonIcon(doc, x + 2.1, by + badgeH / 2, compact ? 0.85 : 0.95, NIGHT_PILL_BG);

  // Label text
  doc.setTextColor(255, 255, 255);
  doc.text(label, x + 4.0, by + badgeH * 0.71);
}

/* ─── Role Pill Style for PDF (Print-Friendly High Contrast) ─── */
function getPdfRoleColors(role: string): { bg: [number, number, number]; border: [number, number, number]; text: [number, number, number] } {
  const r = (role || '').toLowerCase();
  if (r.includes('regie') || r.includes('régie')) {
    return { bg: [254, 243, 199], border: [245, 158, 11], text: [146, 64, 14] }; // Amber Gold
  }
  if (r.includes('chefdetir') || r.includes('chef de tir')) {
    return { bg: [255, 237, 213], border: [249, 115, 22], text: [154, 52, 18] }; // Pyro Orange
  }
  if (r.includes('pupitreur')) {
    return { bg: [250, 232, 255], border: [217, 70, 239], text: [134, 25, 143] }; // Console Magenta
  }
  if (r.includes('coord') || r.includes('lead') || r.includes('asst')) {
    return { bg: [255, 228, 230], border: [244, 63, 94], text: [159, 18, 57] }; // Rose Coral
  }
  if (r.includes('secu') || r.includes('ponton') || r.includes('bassin')) {
    return { bg: [204, 251, 241], border: [20, 184, 166], text: [17, 94, 89] }; // Teal
  }
  if (r.includes('runner')) {
    return { bg: [209, 250, 229], border: [16, 185, 129], text: [6, 95, 70] }; // Emerald
  }
  if (r.includes('atelier') || r.includes('bunker') || r.includes('magasin') || r.includes('parkwide')) {
    return { bg: [224, 242, 254], border: [56, 189, 248], text: [3, 105, 161] }; // Sky Blue
  }
  return { bg: [241, 245, 249], border: [203, 213, 225], text: [71, 85, 105] }; // Slate neutral
}

/* ─── Compact card dimensions ─── */
const C_HEADER = 6.8;  // card header height mm
const C_PAD_T  = 1.0;  // padding top
const C_PAD_B  = 1.6;  // padding bottom
const C_CARD_GAP = 3.0; // gap between cards
const C_ROW_H  = 5.2;  // row height
const C_GUTTER = 4.2;  // column gutter
const C_MARGIN = 10;   // page margin

function calcSceneCardContentH(
  rows: Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>,
  rowH: number,
  themeColorName?: string
): number {
  if (rows.length === 0) return rowH;
  let contentH = 0;
  let nightCount = 0;
  let maintCount = 0;
  for (const r of rows) {
    contentH += r.subtext ? rowH + 2.4 : rowH;
    if (isNightShift(r.time)) nightCount++;
    else if (themeColorName && isCascadeMaintenanceShift(themeColorName, r.time)) maintCount++;
  }
  if (maintCount > 0) {
    const hasShowRows = rows.length > maintCount + nightCount;
    contentH += 4.6 + (hasShowRows ? 1.4 : 0);
  }
  if (nightCount > 0) {
    contentH += 4.6; // Night section header height
  }
  return contentH;
}

function drawSceneCard(doc: jsPDF, x: number, y: number, w: number,
  headerText: string, rows: Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>,
  rowH: number, themeColorName: string, dateStr?: string, amplitude?: string): number {
  const sc = getSceneColor(themeColorName);
  const headerH = C_HEADER;
  const padX = 3.5; const padTop = C_PAD_T; const padBot = C_PAD_B;

  const getTier = (t: string) => {
    if (isNightShift(t)) return 2;
    if (isCascadeMaintenanceShift(themeColorName, t)) return 0;
    return 1;
  };

  // Maintenance (0) -> Day/Show (1) -> Night (2)
  const sortedRows = [...rows].sort((a, b) => getTier(a.time) - getTier(b.time));

  const maintCount = sortedRows.filter(r => isCascadeMaintenanceShift(themeColorName, r.time)).length;
  const nightCount = sortedRows.filter(r => isNightShift(r.time)).length;
  const contentH = calcSceneCardContentH(sortedRows, rowH, themeColorName);
  const cardH = Math.max(dateStr ? 16 : 0, headerH + padTop + contentH + padBot);

  const cardX = x;
  const cardW = w;

  // Card background (White with crisp slate border)
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(214, 222, 233);
  doc.setLineWidth(0.25);
  doc.roundedRect(cardX, y, cardW, cardH, 2.2, 2.2, 'FD');

  // Header band (Rich scene tint)
  doc.setFillColor(sc.rgbBg[0], sc.rgbBg[1], sc.rgbBg[2]);
  doc.roundedRect(cardX, y, cardW, headerH, 2.2, 2.2, 'F');
  doc.rect(cardX, y + 2.2, cardW, headerH - 2.2, 'F');

  // Bottom line of header
  doc.setDrawColor(sc.rgbAccent[0], sc.rgbAccent[1], sc.rgbAccent[2]);
  doc.setLineWidth(0.2);
  doc.line(cardX, y + headerH, cardX + cardW, y + headerH);

  // Re-stroke outer rounded border cleanly over the header band
  doc.setDrawColor(
    Math.round(sc.rgbAccent[0] * 0.35 + 203 * 0.65),
    Math.round(sc.rgbAccent[1] * 0.35 + 213 * 0.65),
    Math.round(sc.rgbAccent[2] * 0.35 + 225 * 0.65)
  );
  doc.setLineWidth(0.25);
  doc.roundedRect(cardX, y, cardW, cardH, 2.2, 2.2, 'S');

  // Scene dot + Scene name
  const dotX = cardX + padX + 1.2;
  const dotY = y + headerH / 2;
  doc.setFillColor(sc.rgbAccent[0], sc.rgbAccent[1], sc.rgbAccent[2]);
  doc.circle(dotX, dotY, 1.2, 'F');

  // Right count badge inside header
  const countStr = `${sortedRows.length}`;
  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(6.5);
  const countW = Math.max(5.2, doc.getTextWidth(countStr) + 3.2);
  const countH = 4.4;
  const countX = cardX + cardW - padX - countW;
  const countY = y + (headerH - countH) / 2;
  doc.setFillColor(sc.rgbAccent[0], sc.rgbAccent[1], sc.rgbAccent[2]);
  doc.roundedRect(countX, countY, countW, countH, 1.2, 1.2, 'F');
  doc.setTextColor(255, 255, 255);
  doc.text(countStr, countX + countW / 2, countY + 3.1, { align: 'center' });

  // Scene title
  setPdfFont(doc, 'display', 'bold');
  doc.setTextColor(sc.rgbText[0], sc.rgbText[1], sc.rgbText[2]);
  let snSize = 8.0;
  doc.setFontSize(snSize);
  const maxWText = countX - (dotX + 2.5) - 2;
  let sn = cleanText(headerText);
  while (doc.getTextWidth(sn) > maxWText && snSize > 5.5) {
    snSize -= 0.4;
    doc.setFontSize(snSize);
  }
  if (doc.getTextWidth(sn) > maxWText) {
    sn = doc.splitTextToSize(sn, maxWText)[0] as string;
  }
  doc.text(sn, dotX + 2.6, y + headerH * 0.67);
  if (amplitude) {
    const snEnd = dotX + 2.6 + doc.getTextWidth(sn);
    setPdfFont(doc, 'body', 'normal');
    doc.setFontSize(5.5);
    doc.setTextColor(71, 85, 105);
    const ampStr = `  ·  ${amplitude}`;
    if (snEnd + doc.getTextWidth(ampStr) < countX - 1.5) {
      doc.text(ampStr, snEnd, y + headerH * 0.66);
    }
  }

  // Rows
  let ry = y + headerH + padTop;
  if (sortedRows.length === 0) {
    setPdfFont(doc, 'body', 'italic'); doc.setFontSize(7); doc.setTextColor(...MUTED);
    doc.text('Aucun technicien', cardX + padX + 2, ry + rowH * 0.62);
  } else {
    let maintSectionStarted = false;
    let nightSectionStarted = false;
    for (let rIdx = 0; rIdx < sortedRows.length; rIdx++) {
      const row = sortedRows[rIdx];
      const isNight = isNightShift(row.time);
      const isMaint = !isNight && isCascadeMaintenanceShift(themeColorName, row.time);
      const prevIsMaint = rIdx > 0 && !isNightShift(sortedRows[rIdx - 1].time) && isCascadeMaintenanceShift(themeColorName, sortedRows[rIdx - 1].time);
      const currentH = row.subtext ? rowH + 2.4 : rowH;

      if (isMaint && !maintSectionStarted) {
        maintSectionStarted = true;
        let maintRowsH = 0;
        for (const mr of sortedRows) {
          if (!isNightShift(mr.time) && isCascadeMaintenanceShift(themeColorName, mr.time)) {
            maintRowsH += mr.subtext ? rowH + 2.4 : rowH;
          }
        }
        const maintBoxH = 4.6 + maintRowsH + 0.4;
        doc.setFillColor(...MAINT_BG);
        doc.setDrawColor(...MAINT_BORDER);
        doc.setLineWidth(0.2);
        doc.roundedRect(cardX + 1.8, ry + 0.2, cardW - 3.6, maintBoxH, 1.2, 1.2, 'FD');

        drawMaintenanceSectionHeader(doc, cardX + padX + 0.2, ry + 0.4, cardW - padX * 2 - 0.4, maintCount, false);
        ry += 4.6;
      } else if (!isMaint && prevIsMaint && !isNight) {
        ry += 1.4;
      }

      if (isNight && !nightSectionStarted) {
        nightSectionStarted = true;
        // Draw soft night background block for all remaining night rows
        const remH = (y + cardH - padBot) - ry + 0.6;
        doc.setFillColor(...NIGHT_BG);
        doc.setDrawColor(...NIGHT_BORDER);
        doc.setLineWidth(0.2);
        doc.roundedRect(cardX + 1.8, ry + 0.2, cardW - 3.6, remH, 1.2, 1.2, 'FD');

        drawNightSectionHeader(doc, cardX + padX + 0.2, ry + 0.4, cardW - padX * 2 - 0.4, nightCount, false);
        ry += 4.6;
      } else if (rIdx > 0 && !(isMaint && !maintSectionStarted) && !(!isMaint && prevIsMaint)) {
        const prevRow = sortedRows[rIdx - 1];
        const isShiftGroupChange = isNightShift(prevRow.time) === isNight && compareShiftTimes(prevRow.time, row.time) !== 0;
        // Subtle separator inside same shift group; crisper divider between distinct shift-time groups
        if (isShiftGroupChange) {
          doc.setDrawColor(190, 200, 216);
          doc.setLineWidth(0.28);
        } else {
          doc.setDrawColor(isNight ? 214 : 241, isNight ? 222 : 245, isNight ? 248 : 249);
          doc.setLineWidth(0.18);
        }
        doc.line(cardX + 3.2, ry, cardX + cardW - 2.5, ry);
      }

      const avSize = 3.6;
      const avColor: [number, number, number] = row.isFO ? VIOLET : (isNight ? NIGHT_ACCENT : sc.rgbAccent);
      const mainRowCenterY = ry + rowH / 2;
      drawAvatar(doc, cardX + padX + 0.8, mainRowCenterY - avSize / 2, row.name, avColor, avSize);

      const nameX = cardX + padX + 0.8 + avSize + 1.8;

      // Time pill on far right
      const timeStr = (row.time || '').replace(/\s*-\s*/, ' - ');
      setPdfFont(doc, 'body', 'bold'); doc.setFontSize(6.4);
      const tw = doc.getTextWidth(timeStr) + 3.8;
      const th = 3.9;
      const px = cardX + cardW - padX - tw;
      const py = mainRowCenterY - th / 2;

      const isOff = /^off$/i.test(timeStr);
      const pillColor: [number, number, number] = isOff ? [241, 245, 249] : (isNight ? NIGHT_PILL_BG : sc.rgbBg);
      const pillBorder: [number, number, number] = isOff ? [203, 213, 225] : (isNight ? NIGHT_PILL_BORDER : sc.rgbAccent);
      const pillText: [number, number, number] = isOff ? MUTED : (isNight ? [255, 255, 255] : sc.rgbText);
      doc.setFillColor(...pillColor);
      doc.setDrawColor(...pillBorder);
      doc.setLineWidth(0.22);
      doc.roundedRect(px, py, tw, th, 1.0, 1.0, 'FD');
      doc.setTextColor(...pillText);
      doc.text(timeStr, px + tw / 2, py + 2.8, { align: 'center' });

      // Optional Role badge just to the left of Time pill (skip generic "Tech")
      let roleRightEdge = px - 1.4;
      const cleanRole = cleanRoleLabel(row.role || '');
      if (cleanRole && cleanRole.toLowerCase() !== 'tech') {
        setPdfFont(doc, 'body', 'bold');
        doc.setFontSize(5.5);
        const rw = doc.getTextWidth(cleanRole) + 3.0;
        const rh = 3.6;
        const rxRole = roleRightEdge - rw;
        const ryRole = mainRowCenterY - rh / 2;
        const rc = getPdfRoleColors(cleanRole);
        doc.setFillColor(...rc.bg);
        doc.setDrawColor(...rc.border);
        doc.setLineWidth(0.18);
        doc.roundedRect(rxRole, ryRole, rw, rh, 0.9, 0.9, 'FD');
        doc.setTextColor(...rc.text);
        doc.text(cleanRole, rxRole + rw / 2, ryRole + 2.55, { align: 'center' });
        roleRightEdge = rxRole - 1.4;
      }

      // Technician Name (bold surname / regular slate first name — Proposition 3 hierarchy)
      const maxNameW = Math.max(18, roleRightEdge - nameX);
      const nameSize = 7.0;
      doc.setFontSize(nameSize);
      const { last: lastNm, first: firstNm } = splitPrettyName(row.name);
      if (lastNm && firstNm) {
        setPdfFont(doc, 'body', 'bold');
        const lastWithSpace = `${lastNm} `;
        const lastW = doc.getTextWidth(lastWithSpace);
        if (lastW >= maxNameW - 3) {
          let truncLast = lastNm;
          while (truncLast.length > 0 && doc.getTextWidth(truncLast + '…') > maxNameW) {
            truncLast = truncLast.slice(0, -1);
          }
          doc.setTextColor(...INK);
          doc.text(truncLast.trim() + '…', nameX, mainRowCenterY + 0.9);
        } else {
          doc.setTextColor(...INK);
          doc.text(lastNm, nameX, mainRowCenterY + 0.9);
          setPdfFont(doc, 'body', 'normal');
          doc.setTextColor(71, 85, 105);
          const availFirstW = maxNameW - lastW;
          let dispFirst = firstNm;
          if (doc.getTextWidth(dispFirst) > availFirstW) {
            while (dispFirst.length > 0 && doc.getTextWidth(dispFirst + '…') > availFirstW) {
              dispFirst = dispFirst.slice(0, -1);
            }
            dispFirst = dispFirst.trim() + '…';
          }
          doc.text(dispFirst, nameX + lastW, mainRowCenterY + 0.9);
        }
      } else {
        setPdfFont(doc, 'body', 'bold');
        doc.setTextColor(...INK);
        let dispName = row.name;
        if (doc.getTextWidth(dispName) > maxNameW) {
          while (dispName.length > 0 && doc.getTextWidth(dispName + '…') > maxNameW) {
            dispName = dispName.slice(0, -1);
          }
          dispName = dispName.trim() + '…';
        }
        doc.text(dispName, nameX, mainRowCenterY + 0.9);
      }

      // Subtext (e.g. Formation details or full shift amplitude)
      if (row.subtext) {
        setPdfFont(doc, 'body', 'normal');
        doc.setFontSize(5.4);
        doc.setTextColor(100, 116, 139);
        const maxSubW = cardW - (nameX - cardX) - padX;
        let subLine = row.subtext;
        if (doc.getTextWidth(subLine) > maxSubW) {
          subLine = doc.splitTextToSize(subLine, maxSubW)[0] as string;
        }
        doc.text(subLine, nameX, ry + rowH + 1.4);
      }

      ry += currentH;
    }
  }
  return cardH;
}

/* ─── Simulate layout to count pages (pure, no rendering) ─── */
function simulatePages(
  blocks: Array<{rows: Array<unknown>; themeColorName?: string}>,
  cols: number, rowH: number,
  pageW: number, pageH: number, headerH: number
): number {
  const bottom = pageH - 13;
  const gutter = C_GUTTER;
  const _colW = (pageW - C_MARGIN*2 - gutter*(cols-1)) / cols; // computed but not needed
  void _colW;
  const colYs = new Array(cols).fill(headerH);
  let pages = 1;
  for (const block of blocks) {
    const contentH = calcSceneCardContentH(
      block.rows as Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>,
      rowH,
      block.themeColorName
    );
    const cardH = C_HEADER + C_PAD_T + contentH + C_PAD_B;
    let bestCol = 0; let minY = colYs[0];
    for (let i=1; i<cols; i++) if (colYs[i] < minY) { minY=colYs[i]; bestCol=i; }
    if (minY + cardH > bottom) {
      pages++; colYs.fill(headerH); bestCol=0;
    }
    colYs[bestCol] += cardH + C_CARD_GAP;
  }
  return pages;
}

/* ─── Find optimal column count to minimize pages ─── */
function findBestCols(
  blocks: Array<{rows: Array<unknown>; themeColorName?: string}>,
  pageW: number, pageH: number, headerH: number,
  rowH: number, maxCols: number
): number {
  const possibleCols = [2,3,4,5,6].filter(c => c <= maxCols);
  for (const cols of possibleCols) {
    const pages = simulatePages(blocks, cols, rowH, pageW, pageH, headerH);
    if (pages <= 1) return cols;
  }
  return possibleCols[possibleCols.length - 1]; // fallback to max allowed
}

/* ─── Multi-column card layout engine ─── */
function layoutCards(doc: jsPDF, blocks: Array<{header:string;themeColorName:string;amplitude?:string;rows:Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>, dateStr?: string}>,
  startY: number, marginX: number, pageW: number, pageH: number, cols: number, rowH: number, _gap: number, logo: string|null,
  headerTitle: string, headerSub: string, statsBadge?: string): void {
  const bottom = pageH - 13;
  const gutter = C_GUTTER;
  const colW = (pageW - marginX*2 - gutter*(cols-1)) / cols;
  const colYs: number[] = new Array(cols).fill(startY);

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const contentH = calcSceneCardContentH(block.rows, rowH, block.themeColorName);
    const cardH = Math.max(block.dateStr ? 16 : 0, C_HEADER + C_PAD_T + contentH + C_PAD_B);
    
    // Find shortest column
    let bestCol = 0; let minY = colYs[0];
    for (let c=1; c<cols; c++) if (colYs[c] < minY) { minY=colYs[c]; bestCol=c; }

    // Page break
    if (minY + cardH > bottom) {
      drawPremiumFooter(doc, pageW, pageH, marginX);
      doc.addPage();
      const sy = drawPremiumHeader(doc, pageW, marginX, 10, headerTitle, headerSub + ' (suite)', logo, 'SFX PLANNER', statsBadge) + 2;
      colYs.fill(sy);
      bestCol = 0;
    }

    const x = marginX + bestCol * (colW + gutter);
    const h = drawSceneCard(doc, x, colYs[bestCol], colW, block.header, block.rows, rowH, block.themeColorName, block.dateStr, block.amplitude);
    colYs[bestCol] += h + C_CARD_GAP;
  }
}

/* ─── generateAndSave (day export) ─── */
export async function generateAndSave(opts: {
  title: string; subtitle: string; filename: string;
  itemCount: number; totalRows: number;
  maxCols?: number;
  statsBadge?: string;
  bw?: boolean;
  blocks: Array<{
    header: string;
    themeColorName: string;
    amplitude?: string;
    rows: Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>;
    dateStr?: string;
  }>;
}): Promise<void> {
  const logo = await getLogoDataUrl();
  // Always landscape — better for columns
  const doc = new jsPDF({orientation:'landscape', unit:'mm', format:'a4'});
  await registerPdfFonts(doc);
  if (opts.bw) applyEcoBwMode(doc);
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const APPROX_HEADER = 37; // header height + start margin
  const rowH = C_ROW_H;
  const cols = findBestCols(opts.blocks, pageW, pageH, APPROX_HEADER, rowH, opts.maxCols || 6);
  const startY = drawPremiumHeader(doc, pageW, C_MARGIN, 10, opts.title, opts.subtitle, logo, 'SFX PLANNER', opts.statsBadge);
  layoutCards(doc, opts.blocks, startY, C_MARGIN, pageW, pageH, cols, rowH, C_CARD_GAP, logo, opts.title, opts.subtitle, opts.statsBadge);
  drawPremiumFooter(doc, pageW, pageH, C_MARGIN);
  applyPageNumbers(doc, C_MARGIN);
  await downloadOrSharePdf(doc, opts.filename);
}

/* ═══════════════════════════════════════════════
   EXPORT QUOTIDIEN — Vue globale du jour
═══════════════════════════════════════════════ */
export async function exportDayPdf(date: string, records: PlanningRecord[], options?: PdfExportOptions): Promise<void> {
  const dayRecs = records.filter(r => r.date===date && r.time!=='OFF');
  const sceneMap = new Map<string, Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>>();

  for (const r of dayRecs) {
    let groupName = r.scene;
    const displayName = prettyName(r.employee);
    let roleLabel = r.role || '';
    let subtext: string | undefined;
    
    if (isTrainingScene(r.scene)) {
      groupName = 'Formations';
      if (r.scene.toLowerCase() !== 'formation' && r.scene.toLowerCase() !== 'fo') {
        const detail = r.scene.replace(/^(formation|fo)\s*(-\s*)?/i, '').trim();
        if (detail) roleLabel = detail;
      }
    }
    
    if (r.shiftTime && r.shiftTime !== r.time) {
      subtext = `Amplitude journée : ${r.shiftTime}`;
    }
    
    if (!sceneMap.has(groupName)) sceneMap.set(groupName, []);
    sceneMap.get(groupName)!.push({
      name: displayName,
      time: r.time,
      role: roleLabel,
      isFO: isTrainingScene(r.scene),
      subtext
    });
  }

  const uniqueTechCount = new Set(dayRecs.map(r => r.employee)).size;

  const blocks = Array.from(sceneMap.entries())
    .sort((a, b) => {
      const aFO = isTrainingScene(a[0]);
      const bFO = isTrainingScene(b[0]);
      if (aFO && !bFO) return 1;
      if (!aFO && bFO) return -1;
      const diff = b[1].length - a[1].length;
      if (diff !== 0) return diff;
      return a[0].localeCompare(b[0], 'fr');
    })
    .map(([scene, rows]) => {
      let minS = Infinity;
      let maxE = -Infinity;
      for (const r of rows) {
        const rng = parseRange(r.time);
        if (!rng) continue;
        const e = rng.end <= rng.start ? rng.end + 1440 : rng.end;
        if (rng.start < minS) minS = rng.start;
        if (e > maxE) maxE = e;
      }
      const fmtM = (m: number) => {
        const n = ((m % 1440) + 1440) % 1440;
        return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
      };
      const amplitude = minS < Infinity && maxE > -Infinity ? `${fmtM(minS)}–${fmtM(maxE)}` : undefined;
      return {
        header: cleanText(formatDisplaySceneName(scene)),
        themeColorName: scene,
        amplitude,
        rows: rows.sort((a, b) => {
          const tier = (t: string) => (isNightShift(t) ? 2 : (isCascadeMaintenanceShift(scene, t) ? 0 : 1));
          const tDiff = tier(a.time) - tier(b.time);
          if (tDiff !== 0) return tDiff;
          const timeDiff = compareShiftTimes(a.time, b.time);
          if (timeDiff !== 0) return timeDiff;
          return a.name.localeCompare(b.name, 'fr');
        })
      };
    });

  await generateAndSave({
    title: 'Vue globale du jour',
    subtitle: fmtDate(date),
    statsBadge: `${uniqueTechCount} PRÉSENTS · ${blocks.length} SCÈNES`,
    blocks,
    itemCount: blocks.length,
    totalRows: blocks.reduce((a,b)=>a+Math.max(1,b.rows.length),0),
    filename: `sfx-planning-${date}${options?.bw ? '-nb' : ''}.pdf`,
    maxCols: 3,
    bw: options?.bw,
  });
}

/* ═══════════════════════════════════════════════
   EXPORT INDIVIDUEL — Planning d'un technicien
═══════════════════════════════════════════════ */
export async function exportEmployeePdf(employee: string, records: PlanningRecord[], options?: PdfExportOptions): Promise<void> {
  const empRecs = records.filter(r => r.employee===employee);
  const dateMap = new Map<string, Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>>();

  for (const r of empRecs) {
    if (!dateMap.has(r.date)) dateMap.set(r.date, []);
    const clean = formatDisplaySceneName(r.scene) || '-';
    const role = (r.role && !isTrainingScene(r.scene)) ? cleanRoleLabel(r.role) : '';
    const name = clean;
    let isFO = false;
    let subtext: string | undefined;
    if (isTrainingScene(r.scene)) {
      isFO = true;
      const dayRecs = records.filter(dr => dr.date === r.date && dr.time !== 'OFF' && !isTrainingScene(dr.scene));
      const scenesOfDay = new Set<string>();
      for (const dr of dayRecs) {
        if (timesMatch(dr.time, r.time, 5)) {
          const cln = dr.scene.replace(/\bENT\b/gi, '').trim().replace(/^[-_]+|[-_]+$/g, '').trim();
          if (cln && cln.toLowerCase() !== 'fo' && cln.toLowerCase() !== 'formation') {
            scenesOfDay.add(cln);
          }
        }
      }
      scenesOfDay.add('Formation autre');
      if (scenesOfDay.size > 0) subtext = 'Possibilités : ' + Array.from(scenesOfDay).sort().join(', ');
    } else if (r.shiftTime && r.shiftTime !== r.time) {
      subtext = `Journée : ${r.shiftTime}`;
    }
    dateMap.get(r.date)!.push(
      r.time === 'OFF'
        ? { name: 'Repos / Congé', time: 'OFF' }
        : { name, time: r.time, role, isFO, subtext }
    );
  }

  const allDates = Array.from(dateMap.keys()).filter(Boolean).sort();
  const workedDays = Array.from(dateMap.entries()).filter(([, rows]) => rows.some(r => !/^off$/i.test(r.time))).length;
  const numWeeks = Math.ceil(allDates.length / 7);

  const weekNumberByDate = new Map<string, number>();
  for (const r of records) {
    if (r.date && r.weekLabel) {
      const m = r.weekLabel.match(/sem(?:aine|\.)?\s*(\d+)/i);
      if (m) weekNumberByDate.set(r.date, parseInt(m[1], 10));
    }
  }

  const pStart   = allDates[0] ? fmtDate(allDates[0]) : '';
  const pEnd     = allDates[allDates.length-1] ? fmtDate(allDates[allDates.length-1]) : '';
  const period   = pStart&&pEnd&&pStart!==pEnd ? `${pStart} - ${pEnd}` : pStart;

  await generateIndivPdf({
    title: prettyName(employee),
    subtitle: period ? `Planning individuel · ${period}` : 'Planning individuel',
    statsBadge: `${workedDays}/${allDates.length} JOURS TRAVAILLÉS · ${numWeeks} SEM.`,
    dateMap,
    allDates,
    filename: `sfx-planning-indiv-${slug(prettyName(employee))}${options?.bw ? '-nb' : ''}.pdf`,
    weekNumberByDate,
    bw: options?.bw,
  });
}

function getCalendarWeekNumber(weekDays: string[], weekNumberByDate?: Map<string, number>): number {
  if (weekNumberByDate) {
    for (const d of weekDays) {
      const known = weekNumberByDate.get(d);
      if (known !== undefined) return known;
    }
  }
  const refIso = weekDays[0];
  if (!refIso) return 1;
  const [y, m, d] = refIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  // In DLP's Sunday->Saturday planning week, Sunday belongs to the upcoming Mon-Sat ISO week
  if (dt.getUTCDay() === 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  return Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

async function generateIndivPdf(opts: {
  title: string;
  subtitle: string;
  statsBadge?: string;
  dateMap: Map<string, Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>>;
  allDates: string[];
  filename: string;
  themeColorName?: string;
  weekNumberByDate?: Map<string, number>;
  bw?: boolean;
}): Promise<void> {
  const logo = await getLogoDataUrl();
  const doc = new jsPDF({orientation:'landscape', unit:'mm', format:'a4'});
  await registerPdfFonts(doc);
  if (opts.bw) applyEcoBwMode(doc);
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 8;
  
  let startY = drawPremiumHeader(doc, pageW, marginX, 8, opts.title, opts.subtitle, logo, 'SFX PLANNER', opts.statsBadge);
  const bottomLimit = pageH - 13.5; // footer top
  const gutter = 3.2;

  // Build calendar weeks starting on Sunday (Dimanche -> Samedi, 7 days per column)
  const firstIso = opts.allDates[0];
  const lastIso = opts.allDates[opts.allDates.length - 1];

  const [y1, m1, d1] = firstIso.split('-').map(Number);
  const startDate = new Date(y1, m1 - 1, d1);
  const startDay = startDate.getDay(); // 0 is Sunday
  startDate.setDate(startDate.getDate() - startDay);

  const [y2, m2, d2] = lastIso.split('-').map(Number);
  const endDate = new Date(y2, m2 - 1, d2);
  const endDay = endDate.getDay(); // 6 is Saturday
  if (endDay !== 6) {
    endDate.setDate(endDate.getDate() + (6 - endDay));
  }

  const weeks: string[][] = [];
  const cur = new Date(startDate);
  let currentWeek: string[] = [];
  while (cur <= endDate) {
    const yStr = cur.getFullYear();
    const mStr = String(cur.getMonth() + 1).padStart(2, '0');
    const dStr = String(cur.getDate()).padStart(2, '0');
    currentWeek.push(`${yStr}-${mStr}-${dStr}`);
    if (currentWeek.length === 7) {
      weeks.push(currentWeek);
      currentWeek = [];
    }
    cur.setDate(cur.getDate() + 1);
  }
  if (currentWeek.length > 0) {
    while (currentWeek.length < 7) {
      cur.setDate(cur.getDate() + 1);
      const yStr = cur.getFullYear();
      const mStr = String(cur.getMonth() + 1).padStart(2, '0');
      const dStr = String(cur.getDate()).padStart(2, '0');
      currentWeek.push(`${yStr}-${mStr}-${dStr}`);
    }
    weeks.push(currentWeek);
  }

  const isSceneMode = Boolean(opts.themeColorName);
  const weekBannerH = 5.4;
  const weekBannerGap = 1.6;
  const availableH = bottomLimit - startY - weekBannerH - weekBannerGap;
  const gapBlock = 1.9;

  // Natural elastic height calculator for a day card
  const calcDayNaturalH = (rows: Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>): number => {
    const isOff = rows.length === 0 || rows.every(r => /^off$/i.test(r.time));
    if (isOff) return isSceneMode ? 12.8 : 20.7;
    const maintCount = (isSceneMode && opts.themeColorName)
      ? rows.filter(r => !isNightShift(r.time) && isCascadeMaintenanceShift(opts.themeColorName!, r.time)).length
      : 0;
    if (!isSceneMode && rows.length === 1) return 20.7;
    if (rows.length === 1) {
      const hasNight = isNightShift(rows[0].time);
      return (hasNight || maintCount > 0) ? 20.5 : 18.6;
    }
    const nightCount = rows.filter(r => isNightShift(r.time)).length;
    const hasNightHdr = nightCount > 0;
    const hasMaintHdr = maintCount > 0;
    const hasShowRows = rows.length > maintCount + nightCount;
    const rowH = 4.4;
    const nightHdrH = hasNightHdr ? 4.3 : 0;
    const maintHdrH = hasMaintHdr ? (4.3 + (hasShowRows ? 1.0 : 0)) : 0;
    return Math.max(18.6, 2.6 + rows.length * rowH + nightHdrH + maintHdrH);
  };

  interface ColumnSegment {
    weekIndex: number;
    partIndex: number;
    totalParts: number;
    days: string[];
    heights: number[];
  }

  const fitSegmentHeights = (natHeights: number[]): number[] => {
    const n = natHeights.length;
    if (n === 0) return [];
    const totalGaps = (n - 1) * gapBlock;
    const maxCardsH = availableH - totalGaps;
    const sumNat = natHeights.reduce((a, b) => a + b, 0);

    if (sumNat > maxCardsH) {
      const scale = maxCardsH / sumNat;
      return natHeights.map(h => h * scale);
    }
    // Proportional expansion so 3-day and 4-day columns of the same week align cleanly at the bottom
    // and dense cards (7-9 technicians) receive proportionally more breathing room.
    const maxScale = isSceneMode ? 1.32 : 1.18;
    const targetScale = Math.min(maxScale, maxCardsH / sumNat);
    return natHeights.map(h => h * targetScale);
  };

  const segments: ColumnSegment[] = [];

  for (let wIdx = 0; wIdx < weeks.length; wIdx++) {
    const weekDays = weeks[wIdx];
    const fallbackRows = isSceneMode ? [] : [{ name: 'Repos / Congé', time: 'OFF' }];

    if (!isSceneMode) {
      const fixedH = Math.min(22.5, (availableH - 6 * gapBlock) / 7);
      segments.push({
        weekIndex: wIdx,
        partIndex: 1,
        totalParts: 1,
        days: weekDays,
        heights: new Array(7).fill(fixedH),
      });
      continue;
    }

    const natH = weekDays.map(d => calcDayNaturalH(opts.dateMap.get(d) || fallbackRows));
    const weekTotal = natH.reduce((a, b) => a + b, 0) + 6 * gapBlock;

    if (weekTotal <= availableH * 1.04) {
      // All 7 days of the week fit comfortably in 1 column
      segments.push({
        weekIndex: wIdx,
        partIndex: 1,
        totalParts: 1,
        days: weekDays,
        heights: fitSegmentHeights(natH),
      });
    } else {
      // Check if splitting the week into 2 balanced columns works without heavy compression (scale >= 0.86)
      let bestSplit = 4;
      let bestMaxHalf = Infinity;
      for (const s of [3, 4]) {
        const h1 = natH.slice(0, s).reduce((a, b) => a + b, 0) + (s - 1) * gapBlock;
        const h2 = natH.slice(s).reduce((a, b) => a + b, 0) + (7 - s - 1) * gapBlock;
        const m = Math.max(h1, h2);
        if (m < bestMaxHalf) {
          bestMaxHalf = m;
          bestSplit = s;
        }
      }

      if (bestMaxHalf <= availableH / 0.86) {
        const d1 = weekDays.slice(0, bestSplit);
        const h1 = fitSegmentHeights(natH.slice(0, bestSplit));
        const d2 = weekDays.slice(bestSplit);
        const h2 = fitSegmentHeights(natH.slice(bestSplit));
        segments.push({ weekIndex: wIdx, partIndex: 1, totalParts: 2, days: d1, heights: h1 });
        segments.push({ weekIndex: wIdx, partIndex: 2, totalParts: 2, days: d2, heights: h2 });
      } else {
        // Greedy multi-column packing for very dense weeks so rows are never crushed
        const weekParts: Array<{ days: string[]; nat: number[] }> = [];
        let curDays: string[] = [];
        let curNat: number[] = [];
        let curSum = 0;

        for (let i = 0; i < 7; i++) {
          const hNeeded = natH[i] + (curDays.length > 0 ? gapBlock : 0);
          if (curDays.length > 0 && curSum + hNeeded > availableH / 0.90) {
            weekParts.push({ days: curDays, nat: curNat });
            curDays = [weekDays[i]];
            curNat = [natH[i]];
            curSum = natH[i];
          } else {
            curDays.push(weekDays[i]);
            curNat.push(natH[i]);
            curSum += hNeeded;
          }
        }
        if (curDays.length > 0) {
          weekParts.push({ days: curDays, nat: curNat });
        }
        weekParts.forEach((p, idx) => {
          segments.push({
            weekIndex: wIdx,
            partIndex: idx + 1,
            totalParts: weekParts.length,
            days: p.days,
            heights: fitSegmentHeights(p.nat),
          });
        });
      }
    }
  }

  // Group segments into pages (max 4 columns per page, keeping columns of the same week together whenever possible)
  const maxColsPerPage = 4;
  const pages: ColumnSegment[][] = [];
  let curPage: ColumnSegment[] = [];

  let iSeg = 0;
  while (iSeg < segments.length) {
    const wIdx = segments[iSeg].weekIndex;
    const weekSegs: ColumnSegment[] = [];
    while (iSeg < segments.length && segments[iSeg].weekIndex === wIdx) {
      weekSegs.push(segments[iSeg]);
      iSeg++;
    }

    if (weekSegs.length <= maxColsPerPage) {
      if (curPage.length + weekSegs.length > maxColsPerPage && curPage.length > 0) {
        pages.push(curPage);
        curPage = [];
      }
      curPage.push(...weekSegs);
    } else {
      for (const ws of weekSegs) {
        if (curPage.length >= maxColsPerPage) {
          pages.push(curPage);
          curPage = [];
        }
        curPage.push(ws);
      }
    }
  }
  if (curPage.length > 0) pages.push(curPage);

  const bannerSc = opts.themeColorName ? getSceneColor(opts.themeColorName) : null;

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    if (pIdx > 0) {
      drawPremiumFooter(doc, pageW, pageH, marginX);
      doc.addPage();
      startY = drawPremiumHeader(doc, pageW, pageH ? marginX : marginX, 8, opts.title, opts.subtitle + ' (suite)', logo, 'SFX PLANNER', opts.statsBadge);
    }

    const pageSegs = pages[pIdx];
    const cols = pageSegs.length;

    // Identify week groups on this page so we can put a tighter gap inside a week and a wider visual separation between weeks
    interface WeekGroupOnPage {
      weekIndex: number;
      segs: ColumnSegment[];
    }
    const weekGroups: WeekGroupOnPage[] = [];
    for (const seg of pageSegs) {
      const last = weekGroups[weekGroups.length - 1];
      if (last && last.weekIndex === seg.weekIndex) {
        last.segs.push(seg);
      } else {
        weekGroups.push({ weekIndex: seg.weekIndex, segs: [seg] });
      }
    }

    const hasMultiColWeek = weekGroups.some(wg => wg.segs.length > 1);
    const intraGutter = 2.4; // tighter gap between columns of the SAME week
    const interGutter = (weekGroups.length > 1 && hasMultiColWeek) ? 6.0 : gutter; // wider gap between DIFFERENT weeks when multi-column
    const numInterGaps = Math.max(0, weekGroups.length - 1);
    const numIntraGaps = Math.max(0, cols - 1 - numInterGaps);
    const totalGapsW = numInterGaps * interGutter + numIntraGaps * intraGutter;

    let colW: number;
    if (cols === 1) {
      colW = 160;
    } else if (cols === 2) {
      colW = 132;
    } else {
      colW = (pageW - marginX * 2 - totalGapsW) / cols;
    }

    const totalUsedWidth = cols * colW + totalGapsW;
    let groupStartX = (pageW - totalUsedWidth) / 2;

    for (let gIdx = 0; gIdx < weekGroups.length; gIdx++) {
      const wg = weekGroups[gIdx];
      const groupCols = wg.segs.length;
      const groupW = groupCols * colW + (groupCols - 1) * intraGutter;

      // Draw a subtle vertical separator line between distinct weeks when weeks span multiple columns
      if (gIdx > 0 && hasMultiColWeek) {
        const sepX = groupStartX - interGutter / 2;
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.25);
        doc.line(sepX, startY + 0.5, sepX, bottomLimit - 1.5);
      }

      // Draw Unified Spanning Week Banner across all columns of this week on the page
      const firstD = wg.segs[0].days[0];
      const lastSeg = wg.segs[wg.segs.length - 1];
      const lastD = lastSeg.days[lastSeg.days.length - 1];
      const wStartShort = firstD.slice(8, 10) + '/' + firstD.slice(5, 7);
      const wEndShort = lastD.slice(8, 10) + '/' + lastD.slice(5, 7);

      const allWeekDaysOnPage = wg.segs.flatMap(s => s.days);
      const calWeekNum = getCalendarWeekNumber(allWeekDaysOnPage, opts.weekNumberByDate);

      // Check if this week is complete on this page or split across pages
      const isPartialOnPage = wg.segs.length < wg.segs[0].totalParts;
      const partSuffix = isPartialOnPage
        ? ` (${wg.segs[0].partIndex}/${wg.segs[0].totalParts})`
        : '';
      const weekLabel = groupCols >= 2
        ? `SEMAINE ${calWeekNum}${partSuffix}   ·   DIM. ${wStartShort} AU SAM. ${wEndShort}`
        : `SEMAINE ${calWeekNum}${partSuffix}  ·  ${wStartShort} AU ${wEndShort}`;

      // Count services in this week group for a quick summary badge on wide 2-column week headers
      let weekServices = 0;
      let weekActiveDays = 0;
      for (const d of allWeekDaysOnPage) {
        const rList = (opts.dateMap.get(d) || []).filter(r => !/^off$/i.test(r.time));
        if (rList.length > 0) {
          weekActiveDays++;
          weekServices += rList.length;
        }
      }

      doc.setFillColor(...(bannerSc ? bannerSc.rgbBg : [241, 245, 249] as [number, number, number]));
      doc.setDrawColor(...(bannerSc ? bannerSc.rgbAccent : [203, 213, 225] as [number, number, number]));
      doc.setLineWidth(0.28);
      doc.roundedRect(groupStartX, startY, groupW, weekBannerH, 1.5, 1.5, 'FD');

      setPdfFont(doc, 'display', 'bold');
      doc.setFontSize(groupCols >= 2 ? 6.8 : 6.3);
      doc.setTextColor(...(bannerSc ? bannerSc.rgbText : [30, 41, 59] as [number, number, number]));

      if (groupCols >= 2 && isSceneMode) {
        doc.text(weekLabel, groupStartX + 3.2, startY + 3.75);
        const summaryRight = `${weekServices} SERV. · ${weekActiveDays}/${allWeekDaysOnPage.length} J.`;
        doc.setFontSize(5.8);
        doc.text(summaryRight, groupStartX + groupW - 3.2, startY + 3.75, { align: 'right' });
      } else {
        doc.text(weekLabel, groupStartX + groupW / 2, startY + 3.75, { align: 'center' });
      }

      // Draw each column inside this Week Group
      let colX = groupStartX;
      for (let cIdx = 0; cIdx < wg.segs.length; cIdx++) {
        const seg = wg.segs[cIdx];
        let currentY = startY + weekBannerH + weekBannerGap;

        for (let dayIdx = 0; dayIdx < seg.days.length; dayIdx++) {
          const d = seg.days[dayIdx];
          const cardH = seg.heights[dayIdx];
          const fallbackRows = isSceneMode ? [] : [{ name: 'Repos / Congé', time: 'OFF' }];
          const rows = opts.dateMap.get(d) || fallbackRows;
          drawIndivDayBlock(doc, colX, currentY, colW, cardH, d, rows, opts.themeColorName);
          currentY += cardH + gapBlock;
        }
        colX += colW + intraGutter;
      }

      groupStartX += groupW + interGutter;
    }
  }

  drawPremiumFooter(doc, pageW, pageH, marginX);
  applyPageNumbers(doc, marginX);
  await downloadOrSharePdf(doc, opts.filename);
}

function drawIndivDayBlock(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  dateStr: string,
  rawRows: Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>,
  themeColorName?: string
) {
  let dayName = 'LUN.';
  let dayNum = '01';
  let monthName = 'SEPT.';

  if (dateStr) {
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const yr = parseInt(parts[0], 10);
      const mo = parseInt(parts[1], 10) - 1;
      const da = parseInt(parts[2], 10);
      const dateObj = new Date(yr, mo, da);
      const days = ['DIM.', 'LUN.', 'MAR.', 'MER.', 'JEU.', 'VEN.', 'SAM.'];
      const months = ['JANV.', 'FÉVR.', 'MARS', 'AVR.', 'MAI', 'JUIN', 'JUIL.', 'AOÛT', 'SEPT.', 'OCT.', 'NOV.', 'DÉC.'];
      dayName = days[dateObj.getDay()] || 'LUN.';
      dayNum = da.toString().padStart(2, '0');
      monthName = months[mo] || 'SEPT.';
    }
  }

  // Sort rows: Maintenance (0) -> Day/Show (1) -> Night (2)
  const getTier = (t: string) => {
    if (isNightShift(t)) return 2;
    if (themeColorName && isCascadeMaintenanceShift(themeColorName, t)) return 0;
    return 1;
  };
  const rows = [...rawRows].sort((a, b) => getTier(a.time) - getTier(b.time));

  const isOff = rows.length === 0 || rows.every(r => /^off$/i.test(r.time));
  const firstActiveRow = !isOff ? rows[0] : null;
  const isFOFirst = firstActiveRow ? (firstActiveRow.isFO || isTrainingScene(firstActiveRow.name)) : false;
  const primarySc = !isOff && firstActiveRow ? getSceneColor(themeColorName || firstActiveRow.name) : null;
  const primaryAccent: [number, number, number] = isFOFirst
    ? VIOLET
    : (primarySc ? primarySc.rgbAccent : [203, 213, 225]);
  const primaryBg: [number, number, number] = isFOFirst
    ? [245, 243, 255]
    : (primarySc ? primarySc.rgbBg : [248, 250, 252]);

  // Base card: in Scene Mode, use a crisp white card background with subtle tinted border so technician names & zebra rows pop;
  // in Employee Mode, keep the gentle scene tint per day.
  const isSceneCard = Boolean(themeColorName);
  if (isOff) {
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
  } else if (isSceneCard) {
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(
      Math.round(primaryAccent[0] * 0.40 + 203 * 0.60),
      Math.round(primaryAccent[1] * 0.40 + 213 * 0.60),
      Math.round(primaryAccent[2] * 0.40 + 225 * 0.60)
    );
    doc.setLineWidth(0.28);
  } else {
    const cardTint: [number, number, number] = [
      Math.round(primaryBg[0] * 0.35 + 255 * 0.65),
      Math.round(primaryBg[1] * 0.35 + 255 * 0.65),
      Math.round(primaryBg[2] * 0.35 + 255 * 0.65),
    ];
    doc.setFillColor(...cardTint);
    doc.setDrawColor(
      Math.round(primaryAccent[0] * 0.35 + 203 * 0.65),
      Math.round(primaryAccent[1] * 0.35 + 213 * 0.65),
      Math.round(primaryAccent[2] * 0.35 + 225 * 0.65)
    );
    doc.setLineWidth(0.25);
  }
  doc.roundedRect(x, y, w, h, 1.8, 1.8, 'FD');

  // Date Calendar Leaf Picto on left (scales gracefully for compact Relâche cards or tall multi-tech cards)
  const pictoW = 12.2;
  const isCompactCard = h < 16.5;
  const pictoH = isCompactCard ? Math.max(10.2, h - 2.0) : Math.min(17.6, h - 2.4);
  const px = x + 1.8;
  const py = h > 26 ? y + 2.2 : y + (h - pictoH) / 2;

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(isOff ? 226 : primaryAccent[0], isOff ? 232 : primaryAccent[1], isOff ? 240 : primaryAccent[2]);
  doc.setLineWidth(isOff ? 0.2 : 0.22);
  doc.roundedRect(px, py, pictoW, pictoH, 1.4, 1.4, 'FD');

  // Top header cap on calendar picto
  const capH = isCompactCard ? 3.3 : 4.3;
  if (isOff) {
    doc.setFillColor(241, 245, 249);
  } else {
    doc.setFillColor(...primaryAccent);
  }
  doc.roundedRect(px, py, pictoW, capH, 1.4, 1.4, 'F');
  doc.rect(px, py + capH - 1.4, pictoW, 1.4, 'F');

  const cx = px + pictoW / 2;
  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(isCompactCard ? 4.1 : 4.6);
  if (isOff) {
    doc.setTextColor(100, 116, 139);
  } else {
    doc.setTextColor(255, 255, 255);
  }
  doc.text(dayName, cx, py + (isCompactCard ? 2.4 : 3.1), { align: 'center' });

  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(isCompactCard ? 8.2 : 10.2);
  doc.setTextColor(isOff ? 148 : 15, isOff ? 163 : 23, isOff ? 184 : 42);
  doc.text(dayNum, cx, py + (isCompactCard ? 7.6 : 10.6), { align: 'center' });

  setPdfFont(doc, 'display', 'bold');
  doc.setFontSize(isCompactCard ? 3.4 : 3.9);
  doc.setTextColor(100, 116, 139);
  doc.text(monthName, cx, py + (isCompactCard ? 10.2 : 14.5), { align: 'center' });

  // Content area on right
  const rx = px + pictoW + 2.4;

  if (isOff) {
    const isScene = Boolean(themeColorName);
    setPdfFont(doc, 'body', 'italic');
    doc.setFontSize(isCompactCard ? 6.6 : 7.2);
    doc.setTextColor(148, 163, 184);
    doc.text(isScene ? 'Relâche / Aucun service' : 'Repos / Congé', rx, y + h / 2 + 1.0);

    const pillW = 11.5;
    const pillH = isCompactCard ? 4.2 : 4.8;
    const pillX = x + w - pillW - 2.2;
    const pillY = y + (h - pillH) / 2;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.roundedRect(pillX, pillY, pillW, pillH, 1.0, 1.0, 'FD');
    setPdfFont(doc, 'body', 'bold');
    doc.setFontSize(5.8);
    doc.setTextColor(148, 163, 184);
    doc.text(isScene ? '—' : 'OFF', pillX + pillW / 2, pillY + pillH * 0.70, { align: 'center' });
    return;
  }

  // Working day
  const rowCount = rows.length;

  if (rowCount === 1) {
    const row = rows[0];
    const isFO = row.isFO || isTrainingScene(row.name);
    const isNight = isNightShift(row.time);
    const isMaint = !isNight && Boolean(themeColorName && isCascadeMaintenanceShift(themeColorName, row.time));
    const sc = getSceneColor(themeColorName || row.name);
    const scBg: [number, number, number] = isFO ? [245, 243, 255] : (isNight ? NIGHT_PILL_BG : (isSceneCard ? [241, 245, 249] : sc.rgbBg));
    const scAccent: [number, number, number] = isFO ? VIOLET : (isNight ? NIGHT_PILL_BORDER : (isSceneCard ? [148, 163, 184] : sc.rgbAccent));
    const scText: [number, number, number] = isFO ? [76, 29, 149] : (isNight ? [255, 255, 255] : (isSceneCard ? [15, 23, 42] : sc.rgbText));
    const cleanTime = (row.time || '').replace(/\s*-\s*/, ' - ');

    const rawNm = cleanText(themeColorName ? cleanSceneName(row.name) : formatDisplaySceneName(row.name));
    let mainName = rawNm;
    let roleStr = row.role || '';
    const matchRole = rawNm.match(/^(.*?)\s*\((.*?)\)$/);
    if (matchRole) {
      mainName = matchRole[1].trim();
      if (!roleStr) roleStr = cleanRoleLabel(matchRole[2].trim());
    }
    const subStr = row.subtext || '';

    // Time pill top right (or vertically centered if single line)
    setPdfFont(doc, 'body', 'bold');
    doc.setFontSize(6.6);
    const tw = doc.getTextWidth(cleanTime);
    const pillW = tw + 4.0;
    const pillH = 5.0;
    const pillX = x + w - pillW - 2.0;
    const hasSecondLine = Boolean(roleStr || subStr || isNight || isMaint);
    const pillY = hasSecondLine ? y + 3.0 : y + (h - pillH) / 2;

    doc.setFillColor(...scBg);
    doc.setDrawColor(...scAccent);
    doc.setLineWidth(0.25);
    doc.roundedRect(pillX, pillY, pillW, pillH, 1.1, 1.1, 'FD');
    doc.setTextColor(...scText);
    doc.text(cleanTime, pillX + pillW / 2, pillY + 3.55, { align: 'center' });

    // Main title (Scene name in Employee PDF, or Technician name in Scene PDF)
    const maxSceneW = pillX - rx - 1.5;
    let fontSize = 8.2;
    setPdfFont(doc, 'display', 'bold');
    doc.setFontSize(fontSize);
    doc.setTextColor(15, 23, 42);

    while (fontSize > 6.4 && doc.getTextWidth(mainName) > maxSceneW) {
      fontSize -= 0.3;
      doc.setFontSize(fontSize);
    }
    let dispScene = mainName;
    if (doc.getTextWidth(dispScene) > maxSceneW) {
      while (dispScene.length > 0 && doc.getTextWidth(dispScene + '…') > maxSceneW) {
        dispScene = dispScene.slice(0, -1);
      }
      dispScene = dispScene.trim() + '…';
    }
    doc.text(dispScene, rx, hasSecondLine ? y + 6.8 : y + h / 2 + 1.5);

    // Second line: Night badge + Role badge + optional subtext
    if (hasSecondLine) {
      let curSubX = rx;
      const subY = y + 12.6;
      if (isMaint) {
        const mLabel = 'MAINTENANCE';
        setPdfFont(doc, 'display', 'bold');
        doc.setFontSize(5.0);
        const mw = doc.getTextWidth(mLabel) + 3.4;
        const mh = 3.7;
        doc.setFillColor(...MAINT_PILL_BG);
        doc.setDrawColor(...MAINT_PILL_BORDER);
        doc.setLineWidth(0.18);
        doc.roundedRect(curSubX, subY - 2.7, mw, mh, 0.8, 0.8, 'FD');
        doc.setTextColor(255, 255, 255);
        doc.text(mLabel, curSubX + mw / 2, subY - 0.1, { align: 'center' });
        curSubX += mw + 1.4;
      }
      if (isNight) {
        const nLabel = 'NUIT';
        setPdfFont(doc, 'display', 'bold');
        doc.setFontSize(5.0);
        const nw = doc.getTextWidth(nLabel) + 5.6;
        const nh = 3.7;
        doc.setFillColor(...NIGHT_PILL_BG);
        doc.setDrawColor(...NIGHT_PILL_BORDER);
        doc.setLineWidth(0.18);
        doc.roundedRect(curSubX, subY - 2.7, nw, nh, 0.8, 0.8, 'FD');
        drawMoonIcon(doc, curSubX + 1.9, subY - 2.7 + nh / 2, 0.85, NIGHT_PILL_BG);
        doc.setTextColor(255, 255, 255);
        doc.text(nLabel, curSubX + 3.5, subY - 0.1);
        curSubX += nw + 1.4;
      }
      if (roleStr && cleanRoleLabel(roleStr).toLowerCase() !== 'tech') {
        const cleanR = cleanRoleLabel(roleStr);
        setPdfFont(doc, 'body', 'bold');
        doc.setFontSize(5.4);
        const rw = doc.getTextWidth(cleanR) + 3.0;
        const rh = 3.7;
        const rc = getPdfRoleColors(cleanR);
        doc.setFillColor(...rc.bg);
        doc.setDrawColor(...rc.border);
        doc.setLineWidth(0.18);
        doc.roundedRect(curSubX, subY - 2.7, rw, rh, 0.8, 0.8, 'FD');
        doc.setTextColor(...rc.text);
        doc.text(cleanR, curSubX + rw / 2, subY - 0.1, { align: 'center' });
        curSubX += rw + 1.6;
      }
      if (subStr) {
        setPdfFont(doc, 'body', 'normal');
        doc.setFontSize(5.4);
        doc.setTextColor(100, 116, 139);
        const availSubW = (x + w - 2.0) - curSubX;
        let dispSub = subStr;
        if (doc.getTextWidth(dispSub) > availSubW) {
          while (dispSub.length > 0 && doc.getTextWidth(dispSub + '…') > availSubW) {
            dispSub = dispSub.slice(0, -1);
          }
          dispSub = dispSub.trim() + '…';
        }
        doc.text(dispSub, curSubX, subY);
      }
    }
  } else {
    // 2 or more rows inside the day card (with automatic MAINTENANCE & ÉQUIPE DE NUIT visual separation)
    const maintCount = themeColorName ? rows.filter(r => !isNightShift(r.time) && isCascadeMaintenanceShift(themeColorName, r.time)).length : 0;
    const nightCount = rows.filter(r => isNightShift(r.time)).length;
    const hasMaintHdr = maintCount > 0;
    const hasShowRows = rowCount > maintCount + nightCount;
    const hasNightHdr = nightCount > 0;
    const padY = 1.1;
    const innerH = h - padY * 2;
    const maintHdrUnits = hasMaintHdr ? (0.95 + (hasShowRows ? 0.22 : 0)) : 0;
    const nightHdrUnits = hasNightHdr ? 0.95 : 0;
    const unitH = innerH / (rowCount + nightHdrUnits + maintHdrUnits);
    const rH = unitH;
    const maintHdrH = hasMaintHdr ? unitH * 0.95 : 0;
    const maintGapH = (hasMaintHdr && hasShowRows) ? unitH * 0.22 : 0;
    const nightHdrH = hasNightHdr ? unitH * 0.95 : 0;

    let curRowY = y + padY;
    let maintSectionDrawn = false;
    let nightSectionDrawn = false;

    for (let idx = 0; idx < rowCount; idx++) {
      const row = rows[idx];
      const isNight = isNightShift(row.time);
      const isMaint = !isNight && Boolean(themeColorName && isCascadeMaintenanceShift(themeColorName, row.time));
      const prevIsMaint = idx > 0 && !isNightShift(rows[idx - 1].time) && Boolean(themeColorName && isCascadeMaintenanceShift(themeColorName, rows[idx - 1].time));
      const isFO = row.isFO || isTrainingScene(row.name);
      const sc = getSceneColor(themeColorName || row.name);

      if (isMaint && !maintSectionDrawn) {
        maintSectionDrawn = true;
        const maintBoxY = curRowY;
        const maintBoxH = maintHdrH + maintCount * rH + 0.2;
        const maintBoxX = rx - 1.2;
        const maintBoxW = (x + w - 1.0) - maintBoxX;

        doc.setFillColor(...MAINT_BG);
        doc.setDrawColor(...MAINT_BORDER);
        doc.setLineWidth(0.2);
        doc.roundedRect(maintBoxX, maintBoxY, maintBoxW, maintBoxH, 1.2, 1.2, 'FD');

        drawMaintenanceSectionHeader(doc, rx - 0.2, curRowY + 0.2, (x + w - 2.0) - (rx - 0.2), maintCount, true);
        curRowY += maintHdrH;
      } else if (!isMaint && prevIsMaint && !isNight) {
        curRowY += maintGapH;
      }

      // Draw Night Section background container + header right before the first Night row
      if (isNight && !nightSectionDrawn) {
        nightSectionDrawn = true;
        const nightBoxY = curRowY;
        const nightBoxH = (y + h - padY) - nightBoxY + 0.3;
        const nightBoxX = rx - 1.2;
        const nightBoxW = (x + w - 1.0) - nightBoxX;

        doc.setFillColor(...NIGHT_BG);
        doc.setDrawColor(...NIGHT_BORDER);
        doc.setLineWidth(0.2);
        doc.roundedRect(nightBoxX, nightBoxY, nightBoxW, nightBoxH, 1.2, 1.2, 'FD');

        drawNightSectionHeader(doc, rx - 0.2, curRowY + 0.2, (x + w - 2.0) - (rx - 0.2), nightCount, true);
        curRowY += nightHdrH;
      }

      const rowY = curRowY;
      const rowMidY = rowY + rH / 2;
      const cleanTime = (row.time || '').replace(/\s*-\s*/, ' - ');

      // Subtle alternating zebra background on daytime rows in Scene Mode so the eye tracks horizontally with zero effort
      if (isSceneCard && !isNight && idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(rx - 0.8, rowY + 0.15, (x + w - 1.2) - (rx - 0.8), rH - 0.3, 0.6, 0.6, 'F');
      }

      // In Scene Mode, use high-contrast Slate time pills for daytime shifts to avoid a monochrome wall of scene color
      const scBg: [number, number, number] = isFO
        ? [245, 243, 255]
        : isNight
          ? NIGHT_PILL_BG
          : isSceneCard
            ? [241, 245, 249]
            : sc.rgbBg;
      const scAccent: [number, number, number] = isFO
        ? VIOLET
        : isNight
          ? NIGHT_PILL_BORDER
          : isSceneCard
            ? [148, 163, 184]
            : sc.rgbAccent;
      const scText: [number, number, number] = isFO
        ? [76, 29, 149]
        : isNight
          ? [255, 255, 255]
          : isSceneCard
            ? [15, 23, 42]
            : sc.rgbText;

      // Time pill
      const timeFont = rH >= 4.2 ? 5.6 : 5.1;
      setPdfFont(doc, 'body', 'bold');
      doc.setFontSize(timeFont);
      const tw = doc.getTextWidth(cleanTime);
      const pillW = tw + (rH >= 4.2 ? 3.2 : 2.6);
      const pillH = Math.min(3.8, Math.max(3.1, rH - 0.7));
      const pillX = x + w - pillW - 1.8;
      const pillY = rowMidY - pillH / 2;

      doc.setFillColor(...scBg);
      doc.setDrawColor(...scAccent);
      doc.setLineWidth(0.2);
      doc.roundedRect(pillX, pillY, pillW, pillH, 0.8, 0.8, 'FD');
      doc.setTextColor(...scText);
      doc.text(cleanTime, pillX + pillW / 2, pillY + pillH * 0.71, { align: 'center' });

      // Role pill next to time pill
      let rightEdge = pillX - 1.1;
      const rawNm = cleanText(themeColorName ? cleanSceneName(row.name) : formatDisplaySceneName(row.name));
      let mainName = rawNm.replace(/\s*\([^)]*\).*$/, '').replace(/\s*\[[^\]]*\].*$/, '').trim();
      let roleStr = row.role || '';
      const matchRole = rawNm.match(/\((.*?)\)/);
      if (matchRole && !roleStr) roleStr = matchRole[1];

      if (roleStr && rH >= 3.4 && cleanRoleLabel(roleStr).toLowerCase() !== 'tech') {
        const cleanR = cleanRoleLabel(roleStr);
        setPdfFont(doc, 'body', 'bold');
        doc.setFontSize(rH >= 4.2 ? 4.7 : 4.3);
        const rw = doc.getTextWidth(cleanR) + 2.2;
        const rh = Math.min(3.3, Math.max(2.7, rH - 0.9));
        const rxRole = rightEdge - rw;
        if (rxRole - rx > 19) {
          const rc = getPdfRoleColors(cleanR);
          doc.setFillColor(...rc.bg);
          doc.setDrawColor(...rc.border);
          doc.setLineWidth(0.15);
          doc.roundedRect(rxRole, rowMidY - rh / 2, rw, rh, 0.7, 0.7, 'FD');
          doc.setTextColor(...rc.text);
          doc.text(cleanR, rxRole + rw / 2, rowMidY + rh * 0.25, { align: 'center' });
          rightEdge = rxRole - 1.0;
        }
      }

      const maxSceneW = rightEdge - rx;
      let fontSize = rH >= 4.2 ? 6.5 : 5.8;
      setPdfFont(doc, 'body', 'bold');
      doc.setFontSize(fontSize);
      doc.setTextColor(15, 23, 42);

      while (fontSize > 4.6 && doc.getTextWidth(mainName) > maxSceneW) {
        fontSize -= 0.25;
        doc.setFontSize(fontSize);
      }
      let dispScene = mainName;
      if (doc.getTextWidth(dispScene) > maxSceneW) {
        while (dispScene.length > 0 && doc.getTextWidth(dispScene + '…') > maxSceneW) {
          dispScene = dispScene.slice(0, -1);
        }
        dispScene = dispScene.trim() + '…';
      }
      doc.text(dispScene, rx, rowMidY + 0.95);

      const nextIsNightStart = idx + 1 < rowCount && !isNight && isNightShift(rows[idx + 1].time);
      const nextLeavesMaint = idx + 1 < rowCount && isMaint && !isCascadeMaintenanceShift(themeColorName || '', rows[idx + 1].time);
      if (idx < rowCount - 1 && !nextIsNightStart && !nextLeavesMaint) {
        doc.setDrawColor(isNight ? 209 : 226, isNight ? 218 : 232, isNight ? 245 : 240);
        doc.setLineWidth(0.15);
        doc.line(rx, rowY + rH, x + w - 2, rowY + rH);
      }

      curRowY += rH;
    }
  }
}


/* ═══════════════════════════════════════════════
   EXPORT PAR SCÈNE — Planning d'une scène
═══════════════════════════════════════════════ */
export async function exportScenePdf(scene: string, records: PlanningRecord[], options?: PdfExportOptions): Promise<void> {
  const isFOExport = scene === 'Formations';
  const sceneRecs = records.filter(r => {
    if (r.time === 'OFF') return false;
    if (isFOExport) return isTrainingScene(r.scene);
    return r.scene === scene;
  });

  const dateToScenes = new Map<string, Array<{time: string, clean: string}>>();
  for (const r of records) {
    if (r.time !== 'OFF' && !isTrainingScene(r.scene)) {
      let clean = r.scene.replace(/\bENT\b/gi, '').trim();
      clean = clean.replace(/^[-_]+|[-_]+$/g, '').trim();
      if (clean && clean.toLowerCase() !== 'fo' && clean.toLowerCase() !== 'formation') {
        if (!dateToScenes.has(r.date)) dateToScenes.set(r.date, []);
        dateToScenes.get(r.date)!.push({time: r.time, clean});
      }
    }
  }

  const dateMap = new Map<string, Array<{name:string;time:string;role?:string;isFO?:boolean;subtext?:string}>>();
  for (const r of sceneRecs) {
    if (!dateMap.has(r.date)) dateMap.set(r.date, []);
    const displayName = prettyName(r.employee);
    let roleLabel = r.role ? cleanRoleLabel(r.role) : '';
    let subtext = '';
    
    if (isFOExport) {
      if (r.scene.toLowerCase() !== 'formation' && r.scene.toLowerCase() !== 'fo') {
        const detail = r.scene.replace(/^(formation|fo)\s*(-\s*)?/i, '').trim();
        if (detail) roleLabel = detail;
      }
      const scenesOfDate = dateToScenes.get(r.date) || [];
      const matched = new Set<string>();
      for (const sc of scenesOfDate) {
        if (timesMatch(sc.time, r.time, 5)) matched.add(sc.clean);
      }
      matched.add('Formation autre');
      if (matched.size > 0) {
        subtext = 'Possibilités : ' + Array.from(matched).sort().join(', ');
      }
    }
    dateMap.get(r.date)!.push({
      name: displayName,
      time: r.time,
      role: roleLabel,
      isFO: isTrainingScene(r.scene),
      subtext
    });
  }

  const allDatesTotal = Array.from(new Set(records.map(r=>r.date).filter(Boolean))).sort();
  for (const d of allDatesTotal) {
    if (!dateMap.has(d)) dateMap.set(d, []);
  }
  const pStart = allDatesTotal[0] ? fmtDate(allDatesTotal[0]) : '';
  const pEnd   = allDatesTotal[allDatesTotal.length-1] ? fmtDate(allDatesTotal[allDatesTotal.length-1]) : '';
  const period = pStart && pEnd && pStart !== pEnd ? `${pStart} — ${pEnd}` : pStart;
  const numWeeks = Math.ceil(allDatesTotal.length / 7);
  const activeDays = Array.from(dateMap.entries()).filter(([, rows]) => rows.length > 0).length;

  for (const d of allDatesTotal) {
    dateMap.get(d)!.sort((a, b) => {
      const tier = (t: string) => (isNightShift(t) ? 2 : (isCascadeMaintenanceShift(scene, t) ? 0 : 1));
      const tDiff = tier(a.time) - tier(b.time);
      if (tDiff !== 0) return tDiff;
      const timeDiff = compareShiftTimes(a.time, b.time);
      if (timeDiff !== 0) return timeDiff;
      // Within the same time slot, place special roles (RegieSFX, Asst Coord, Lead, Secu...) before generic Tech
      const isGenericA = !a.role || a.role.toLowerCase() === 'tech';
      const isGenericB = !b.role || b.role.toLowerCase() === 'tech';
      if (isGenericA !== isGenericB) return isGenericA ? 1 : -1;
      return a.name.localeCompare(b.name, 'fr');
    });
  }

  const weekNumberByDate = new Map<string, number>();
  for (const r of records) {
    if (r.date && r.weekLabel) {
      const m = r.weekLabel.match(/sem(?:aine|\.)?\s*(\d+)/i);
      if (m) weekNumberByDate.set(r.date, parseInt(m[1], 10));
    }
  }

  await generateIndivPdf({
    title: cleanText(formatDisplaySceneName(scene)).toUpperCase(),
    subtitle: period ? `Planning de scène · ${period}` : 'Planning de scène',
    statsBadge: `${sceneRecs.length} SERVICES · ${activeDays}/${allDatesTotal.length} JOURS · ${numWeeks} SEM.`,
    dateMap,
    allDates: allDatesTotal,
    filename: `sfx-planning-scene-${slug(scene)}${options?.bw ? '-nb' : ''}.pdf`,
    themeColorName: scene, // Force scene color for all cards
    weekNumberByDate,
    bw: options?.bw,
  });
}

export function listScenes(records: PlanningRecord[]): string[] {
  const set = new Set<string>();
  for (const r of records) {
    if (r.scene) {
      set.add(isTrainingScene(r.scene) ? 'Formations' : r.scene);
    }
  }
  return Array.from(set).sort((a,b)=>a.localeCompare(b,'fr'));
}

function shortenSceneName(scene: string): string {
  if (isTrainingScene(scene)) return 'FO';
  let s = cleanText(cleanSceneName(scene)).toUpperCase();
  s = s.replace(/^ENT\s+/, '').replace(/^EMT\s+/, '').replace(/^DLP\s+/, '');
  const compact = s.replace(/[\s_-]+/g, '');
  if (compact.includes('CASCADE')) return 'CASCADE';
  if (compact.includes('ILLUMINATION')) return 'ILLUMI.';
  if (compact.includes('ARENDELLE')) return 'ARENDEL.';
  if (compact.includes('POOLTECH')) return 'POOL SFX';
  if (compact.includes('MARVEL')) return 'MARVEL';
  if (compact.includes('XMAS')) return 'XMAS';
  if (compact.includes('HALLOWEEN')) return 'HALLOW.';
  if (compact.includes('STUDIOT')) return 'STUDIO T';
  if (compact.includes('DFACT')) return 'DFACT S6';
  if (compact.includes('LIONKING')) return 'LION KING';
  if (compact.includes('MATM')) return 'MATM';
  if (compact.includes('ATMO')) return 'ATMO';
  if (compact === 'SR' || compact.includes('STUDIOR')) return 'SR';
  if (compact.includes('STRANGE')) return 'STRANGE';
  if (compact.includes('NEWYEAR')) return 'NEW YEAR';
  s = s.split(/\s+/)[0];
  if (s.length > 8) s = s.substring(0, 8);
  return s;
}

function getDailyAmplitude(recs: PlanningRecord[]): string {
  // 1. If any record has shiftTime, use it
  const withShift = recs.find(r => r.shiftTime && r.shiftTime !== 'OFF');
  if (withShift?.shiftTime) return withShift.shiftTime;

  // 2. Parse working records to find min start and max end (handling overnight shifts)
  let minStart = Infinity;
  let maxEnd = -Infinity;

  for (const r of recs) {
    if (!r.time || r.time === 'OFF' || /^off$/i.test(r.time)) continue;
    const rng = parseRange(r.time);
    if (rng) {
      const s = rng.start;
      let e = rng.end;
      if (e <= s) e += 1440;
      if (s < minStart) minStart = s;
      if (e > maxEnd) maxEnd = e;
    }
  }

  if (minStart !== Infinity && maxEnd !== -Infinity && minStart < maxEnd) {
    const pad = (n: number) => n.toString().padStart(2, '0');
    const normStart = minStart % 1440;
    const normEnd = maxEnd % 1440;
    const sH = Math.floor(normStart / 60);
    const sM = normStart % 60;
    const eH = Math.floor(normEnd / 60);
    const eM = normEnd % 60;
    return `${pad(sH)}:${pad(sM)}-${pad(eH)}:${pad(eM)}`;
  }

  // 3. Fallback to first non-off time
  const firstWork = recs.find(r => r.time && r.time !== 'OFF' && !/^off$/i.test(r.time));
  return firstWork?.time || recs[0]?.time || '';
}

async function generateGridGlobalPdf(opts: {
  title: string; subtitle: string; filename: string;
  records: PlanningRecord[];
  bw?: boolean;
}) {
  const { records } = opts;
  const allDates = Array.from(new Set(records.map(r=>r.date).filter(Boolean))).sort();
  if (allDates.length === 0) return;
  
  const allEmps = Array.from(new Set(records.map(r=>r.employee).filter(Boolean))).sort((a,b)=>prettyName(a).localeCompare(prettyName(b),'fr'));
  const logo = await getLogoDataUrl();
  
  const weekNumberByDate = new Map<string, number>();
  for (const r of records) {
    if (r.date && r.weekLabel) {
      const m = r.weekLabel.match(/sem(?:aine|\.)?\s*(\d+)/i);
      if (m) weekNumberByDate.set(r.date, parseInt(m[1], 10));
    }
  }

  // Use A4 landscape with wider usable area (8mm margins)
  const doc = new jsPDF({orientation:'landscape', unit:'mm', format:'a4'});
  await registerPdfFonts(doc);
  if (opts.bw) applyEcoBwMode(doc);
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 8;
  const bottom = pageH - 11.5;
  
  const weeks: string[][] = [];
  for (let i = 0; i < allDates.length; i += 7) {
    weeks.push(allDates.slice(i, i + 7));
  }

  let pageCount = 0;
  let y = 0;

  const headerH = 8.4;
  const colNameW = 54;
  const tableW = pageW - marginX * 2;
  const colDayW = (tableW - colNameW) / 7;

  for (const weekDates of weeks) {
    const weekRecs = records.filter(r => weekDates.includes(r.date));
    const activeEmps = allEmps.filter(emp => weekRecs.some(r => r.employee === emp));
    if (activeEmps.length === 0) continue;

    const calWeekNum = getCalendarWeekNumber(weekDates, weekNumberByDate);
    const wStartFmt = weekDates[0] ? fmtDate(weekDates[0]) : '';
    const wEndFmt = weekDates[weekDates.length - 1] ? fmtDate(weekDates[weekDates.length - 1]) : '';
    const workingEmpsInWeek = activeEmps.filter(emp =>
      weekRecs.some(r => r.employee === emp && r.time !== 'OFF' && !/^off$/i.test(r.time))
    ).length;

    const halfLen = Math.ceil(activeEmps.length / 2);
    const halves = [activeEmps.slice(0, halfLen), activeEmps.slice(halfLen)];

    for (let part = 0; part < halves.length; part++) {
      const emps = halves[part];
      if (emps.length === 0) continue;

      if (pageCount > 0) {
        drawPremiumFooter(doc, pageW, pageH, marginX);
        doc.addPage();
      }
      pageCount++;

      const firstLetter = prettyName(emps[0]).charAt(0).toUpperCase();
      const lastLetter = prettyName(emps[emps.length - 1]).charAt(0).toUpperCase();
      const alphaRange = `${firstLetter} – ${lastLetter}`;
      const pageTitle = `PLANNING MASTER  ·  SEMAINE ${calWeekNum}`;
      const pageSubtitle = `${wStartFmt} — ${wEndFmt}   ·   Partie ${part + 1}/${halves.length} (${alphaRange})`;
      const statsBadge = `SEM. ${calWeekNum} · ${workingEmpsInWeek} TECH. ACTIFS · ${part + 1}/${halves.length}`;

      y = drawPremiumHeader(doc, pageW, marginX, 7.5, pageTitle, pageSubtitle, logo, 'SFX PLANNER', statsBadge);

      // Draw Table Header (Dark slate with daily headcount badges)
      doc.setFillColor(15, 23, 42);
      doc.roundedRect(marginX, y, tableW, headerH, 1.5, 1.5, 'F');
      doc.rect(marginX, y + 1.5, tableW, headerH - 1.5, 'F');

      doc.setTextColor(255, 255, 255);
      setPdfFont(doc, 'display', 'bold');
      doc.setFontSize(7.8);
      doc.text(`TECHNICIEN (${alphaRange})`, marginX + 3, y + 5.3);

      doc.setFontSize(5.6);
      doc.setTextColor(148, 163, 184);
      doc.text('JOURS', marginX + colNameW - 2.2, y + 5.3, { align: 'right' });

      for (let d = 0; d < 7; d++) {
        const dx = marginX + colNameW + d * colDayW;
        // Subtle vertical column divider in header
        doc.setDrawColor(51, 65, 85);
        doc.setLineWidth(0.18);
        doc.line(dx, y + 1.2, dx, y + headerH - 1.2);

        if (d < weekDates.length) {
          const dayIso = weekDates[d];
          const dayPresentCount = new Set(
            weekRecs.filter(r => r.date === dayIso && r.time !== 'OFF' && !/^off$/i.test(r.time)).map(r => r.employee)
          ).size;

          setPdfFont(doc, 'display', 'bold');
          doc.setFontSize(7.6);
          doc.setTextColor(255, 255, 255);
          doc.text(fmtDateShort(dayIso).toUpperCase(), dx + colDayW / 2 - 4.5, y + 5.3, { align: 'center' });

          // Daily headcount mini-pill in header
          const cntLabel = `${dayPresentCount}p`;
          doc.setFontSize(5.7);
          const cntW = doc.getTextWidth(cntLabel) + 2.6;
          const cntH = 3.6;
          const cntX = dx + colDayW - cntW - 2.2;
          const cntY = y + (headerH - cntH) / 2;
          doc.setFillColor(30, 41, 59);
          doc.setDrawColor(71, 85, 105);
          doc.setLineWidth(0.2);
          doc.roundedRect(cntX, cntY, cntW, cntH, 0.9, 0.9, 'FD');
          doc.setTextColor(56, 189, 248);
          doc.text(cntLabel, cntX + cntW / 2, cntY + 2.55, { align: 'center' });
        }
      }
      y += headerH;

      const availableH = bottom - y;
      let rowH = availableH / emps.length;
      if (rowH > 12) rowH = 12;

      const fName = Math.max(5.2, Math.min(7.4, rowH * 1.18));
      const fTime = Math.max(5.0, Math.min(6.3, rowH * 1.02));
      const fScene = Math.max(4.4, Math.min(5.6, rowH * 0.92));
      const badgeW = 14.0;

      for (let i = 0; i < emps.length; i++) {
        const emp = emps[i];
        const isEven = i % 2 === 0;

        // Distinct zebra row background across the entire row for effortless horizontal tracking
        const rowBg: [number, number, number] = isEven ? [255, 255, 255] : [241, 245, 249];
        doc.setFillColor(...rowBg);
        doc.rect(marginX, y, tableW, rowH, 'F');

        // Count worked days for this employee in this week
        let empWorkedDays = 0;
        for (const dIso of weekDates) {
          const hasWork = weekRecs.some(r => r.date === dIso && r.employee === emp && r.time !== 'OFF' && !/^off$/i.test(r.time));
          if (hasWork) empWorkedDays++;
        }

        //Worked days pill on the right of the name cell
        const wkPillLabel = `${empWorkedDays}j`;
        setPdfFont(doc, 'body', 'bold');
        doc.setFontSize(5.3);
        const wkPillW = 6.2;
        const wkPillH = Math.min(rowH - 1.1, 3.5);
        const wkPillX = marginX + colNameW - wkPillW - 1.6;
        const wkPillY = y + (rowH - wkPillH) / 2;
        if (empWorkedDays > 0) {
          doc.setFillColor(226, 232, 240);
          doc.setDrawColor(148, 163, 184);
          doc.setLineWidth(0.15);
          doc.roundedRect(wkPillX, wkPillY, wkPillW, wkPillH, 0.8, 0.8, 'FD');
          doc.setTextColor(30, 41, 59);
        } else {
          doc.setFillColor(248, 250, 252);
          doc.setDrawColor(226, 232, 240);
          doc.setLineWidth(0.12);
          doc.roundedRect(wkPillX, wkPillY, wkPillW, wkPillH, 0.8, 0.8, 'FD');
          doc.setTextColor(160, 174, 192);
        }
        doc.text(wkPillLabel, wkPillX + wkPillW / 2, wkPillY + wkPillH * 0.72, { align: 'center' });

        // Technician Name (dimmed slightly if 0 worked days all week)
        setPdfFont(doc, 'body', 'bold');
        doc.setFontSize(fName);
        doc.setTextColor(empWorkedDays > 0 ? 15 : 148, empWorkedDays > 0 ? 23 : 163, empWorkedDays > 0 ? 42 : 184);
        let nm = prettyName(emp);
        const maxNmW = colNameW - wkPillW - 4.8;
        while (doc.getTextWidth(nm) > maxNmW && nm.length > 4) {
          nm = nm.slice(0, -1);
        }
        if (nm !== prettyName(emp)) nm = nm.trim() + '…';
        doc.text(nm, marginX + 2.2, y + rowH / 2 + fName * 0.13);

        for (let d = 0; d < 7; d++) {
          const dx = marginX + colNameW + d * colDayW;
          if (d >= weekDates.length) continue;
          const date = weekDates[d];
          const recs = weekRecs.filter(r => r.date === date && r.employee === emp);
          if (recs.length === 0) continue;

          const mainRec = recs.find(r => r.time !== 'OFF') || recs[0];

          if (mainRec.time === 'OFF' || /^off$/i.test(mainRec.time)) {
            // Subtle centered dash instead of noisy repeated "OFF" boxes, preserving the zebra stripe
            doc.setTextColor(186, 196, 210);
            setPdfFont(doc, 'body', 'bold');
            doc.setFontSize(6.2);
            doc.text('—', dx + colDayW / 2, y + rowH / 2 + 0.8, { align: 'center' });
          } else {
            const hasFormation = recs.some(r => isTrainingScene(r.scene));
            const nonFoRecs = recs.filter(r => !isTrainingScene(r.scene) && r.time !== 'OFF' && !/^off$/i.test(r.time));
            const isMixedFo = hasFormation && nonFoRecs.length > 0;
            const amplitudeStr = getDailyAmplitude(recs);
            const isNight = isNightShift(amplitudeStr);

            const primaryRec = nonFoRecs[0] || recs[0];
            const cleanScene = cleanSceneName(primaryRec.scene);
            const sc = getSceneColor(cleanScene);
            const foSc = getSceneColor('Formation');

            const cellX = dx + 0.45;
            const cellY = y + 0.38;
            const cellW = colDayW - 0.9;
            const cellH = rowH - 0.76;

            if (isMixedFo) {
              // --- MULTICOLORE CELL (FORMATION + SCENE) ---
              const splitW = Math.round(cellW * 0.52 * 10) / 10;

              doc.setFillColor(sc.rgbBg[0], sc.rgbBg[1], sc.rgbBg[2]);
              doc.rect(cellX, cellY, splitW, cellH, 'F');

              doc.setFillColor(243, 232, 255);
              doc.rect(cellX + splitW, cellY, cellW - splitW, cellH, 'F');

              doc.setDrawColor(196, 181, 253);
              doc.setLineWidth(0.18);
              doc.roundedRect(cellX, cellY, cellW, cellH, 0.7, 0.7, 'S');

              const leftBadgeW = 9.2;
              const rightBadgeW = 4.8;
              const totalBadgeW = leftBadgeW + rightBadgeW;
              const badgeH = cellH - 0.4;

              doc.setFillColor(sc.rgbAccent[0], sc.rgbAccent[1], sc.rgbAccent[2]);
              doc.roundedRect(cellX + 0.2, cellY + 0.2, leftBadgeW, badgeH, 0.6, 0.6, 'F');
              doc.rect(cellX + 0.2 + leftBadgeW - 1.2, cellY + 0.2, 1.2, badgeH, 'F');

              doc.setTextColor(255, 255, 255);
              setPdfFont(doc, 'display', 'bold');
              doc.setFontSize(Math.min(fScene, 5.2));
              let sAbbr = shortenSceneName(cleanScene);
              if (sAbbr.length > 5) sAbbr = sAbbr.substring(0, 5);
              doc.text(sAbbr, cellX + 0.2 + leftBadgeW / 2, y + rowH / 2 + 0.85, { align: 'center' });

              doc.setFillColor(foSc.rgbAccent[0], foSc.rgbAccent[1], foSc.rgbAccent[2]);
              doc.roundedRect(cellX + 0.2 + leftBadgeW, cellY + 0.2, rightBadgeW, badgeH, 0.6, 0.6, 'F');
              doc.rect(cellX + 0.2 + leftBadgeW, cellY + 0.2, 1.2, badgeH, 'F');

              doc.setTextColor(255, 255, 255);
              doc.text('FO', cellX + 0.2 + leftBadgeW + rightBadgeW / 2, y + rowH / 2 + 0.85, { align: 'center' });

              const timeCenterX = cellX + totalBadgeW + 0.4 + (cellW - totalBadgeW - 0.6) / 2;
              doc.setTextColor(15, 23, 42);
              setPdfFont(doc, 'body', 'bold');
              doc.setFontSize(Math.min(fTime, 6.0));
              doc.text(amplitudeStr, timeCenterX, y + rowH / 2 + 0.9, { align: 'center' });
            } else {
              // --- STANDARD CELL (SINGLE SCENE OR PURE FORMATION) ---
              const isMaintCascade = !isNight && isCascadeMaintenanceShift(cleanScene, amplitudeStr);
              const sceneAbbr = isMaintCascade ? 'CASC·M' : shortenSceneName(cleanScene);

              // Soft scene background tint + crisp border so consecutive days don't bleed together
              if (isNight) {
                doc.setFillColor(238, 242, 255);
                doc.setDrawColor(129, 140, 248);
              } else if (isMaintCascade) {
                doc.setFillColor(...MAINT_BG);
                doc.setDrawColor(...MAINT_BORDER);
              } else {
                doc.setFillColor(sc.rgbBg[0], sc.rgbBg[1], sc.rgbBg[2]);
                doc.setDrawColor(
                  Math.round(sc.rgbAccent[0] * 0.45 + 203 * 0.55),
                  Math.round(sc.rgbAccent[1] * 0.45 + 213 * 0.55),
                  Math.round(sc.rgbAccent[2] * 0.45 + 225 * 0.55)
                );
              }
              doc.setLineWidth(0.18);
              doc.roundedRect(cellX, cellY, cellW, cellH, 0.7, 0.7, 'FD');

              // Solid scene color badge on the left
              const badgeH = cellH - 0.4;
              doc.setFillColor(...(isMaintCascade ? MAINT_PILL_BG : sc.rgbAccent));
              doc.roundedRect(cellX + 0.2, cellY + 0.2, badgeW, badgeH, 0.6, 0.6, 'F');

              doc.setTextColor(255, 255, 255);
              setPdfFont(doc, 'display', 'bold');
              doc.setFontSize(fScene);
              doc.text(sceneAbbr, cellX + 0.2 + badgeW / 2, y + rowH / 2 + 0.85, { align: 'center' });

              // High-contrast dark ink for daytime hours, or deep indigo for night shifts
              doc.setTextColor(isNight ? 49 : 15, isNight ? 46 : 23, isNight ? 129 : 42);
              setPdfFont(doc, 'body', 'bold');
              doc.setFontSize(fTime);
              const timeCenterX = cellX + 0.2 + badgeW + (cellW - badgeW - 0.4) / 2;
              doc.text(amplitudeStr, timeCenterX, y + rowH / 2 + 0.9, { align: 'center' });
            }
          }
        }

        // Vertical column grid lines
        doc.setDrawColor(214, 222, 233);
        doc.setLineWidth(0.12);
        doc.line(marginX, y, marginX, y + rowH);
        doc.line(marginX + colNameW, y, marginX + colNameW, y + rowH);
        for (let d = 1; d < 7; d++) {
          const dx = marginX + colNameW + d * colDayW;
          doc.line(dx, y, dx, y + rowH);
        }
        doc.line(marginX + tableW, y, marginX + tableW, y + rowH);

        // Row bottom line
        doc.setDrawColor(220, 226, 234);
        doc.setLineWidth(0.1);
        doc.line(marginX, y + rowH, marginX + tableW, y + rowH);

        y += rowH;
      }
    }
  }

  if (pageCount > 0) {
    drawPremiumFooter(doc, pageW, pageH, marginX);
    applyPageNumbers(doc, marginX);
    await downloadOrSharePdf(doc, opts.filename);
  }
}

export async function exportGlobalRecapPdf(records: PlanningRecord[], options?: PdfExportOptions): Promise<void> {
  const allDates = Array.from(new Set(records.map(r=>r.date).filter(Boolean))).sort();
  if (allDates.length===0) return;

  const pStart = fmtDate(allDates[0]);
  const pEnd = fmtDate(allDates[allDates.length-1]);
  const period = pStart && pEnd && pStart !== pEnd ? `${pStart} - ${pEnd}` : pStart;

  await generateGridGlobalPdf({
    title: 'Planning Master',
    subtitle: period,
    filename: `sfx-master-roster${options?.bw ? '-nb' : ''}.pdf`,
    records,
    bw: options?.bw,
  });
}

/* ═══════════════════════════════════════════════
   EXPORT COMPARATIF — Croiser les plannings / Escouade
═══════════════════════════════════════════════ */
export async function exportSquadPdf(opts: {
  title: string;
  subtitle: string;
  members: Array<{ id: string; name: string }>;
  dates: string[];
  records: PlanningRecord[];
  matchMember: (emp: string, memberId: string) => boolean;
  bw?: boolean;
}): Promise<void> {
  const { title, subtitle, members, dates, records, matchMember, bw } = opts;
  if (members.length === 0 || dates.length === 0) return;

  const logo = await getLogoDataUrl();
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  await registerPdfFonts(doc);
  if (bw) applyEcoBwMode(doc);
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 8;
  const bottom = pageH - 12.5;
  const tableW = pageW - marginX * 2;
  const colNameW = 48;

  const chunkSize = 7;
  const dateChunks: string[][] = [];
  for (let i = 0; i < dates.length; i += chunkSize) {
    dateChunks.push(dates.slice(i, i + chunkSize));
  }

  for (let cIdx = 0; cIdx < dateChunks.length; cIdx++) {
    if (cIdx > 0) {
      drawPremiumFooter(doc, pageW, pageH, marginX);
      doc.addPage();
    }
    const chunkDates = dateChunks[cIdx];
    const colDayW = (tableW - colNameW) / chunkDates.length;
    const statsBadge = `${members.length} TECH. · ${dates.length} JOURS`;
    let y = drawPremiumHeader(
      doc,
      pageW,
      marginX,
      8,
      title,
      cIdx > 0 ? `${subtitle} (suite)` : subtitle,
      logo,
      'SFX PLANNER',
      statsBadge
    );

    // Table header
    const hdrH = 8.4;
    doc.setFillColor(15, 23, 42);
    doc.roundedRect(marginX, y, tableW, hdrH, 1.5, 1.5, 'F');
    doc.rect(marginX, y + 1.5, tableW, hdrH - 1.5, 'F');
    setPdfFont(doc, 'display', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(255, 255, 255);
    doc.text('TECHNICIEN', marginX + 3, y + 5.3);

    chunkDates.forEach((dIso, dIdx) => {
      const dx = marginX + colNameW + dIdx * colDayW;
      doc.setDrawColor(51, 65, 85);
      doc.setLineWidth(0.18);
      doc.line(dx, y + 1.2, dx, y + hdrH - 1.2);
      setPdfFont(doc, 'display', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(255, 255, 255);
      doc.text(fmtDateShort(dIso).toUpperCase(), dx + colDayW / 2, y + 5.3, { align: 'center' });
    });
    y += hdrH;

    const availH = bottom - y;
    const rowH = Math.min(18, Math.max(9.5, availH / Math.max(1, members.length)));

    members.forEach((m, mIdx) => {
      const rowBg: [number, number, number] = mIdx % 2 === 0 ? [255, 255, 255] : [241, 245, 249];
      doc.setFillColor(...rowBg);
      doc.rect(marginX, y, tableW, rowH, 'F');

      const worked = chunkDates.filter(dIso =>
        records.some(r => r.date === dIso && r.time !== 'OFF' && matchMember(r.employee, m.id))
      ).length;

      setPdfFont(doc, 'body', 'bold');
      doc.setFontSize(Math.min(8.2, Math.max(6.2, rowH * 0.6)));
      doc.setTextColor(15, 23, 42);
      let nm = m.name;
      const maxNmW = colNameW - 11;
      while (doc.getTextWidth(nm) > maxNmW && nm.length > 4) nm = nm.slice(0, -1);
      if (nm !== m.name) nm = nm.trim() + '…';
      doc.text(nm, marginX + 2.6, y + rowH / 2 + 1.0);

      doc.setFontSize(5.8);
      doc.setTextColor(100, 116, 139);
      doc.text(`${worked}j`, marginX + colNameW - 2.4, y + rowH / 2 + 0.8, { align: 'right' });

      chunkDates.forEach((dIso, dIdx) => {
        const dx = marginX + colNameW + dIdx * colDayW;
        const recs = records.filter(r => r.date === dIso && r.time !== 'OFF' && matchMember(r.employee, m.id));
        if (recs.length === 0) {
          setPdfFont(doc, 'body', 'bold');
          doc.setFontSize(6.5);
          doc.setTextColor(186, 196, 210);
          doc.text('—', dx + colDayW / 2, y + rowH / 2 + 1.0, { align: 'center' });
        } else {
          const primary = recs.find(x => !isTrainingScene(x.scene)) || recs[0];
          const scName = isTrainingScene(primary.scene) ? 'Formations' : cleanSceneName(primary.scene);
          const sc = getSceneColor(scName);
          const disp = cleanText(formatDisplaySceneName(scName));
          const hrs = (primary.shiftTime || primary.time || '').replace(/\s*-\s*/, ' - ');
          const pad = 0.8;
          doc.setFillColor(sc.rgbBg[0], sc.rgbBg[1], sc.rgbBg[2]);
          doc.setDrawColor(sc.rgbAccent[0], sc.rgbAccent[1], sc.rgbAccent[2]);
          doc.setLineWidth(0.22);
          doc.roundedRect(dx + pad, y + pad, colDayW - pad * 2, rowH - pad * 2, 1.0, 1.0, 'FD');

          setPdfFont(doc, 'display', 'bold');
          doc.setFontSize(Math.min(7.2, Math.max(5.5, rowH * 0.45)));
          doc.setTextColor(sc.rgbText[0], sc.rgbText[1], sc.rgbText[2]);
          let lbl = disp;
          const maxCellW = colDayW - 3.6;
          while (doc.getTextWidth(lbl) > maxCellW && lbl.length > 3) lbl = lbl.slice(0, -1);
          if (lbl !== disp) lbl = lbl.trim() + '…';
          doc.text(lbl, dx + colDayW / 2, y + rowH / 2 - 0.5, { align: 'center' });

          setPdfFont(doc, 'body', 'normal');
          doc.setFontSize(Math.min(6.0, Math.max(4.8, rowH * 0.36)));
          doc.setTextColor(51, 65, 85);
          doc.text(hrs, dx + colDayW / 2, y + rowH / 2 + 2.8, { align: 'center' });
        }

        doc.setDrawColor(214, 222, 233);
        doc.setLineWidth(0.12);
        doc.line(dx, y, dx, y + rowH);
      });

      doc.line(marginX, y, marginX, y + rowH);
      doc.line(marginX + tableW, y, marginX + tableW, y + rowH);
      doc.line(marginX, y + rowH, marginX + tableW, y + rowH);
      y += rowH;
    });
  }

  drawPremiumFooter(doc, pageW, pageH, marginX);
  applyPageNumbers(doc, marginX);
  await downloadOrSharePdf(doc, `sfx-comparatif-${slug(title)}${bw ? '-nb' : ''}.pdf`);
}
