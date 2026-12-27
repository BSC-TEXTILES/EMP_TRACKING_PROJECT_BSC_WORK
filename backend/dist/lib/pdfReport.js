import PDFDocument from 'pdfkit';
const LEFT = 32;
const INK = '#1f2f2e';
const MUTED = '#5b6b69';
const BRAND = '#2f4a47';
const BRAND_SOFT = '#eef3f2';
const ACCENT = '#c8a24b';
const LINE = '#dce3e1';
const PANEL = '#f6f8f8';
const BRAND_NAME = 'BSC Textiles';
const WORDMARK = 'WORKFORCE';
/** One look for the reports of the app: A4, a branded header, page numbers, nothing cut off at a page end. */
export function pdfReport(layout, build) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ margin: LEFT, size: 'A4', layout, bufferPages: true });
        const chunks = [];
        doc.on('data', (chunk) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        const pageWidth = doc.page.width;
        const width = pageWidth - LEFT * 2;
        const bottom = doc.page.height - 48;
        const room = (height) => { if (doc.y + height > bottom)
            doc.addPage(); };
        build({
            title(text, details) {
                // A brand-coloured band across the top carries the wordmark and the report title.
                const bandHeight = 58 + details.length * 13;
                doc.rect(0, 0, pageWidth, bandHeight).fill(BRAND);
                doc.rect(0, bandHeight, pageWidth, 3).fill(ACCENT);
                doc.font('Helvetica-Bold').fontSize(8).fillColor('#9fb4b1').text(`${WORDMARK}  ·  ${BRAND_NAME}`, LEFT, 14, { width, characterSpacing: 1.5 });
                doc.font('Helvetica-Bold').fontSize(16).fillColor('#ffffff').text(text, LEFT, 28, { width });
                doc.font('Helvetica').fontSize(9).fillColor('#cfdcda');
                let y = doc.y + 3;
                for (const line of details) {
                    doc.text(line, LEFT, y, { width });
                    y = doc.y;
                }
                doc.x = LEFT;
                doc.y = bandHeight + 18;
            },
            heading(text) {
                room(64);
                doc.y += 12;
                const top = doc.y;
                doc.rect(LEFT, top + 1, 3.5, 12).fill(ACCENT);
                doc.font('Helvetica-Bold').fontSize(11.5).fillColor(BRAND).text(text.toUpperCase(), LEFT + 10, top, { width: width - 10, characterSpacing: 0.6 });
                doc.moveTo(LEFT, doc.y + 3).lineTo(LEFT + width, doc.y + 3).lineWidth(0.8).strokeColor(LINE).stroke();
                doc.x = LEFT;
                doc.y += 8;
            },
            text(text) {
                doc.font('Helvetica').fontSize(9.5);
                room(doc.heightOfString(text, { width }));
                doc.fillColor(MUTED).text(text, LEFT, doc.y, { width });
            },
            figures(items) {
                const gap = 7;
                const perRow = items.length > 5 ? Math.ceil(items.length / 2) : items.length;
                const rows = [];
                for (let i = 0; i < items.length; i += perRow)
                    rows.push(items.slice(i, i + perRow));
                for (const line of rows) {
                    const box = (width - gap * (perRow - 1)) / perRow;
                    const height = 44;
                    room(height + gap);
                    const top = doc.y;
                    line.forEach(([name, value], i) => {
                        const x = LEFT + i * (box + gap);
                        doc.roundedRect(x, top, box, height, 5).fill(PANEL);
                        doc.roundedRect(x, top, box, height, 5).lineWidth(0.8).strokeColor(LINE).stroke();
                        doc.rect(x, top, 3, height).fill(BRAND);
                        doc.font('Helvetica-Bold').fontSize(15).fillColor(INK).text(String(value), x + 9, top + 8, { width: box - 14, lineBreak: false });
                        doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(name.toUpperCase(), x + 9, top + 28, { width: box - 14, lineBreak: false, characterSpacing: 0.4 });
                    });
                    doc.x = LEFT;
                    doc.y = top + height + gap;
                }
            },
            table(columns, rows) {
                const unit = width / columns.reduce((sum, column) => sum + column[1], 0);
                const head = columns.map((column) => column[0]);
                // A label/value table (every header blank) needs no header band.
                const hasHead = head.some((name) => name.trim() !== '');
                const row = (cells, look) => {
                    const font = () => doc.font(look === 'head' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
                    font();
                    const height = Math.max(...cells.map((cell, i) => doc.heightOfString(cell || ' ', { width: columns[i][1] * unit - 10 }))) + 9;
                    if (look !== 'head' && doc.y + height > bottom) {
                        doc.addPage();
                        if (hasHead)
                            row(head, 'head');
                        font();
                    }
                    const top = doc.y;
                    if (look === 'head')
                        doc.rect(LEFT, top, width, height).fill(BRAND);
                    else if (look === 'striped')
                        doc.rect(LEFT, top, width, height).fill(BRAND_SOFT);
                    doc.fillColor(look === 'head' ? '#ffffff' : INK);
                    let x = LEFT;
                    cells.forEach((cell, i) => {
                        doc.text(cell, x + 5, top + 4.5, { width: columns[i][1] * unit - 10 });
                        x += columns[i][1] * unit;
                    });
                    doc.moveTo(LEFT, top + height).lineTo(LEFT + width, top + height).lineWidth(0.5).strokeColor(LINE).stroke();
                    doc.x = LEFT;
                    doc.y = top + height;
                };
                room(52);
                if (hasHead)
                    row(head, 'head');
                rows.forEach((cells, i) => row(cells, i % 2 ? 'striped' : 'plain'));
            },
        });
        const { count } = doc.bufferedPageRange();
        for (let page = 0; page < count; page += 1) {
            doc.switchToPage(page);
            // Without this the footer would start a new page of its own.
            doc.page.margins.bottom = 0;
            const y = doc.page.height - 30;
            doc.moveTo(LEFT, y).lineTo(pageWidth - LEFT, y).lineWidth(0.8).strokeColor(LINE).stroke();
            doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text(`${BRAND_NAME}  ·  ${WORDMARK}`, LEFT, y + 6, { width: width / 2, characterSpacing: 0.5 });
            doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(`Page ${page + 1} of ${count}`, LEFT + width / 2, y + 6, { width: width / 2, align: 'right' });
        }
        doc.end();
    });
}
//# sourceMappingURL=pdfReport.js.map