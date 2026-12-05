import { getSettings, getLogo } from './settings.js';
import { code128Widths } from './barcode.js';

// Load the logo as a round PNG for PDFs (works for the built-in or an uploaded logo).
// A square logo with a white background is cut to a circle and given a gold ring,
// so it looks the same on the dark PDF header.
async function logoData() {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = getLogo();
    await img.decode();
    const N = 320, R = N / 2, ring = 9;
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.beginPath(); ctx.arc(R, R, R - 1, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.save();
    ctx.beginPath(); ctx.arc(R, R, R - ring, 0, Math.PI * 2); ctx.clip();
    // fill the circle with the logo (centre of the picture)
    const inner = (R - ring) * 2, r = Math.max(inner / img.width, inner / img.height);
    ctx.drawImage(img, R - (img.width * r) / 2, R - (img.height * r) / 2, img.width * r, img.height * r);
    ctx.restore();
    ctx.beginPath(); ctx.arc(R, R, R - ring / 2, 0, Math.PI * 2); ctx.lineWidth = ring; ctx.strokeStyle = '#c9a86a'; ctx.stroke();
    return c.toDataURL('image/png');
  } catch {
    return null;
  }
}

// Excel and PDF downloads. Libraries are loaded only when needed,
// so the app stays fast on phones.

