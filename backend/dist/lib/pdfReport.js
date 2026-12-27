import PDFDocument from 'pdfkit';
import { LOGO_PNG } from './logo.js';
const LEFT = 30;
const INK = '#17231f';
const MUTED = '#5a6a64';
const DEEP = '#123c2e';
const GOLD = '#c9a24a';
const LINE = '#dbe4df';
const PANEL = '#f4f8f6';
/** Text colour on its light background. */
const TONES = {
    good: ['#17734a', '#e0f3e9'], warn: ['#9a5b00', '#fcefd6'], bad: ['#b3261e', '#fbe4e2'], info: ['#2a5f96', '#e3edf8'], quiet: ['#5a6a64', '#e9eeec'], none: ['#5a6a64', '#ffffff'],
};
/** The same meanings as solid colours, for rings, bars and dots. */
const SOLID = { good: '#1f9a63', warn: '#e09a2b', bad: '#d1453b', info: '#3f7fc4', quiet: '#8a9a93', none: '#cdd7d2' };
/** One look for the reports of the app: A4, page numbers, nothing cut off at a page end. */
export function pdfReport(layout, build) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ margin: LEFT, size: 'A4', layout, bufferPages: true });
        const chunks = [];
        doc.on('data', (chunk) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        const page = doc.page.width;
        const width = page - LEFT * 2;
        const bottom = doc.page.height - 44;
        const room = (height) => { if (doc.y + height > bottom)
            doc.addPage(); };
        const to = (y) => { doc.x = LEFT; doc.y = y; };
        const font = (bold, size, color) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
        /** One line, shortened with dots when it does not fit. */
        const line = (text, x, y, w, align = 'left') => doc.text(text, x, y, { width: w, height: doc.currentLineHeight(), ellipsis: true, align });
        const chip = (text, tone, x, y, max) => {
            font(true, 7.5, TONES[tone][0]);
            const w = Math.min(max, doc.widthOfString(text) + 13);
            doc.roundedRect(x, y, w, 14, 7).fill(TONES[tone][1]);
            doc.fillColor(TONES[tone][0]);
            line(text, x + 6, y + 3.8, w - 11);
            return w;
        };
        const initials = (name) => name.split(/[\s.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
        build({
            title(text, details, status, kind = 'END OF DAY REPORT') {
                font(true, 21, '#ffffff');
                const x = LEFT + 66;
                const w = page - x - LEFT - (status ? 104 : 0);
                const top = doc.heightOfString(text, { width: w });
                doc.fontSize(9.5).font('Helvetica');
                const height = Math.max(92, 42 + top + details.reduce((sum, d) => sum + doc.heightOfString(d, { width: page - x - LEFT }) + 2, 0));
                doc.rect(0, 0, page, height).fill(DEEP);
                // Quiet circles in the corner, kept inside the band.
                doc.save().rect(0, 0, page, height).clip();
                doc.fillOpacity(0.06).circle(page - 34, 4, 92).fill('#ffffff').circle(page - 130, height + 22, 62).fill('#ffffff').fillOpacity(1).restore();
                doc.rect(0, height, page, 3).fill(GOLD);
                doc.roundedRect(LEFT, 22, 50, 50, 9).fill('#ffffff');
                doc.image(LOGO_PNG, LEFT + 3, 25, { width: 44 });
                font(true, 8, '#e3c885').text(kind, x, 19, { characterSpacing: 1.4, lineBreak: false });
                font(true, 21, '#ffffff').text(text, x, 31, { width: w });
                let y = 35 + top;
                font(false, 9.5, '#d5e5dd');
                for (const d of details) {
                    doc.text(d, x, y, { width: page - x - LEFT });
                    y = doc.y + 2;
                }
                if (status) {
                    font(true, 8.5, DEEP);
                    const pill = Math.min(100, doc.widthOfString(status) + 20);
                    doc.roundedRect(page - LEFT - pill, 24, pill, 19, 9.5).fill('#f3dfae');
                    doc.fillColor(DEEP);
                    line(status, page - LEFT - pill, 30, pill, 'center');
                }
                to(height + 17);
            },
            rings(items) {
                const gap = 10;
                const box = (width - gap * (items.length - 1)) / items.length;
                const height = 74;
                room(height + 8);
                const top = doc.y;
                items.forEach(({ label, percent, note }, i) => {
                    const x = LEFT + i * (box + gap);
                    doc.roundedRect(x, top, box, height, 9).lineWidth(0.8).fillAndStroke(PANEL, LINE);
                    const [cx, cy, r] = [x + 37, top + height / 2, 23];
                    const share = Math.max(0, Math.min(100, percent ?? 0));
                    const color = SOLID[share >= 80 ? 'good' : share >= 50 ? 'warn' : 'bad'];
                    doc.lineWidth(6.5).lineCap('butt').circle(cx, cy, r).stroke(LINE);
                    if (share >= 99.95)
                        doc.circle(cx, cy, r).stroke(color);
                    else if (share > 0) {
                        const angle = (share / 100) * Math.PI * 2;
                        doc.path(`M ${cx} ${cy - r} A ${r} ${r} 0 ${share > 50 ? 1 : 0} 1 ${cx + r * Math.sin(angle)} ${cy - r * Math.cos(angle)}`).stroke(color);
                    }
                    font(true, 11, INK);
                    line(percent === null ? '-' : `${Math.round(share)}%`, cx - 20, cy - 4, 40, 'center');
                    font(true, 11, INK);
                    line(label, x + 72, top + 19, box - 80);
                    font(false, 9, MUTED).text(note, x + 72, top + 34, { width: box - 80, height: 30, ellipsis: true });
                });
                to(top + height + 6);
            },
            heading(text, note) {
                room(96);
                const top = doc.y + 13;
                font(true, 13, DEEP);
                const w = doc.widthOfString(text);
                doc.roundedRect(LEFT, top, 4, 14, 2).fill(GOLD);
                font(true, 13, DEEP).text(text, LEFT + 11, top + 1.5, { lineBreak: false });
                if (note) {
                    font(false, 9, MUTED);
                    line(note, LEFT + 24 + w, top + 4.5, width - w - 24, 'right');
                }
                to(top + 23);
            },
            text(text) {
                font(false, 9.5, MUTED);
                room(doc.heightOfString(text, { width }));
                doc.text(text, LEFT, doc.y, { width });
            },
            quote(label, text) {
                font(false, 10, INK);
                const height = doc.heightOfString(text, { width: width - 30 }) + 32;
                room(height + 8);
                const top = doc.y + 4;
                // A very long note runs on over the pages without its panel.
                if (height < bottom - LEFT) {
                    doc.roundedRect(LEFT, top, width, height, 7).fill('#fbf6e9');
                    doc.roundedRect(LEFT, top, 4, height, 2).fill(GOLD);
                }
                font(true, 8.5, '#80601a').text(label, LEFT + 16, top + 9, { lineBreak: false });
                font(false, 10, INK).text(text, LEFT + 16, top + 22, { width: width - 30 });
                to(Math.max(doc.y, top + height) + 4);
            },
            bar(parts) {
                const shown = parts.filter((p) => p.value > 0);
                const total = shown.reduce((sum, p) => sum + p.value, 0);
                if (!total)
                    return;
                room(50);
                const top = doc.y;
                const usable = width - (shown.length - 1) * 2;
                let x = LEFT;
                doc.save().roundedRect(LEFT, top, width, 16, 8).clip();
                for (const p of shown) {
                    const w = (p.value / total) * usable;
                    doc.rect(x, top, w, 16).fill(SOLID[p.tone]);
                    x += w + 2;
                }
                doc.restore();
                x = LEFT;
                let y = top + 23;
                for (const p of parts) {
                    const label = `${p.value} ${p.label}`;
                    font(true, 9, INK);
                    const w = doc.widthOfString(label) + 28;
                    if (x + w > LEFT + width) {
                        x = LEFT;
                        y += 14;
                    }
                    doc.circle(x + 4, y + 4, 3.5).fill(SOLID[p.tone]);
                    font(true, 9, INK).text(label, x + 12, y, { lineBreak: false });
                    x += w;
                }
                to(y + 18);
            },
            figures(items) {
                const gap = 7;
                const rows = Math.ceil(items.length / (layout === 'landscape' ? 8 : 5));
                const per = Math.ceil(items.length / rows);
                for (let i = 0; i < items.length; i += per) {
                    const some = items.slice(i, i + per);
                    const box = (width - gap * (some.length - 1)) / some.length;
                    room(46);
                    const top = doc.y;
                    some.forEach(([name, value], n) => {
                        const x = LEFT + n * (box + gap);
                        doc.roundedRect(x, top, box, 40, 6).lineWidth(0.8).fillAndStroke(PANEL, LINE);
                        font(true, 15, DEEP);
                        line(String(value), x + 9, top + 8, box - 14);
                        font(false, 8, MUTED);
                        line(name, x + 9, top + 26, box - 14);
                    });
                    to(top + 40 + gap);
                }
            },
            table(columns, rows) {
                const unit = width / columns.reduce((sum, column) => sum + column[1], 0);
                const widths = columns.map((column) => column[1] * unit);
                const head = () => {
                    const top = doc.y;
                    font(true, 8.5, '#ffffff');
                    const height = Math.max(...columns.map(([name], i) => doc.heightOfString(name || ' ', { width: widths[i] - 9 }))) + 10;
                    doc.roundedRect(LEFT, top, width, height, 4).fill(DEEP);
                    let x = LEFT;
                    columns.forEach(([name], i) => { font(true, 8.5, '#ffffff').text(name, x + 7, top + 6, { width: widths[i] - 9 }); x += widths[i]; });
                    to(top + height);
                };
                const heightOf = (cell, w) => {
                    if (typeof cell === 'string') {
                        font(false, 9, INK);
                        return doc.heightOfString(cell || ' ', { width: w - 12 });
                    }
                    return 'chip' in cell ? 14 : cell.sub ? 21 : 18;
                };
                room(60);
                head();
                rows.forEach((cells, n) => {
                    const height = Math.max(...cells.map((cell, i) => heightOf(cell, widths[i]))) + 9;
                    if (doc.y + height > bottom) {
                        doc.addPage();
                        head();
                    }
                    const top = doc.y;
                    if (n % 2)
                        doc.rect(LEFT, top, width, height).fill(PANEL);
                    let x = LEFT;
                    cells.forEach((cell, i) => {
                        const w = widths[i];
                        const middle = top + (height - heightOf(cell, w)) / 2;
                        if (typeof cell === 'string')
                            font(false, 9, INK).text(cell, x + 7, middle + 1.2, { width: w - 12 });
                        else if ('chip' in cell)
                            chip(cell.chip, cell.tone, x + 6, middle, w - 10);
                        else {
                            doc.circle(x + 16, top + height / 2, 9).fill('#d9ebe2');
                            font(true, 7.5, DEEP);
                            line(initials(cell.name), x + 7, top + height / 2 - 2.7, 18, 'center');
                            font(true, 9.5, INK);
                            line(cell.name, x + 30, cell.sub ? middle : top + height / 2 - 3.5, w - 34);
                            if (cell.sub) {
                                font(false, 8, MUTED);
                                line(cell.sub, x + 30, middle + 12, w - 34);
                            }
                        }
                        x += w;
                    });
                    doc.moveTo(LEFT, top + height).lineTo(LEFT + width, top + height).lineWidth(0.5).stroke(LINE);
                    to(top + height);
                });
                doc.y += 6;
            },
            timeline(part, entries) {
                const [axis, body] = [LEFT + 58, LEFT + 74];
                const w = width - 74 - 74;
                const name = (again) => {
                    font(true, 9.5, GOLD).text(again ? `${part}, continued` : part, body, doc.y + 2, { lineBreak: false });
                    to(doc.y + 17);
                };
                room(64);
                name(false);
                entries.forEach((entry) => {
                    font(true, 9.5, INK);
                    const title = doc.heightOfString(entry.title, { width: w });
                    font(false, 8.5, MUTED);
                    const height = title + (entry.people ? doc.heightOfString(entry.people, { width: w }) + 2 : 0) + 9;
                    if (doc.y + height > bottom) {
                        doc.addPage();
                        name(true);
                    }
                    const top = doc.y;
                    doc.moveTo(axis, top).lineTo(axis, top + height).lineWidth(1.2).stroke(LINE);
                    doc.circle(axis, top + 7, 4).lineWidth(1.5).fillAndStroke(SOLID[entry.tone], '#ffffff');
                    font(true, 9, DEEP);
                    line(entry.time, LEFT, top + 3, 46, 'right');
                    font(true, 9.5, INK).text(entry.title, body, top + 2.5, { width: w });
                    if (entry.people)
                        font(false, 8.5, MUTED).text(entry.people, body, top + 4.5 + title, { width: w });
                    chip(entry.kind, entry.tone, LEFT + width - 68, top + 1, 68);
                    to(top + height);
                });
                doc.y += 4;
            },
        });
        const { count } = doc.bufferedPageRange();
        for (let n = 0; n < count; n += 1) {
            doc.switchToPage(n);
            // Without this the footer would start a new page of its own.
            doc.page.margins.bottom = 0;
            const y = doc.page.height - 28;
            doc.moveTo(LEFT, y).lineTo(page - LEFT, y).lineWidth(0.8).stroke(LINE);
            font(true, 8, DEEP).text('BSC Textiles', LEFT, y + 7, { lineBreak: false });
            font(false, 8, MUTED);
            line(`Page ${n + 1} of ${count}`, LEFT + width / 2, y + 7, width / 2, 'right');
        }
        doc.end();
    });
}
//# sourceMappingURL=pdfReport.js.map