// Excel with a proper layout: school title, report name and date at the top,
// coloured heading row, borders, striped rows, filters, and coloured attendance marks.
export async function downloadExcel(filename, sheets, { title, subtitle } = {}) {
  const mod = await import('xlsx-js-style');
  const XLSX = mod.default || mod;
  const st = getSettings();
  const NAVY = '1C2F55', ORANGE = 'E07414', LINE = 'D9D2C3', STRIPE = 'FBF8F2';
  const border = { top: { style: 'thin', color: { rgb: LINE } }, bottom: { style: 'thin', color: { rgb: LINE } }, left: { style: 'thin', color: { rgb: LINE } }, right: { style: 'thin', color: { rgb: LINE } } };
  const MARK = { P: ['E6F6ED', '136C3C'], L: ['FFF4DC', '8A5A00'], A: ['FDE8E8', 'B42318'], E: ['E8F0FD', '1D4ED8'], Present: ['E6F6ED', '136C3C'], Late: ['FFF4DC', '8A5A00'], Absent: ['FDE8E8', 'B42318'], Excused: ['E8F0FD', '1D4ED8'] };
  const reportName = title || filename.replace(/\.xlsx$/i, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const made = `Made ${new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  const wb = XLSX.utils.book_new();
  for (const { name, rows } of sheets) {
    const list = rows.length ? rows : [{ Note: 'No records' }];
    const keys = Object.keys(list[0]);
    const n = keys.length;
    const top = [
      [st.school_name || 'Quran Class'],
      [`${reportName}${name && sheets.length > 1 ? ' — ' + name : ''}`],
      [[subtitle, `${rows.length} row${rows.length === 1 ? '' : 's'}`, made].filter(Boolean).join('   ·   ')],
      [],
    ];
    const ws = XLSX.utils.aoa_to_sheet([...top, keys, ...list.map((r) => keys.map((k) => r[k] ?? ''))]);
    const H = top.length; // heading row index (0-based)
    const cell = (r, c) => XLSX.utils.encode_cell({ r, c });
    // title rows
    ws['!merges'] = [0, 1, 2].map((r) => ({ s: { r, c: 0 }, e: { r, c: Math.max(0, n - 1) } }));
    const put = (r, style) => { for (let c = 0; c < n; c++) { const a = cell(r, c); ws[a] = ws[a] || { t: 's', v: '' }; ws[a].s = style; } };
    put(0, { font: { bold: true, sz: 16, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: NAVY } }, alignment: { horizontal: 'center', vertical: 'center' } });
    put(1, { font: { bold: true, sz: 12, color: { rgb: NAVY } }, fill: { fgColor: { rgb: 'F4EFE4' } }, alignment: { horizontal: 'center', vertical: 'center' }, border: { bottom: { style: 'medium', color: { rgb: ORANGE } } } });
    put(2, { font: { italic: true, sz: 9, color: { rgb: '6B6F7D' } }, alignment: { horizontal: 'center' } });
    // heading row
    for (let c = 0; c < n; c++) {
      ws[cell(H, c)].s = { font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: NAVY } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true }, border };
    }
    // data rows
    list.forEach((r, i) => {
      const rr = H + 1 + i;
      keys.forEach((k, c) => {
        const a = cell(rr, c); if (!ws[a]) ws[a] = { t: 's', v: '' };
        const v = r[k];
        const base = { border, fill: { fgColor: { rgb: i % 2 ? STRIPE : 'FFFFFF' } }, alignment: { vertical: 'center', horizontal: typeof v === 'number' ? 'center' : 'left' }, font: { sz: 10 } };
        const m = typeof v === 'string' && MARK[v];
        if (m) { base.fill = { fgColor: { rgb: m[0] } }; base.font = { sz: 10, bold: true, color: { rgb: m[1] } }; base.alignment.horizontal = 'center'; }
        if (/%/.test(k) && typeof v === 'number') base.font = { sz: 10, bold: true, color: { rgb: v >= 75 ? '136C3C' : v >= 50 ? '8A5A00' : 'B42318' } };
        if (v === '–') base.alignment.horizontal = 'center';
        ws[a].s = base;
      });
    });
    ws['!cols'] = keys.map((k) => ({ wch: Math.min(40, Math.max(String(k).length + 2, ...list.map((r) => String(r[k] ?? '').length + 2), /^\d{1,2} \w{3}$/.test(k) ? 7 : 6)) }));
    ws['!rows'] = [{ hpt: 28 }, { hpt: 20 }, { hpt: 16 }, { hpt: 6 }, { hpt: 30 }];
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: H, c: 0 }, e: { r: H + list.length, c: n - 1 } }) };
    ws['!views'] = [{ state: 'frozen', ySplit: H + 1, xSplit: 0, topLeftCell: cell(H + 1, 0) }];
    XLSX.utils.book_append_sheet(wb, ws, String(name || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  }
  const data = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  saveBlob(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
}

export async function downloadPdf(filename, { title, subtitle, tables, orientation = 'landscape', print = false, signatures = [], asBlob = false }) {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ orientation, unit: 'pt', format: 'a4' });
  const navy = [28, 47, 85];
  const orange = [224, 116, 20];

  doc.setFillColor(...navy);
  doc.rect(0, 0, doc.internal.pageSize.getWidth(), 64, 'F');
  // orange · green · maroon stripe, like the logo ring
  { const pw = doc.internal.pageSize.getWidth(); [[224, 116, 20], [35, 80, 47], [116, 34, 36]].forEach((c, i) => { doc.setFillColor(...c); doc.rect(i * pw / 3, 64, pw / 3 + 1, 4, 'F'); }); }
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  const logo = await logoData();
  const tx = logo ? 92 : 40;
  if (logo) doc.addImage(logo, 'PNG', 34, 6, 52, 52);
  doc.text(`${getSettings().school_name}${getSettings().academic_year ? ' · ' + getSettings().academic_year : ''}`, tx, 30);
  doc.setFontSize(11);
  doc.text(title, tx, 50);

  doc.setTextColor(32, 43, 60);
  doc.setFontSize(10);
  let y = 90;
  if (subtitle) {
    doc.text(subtitle, 40, y);
    y += 14;
  }

  const W0 = doc.internal.pageSize.getWidth(), H0 = doc.internal.pageSize.getHeight();
  const drawSignatures = (list) => {
    if (y > H0 - 80) { doc.addPage(); y = 70; }
    const w = (W0 - 80) / list.length;
    list.forEach((s, i) => {
      const x = 40 + i * w;
      doc.setDrawColor(150); doc.setLineWidth(0.6); doc.line(x + 10, y + 34, x + w - 20, y + 34);
      doc.setFontSize(9); doc.setTextColor(60, 70, 90);
      doc.text(s, x + 10, y + 46);
    });
    y += 64;
    doc.setTextColor(32, 43, 60);
  };

  for (const [ti, t] of tables.entries()) {
    // a section that starts on its own page (e.g. one class per page)
    if (t.newPage && ti > 0) { doc.addPage(); y = 50; }
    if (t.section) {
      doc.setFillColor(...navy); doc.rect(40, y - 8, W0 - 80, 26, 'F');
      doc.setFillColor(...orange); doc.rect(40, y + 18, W0 - 80, 2, 'F');
      doc.setTextColor(255, 255, 255); doc.setFontSize(12);
      doc.text(t.section, 50, y + 9);
      doc.setTextColor(32, 43, 60);
      y += 32;
      if (t.sectionNote) { doc.setFontSize(9.5); doc.text(t.sectionNote, 40, y + 4); y += 14; }
    }
    if (t.signatures) { drawSignatures(t.signatures); continue; }
    if (!t.columns) { y += 6; continue; } // a section heading on its own
    if (t.heading) {
      doc.setFontSize(12);
      doc.text(t.heading, 40, y + 6);
      y += 14;
    }
    // optional QR code in the first column of every row (t.qr = one text per row)
    let qrImgs = null;
    if (t.qr && t.rows.length) {
      const QRCode = (await import('qrcode')).default;
      qrImgs = await Promise.all(t.qr.map((v) => (v ? QRCode.toDataURL(v, { width: 160, margin: 0, color: { dark: '#1c2f55' } }).catch(() => '') : '')));
    }
    const QS = 40;
    // optional barcode (same as the ID card) in the last column (t.barcode = one text per row)
    const bc = t.barcode && t.rows.length ? t.barcode : null;
    const BM = 0.7; let BH = 15; // bar width and height (pt) — large enough for a laser scanner
    const bcCol = t.columns.length;
    // Every row on one line: each column is as wide as its longest text; if the table is
    // wider than the page, the letters get a little smaller (never below 6.5).
    const base = t.compact ? 8 : 9; let pad = t.compact ? 2.6 : 4;
    const extra = (qrImgs ? QS + 8 : 0) + (bc ? 100 : 0);
    const measure = (f) => {
      doc.setFontSize(f);
      return t.columns.reduce((sum, h, i) => {
        doc.setFont('helvetica', 'bold'); let w = doc.getTextWidth(String(h));
        doc.setFont('helvetica', 'normal');
        for (const r of t.rows) w = Math.max(w, doc.getTextWidth(String(r[i] ?? '')));
        return sum + w + pad * 2 + 1;
      }, extra);
    };
    let fs = base;
    if (t.rows.length) { const need = measure(base); const room = W0 - 80; if (need > room) fs = Math.max(6, Math.floor(base * room / need * 10) / 10); }
    doc.setFont('helvetica', 'normal');
    // fitPage: make the rows a little shorter so the whole table fits on this page
    let rowMin = bc ? BH + 13 : 0;
    if (t.fitPage && t.rows.length) {
      const headH = fs * 1.15 * 2 + pad * 2; // room for a heading on two lines
      const per = (H0 - 36 - y - headH) / t.rows.length;
      const natural = Math.max(rowMin, fs * 1.15 + pad * 2);
      if (per < natural && per >= 10) {
        if (per < fs * 1.15 + 2) fs = Math.max(6.5, (per - 2) / 1.15);
        pad = Math.max(1, Math.min(pad, (per - fs * 1.15) / 2));
        if (bc) { BH = Math.max(8, Math.min(15, per - 10)); rowMin = per - 0.3; }
      }
    }
    const fixed = {};
    if (t.rows.length) t.columns.forEach((h, i) => { fixed[i + (qrImgs ? 1 : 0)] = { cellWidth: 'wrap' }; });
    autoTable(doc, {
      startY: y,
      head: [qrImgs ? ['QR', ...t.columns] : bc ? [...t.columns, 'Barcode'] : t.columns],
      columnStyles: fixed,
      body: t.rows.length ? (qrImgs ? t.rows.map((r) => ['', ...r]) : bc ? t.rows.map((r) => [...r, '']) : t.rows) : [[{ content: 'No records', colSpan: t.columns.length }]],
      ...(bc ? {
        columnStyles: { ...fixed, [bcCol]: { cellWidth: 100, minCellHeight: rowMin } },
        bodyStyles: { valign: 'middle' },
        didDrawCell: (c) => {
          const v = c.section === 'body' && c.column.index === bcCol && bc[c.row.index];
          if (!v) return;
          const widths = code128Widths(v);
          const total = widths.reduce((a, w) => a + w, 0) * BM;
          let x = c.cell.x + (c.cell.width - total) / 2; const top = c.cell.y + (c.cell.height - BH - 7) / 2;
          doc.setFillColor(255, 255, 255); doc.rect(x - 8, top - 2, total + 16, BH + 9, 'F'); // white quiet zone
          doc.setFillColor(0, 0, 0);
          widths.forEach((w, i) => { if (i % 2 === 0) doc.rect(x, top, w * BM, BH, 'F'); x += w * BM; });
          doc.setFontSize(6.5); doc.setTextColor(40); doc.text(v, c.cell.x + c.cell.width / 2, top + BH + 6, { align: 'center' });
        },
      } : {}),
      ...(qrImgs ? {
        columnStyles: { ...fixed, 0: { cellWidth: QS + 8, minCellHeight: QS + 6 } },
        bodyStyles: { valign: 'middle' },
        didDrawCell: (c) => {
          const img = c.section === 'body' && c.column.index === 0 && qrImgs[c.row.index];
          if (img) doc.addImage(img, 'PNG', c.cell.x + 4, c.cell.y + (c.cell.height - QS) / 2, QS, QS);
        },
      } : {}),
      ...(t.rowHeight ? { bodyStyles: { minCellHeight: t.rowHeight, valign: 'middle' } } : {}),
      ...(t.widths ? { columnStyles: { ...fixed, ...Object.fromEntries(Object.entries(t.widths).map(([k, w]) => [k, { cellWidth: w }])) } } : {}),
      ...(t.grid ? { theme: 'grid', styles: { fontSize: fs, cellPadding: pad, lineColor: [200, 205, 215], lineWidth: 0.5 } } : {}),
      styles: { fontSize: fs, cellPadding: pad, ...(t.grid ? { lineColor: [200, 205, 215], lineWidth: 0.5 } : {}) },
      headStyles: { fillColor: navy },
      alternateRowStyles: { fillColor: [244, 247, 252] },
      margin: { left: 40, right: 40 },
    });
    y = doc.lastAutoTable.finalY + (t.compact ? 16 : 24);
  }

  if (signatures.length) drawSignatures(signatures);

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(
      `Generated ${new Date().toLocaleString('en-GB')} · Page ${i} of ${pages}`,
      40,
      doc.internal.pageSize.getHeight() - 20
    );
  }
  if (asBlob) return { name: filename, blob: doc.output('blob') };
  finishPdf(doc, filename, print);
}

// Save the PDF, or open it with the print dialog.
export function finishPdf(doc, filename, print) {
  if (print) {
    doc.autoPrint();
    const w = window.open(doc.output('bloburl'), '_blank');
    if (w) return;
  }
  saveBlob(doc.output('blob'), filename);
}

// Save a file with its proper name (some browsers otherwise use a random
// name like "c8220749-b899-…" with no .pdf ending).
export function saveBlob(blob, filename) {
  filename = String(filename || 'file').replace(/[–—]/g, '-').replace(/[\\/:*?"<>|]+/g, '-'); // safe file name on every computer
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000); // keep the link alive while the browser saves
}

// Put several files into one .zip (no extra library needed).
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export async function makeZip(files) {
  const enc = new TextEncoder(); const parts = []; const central = []; let offset = 0;
  const d = new Date(); const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer()); const name = enc.encode(f.name); const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(h, name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(c, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, e], { type: 'application/zip' });
}

export { logoData };
