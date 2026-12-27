/** The attendance report as JPEG pictures, for sending on a phone. Long reports become several pictures. */

export interface PictureReport {
  title: string; period: string; summary: string; headings: string[];
  groups: { name: string; summary: string; rows: string[][] }[];
}

const WIDTH = 900;
const PAD = 28;
const ROW = 26;
/** Phones refuse larger pictures. */
const MAX_HEIGHT = 5200;
const SCALE = 1.5;
type Line = { kind: 'title' | 'text' | 'group' | 'head' | 'row' | 'gap'; cells: string[]; height: number };

function fit(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let cut = text;
  while (cut && ctx.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1);
  return `${cut}…`;
}

function draw(lines: Line[], columns: number[]): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const height = lines.reduce((n, l) => n + l.height, 0) + PAD * 2;
  canvas.width = WIDTH * SCALE;
  canvas.height = height * SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('This phone cannot make pictures. Use PDF.'));
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, WIDTH, height);
  ctx.textBaseline = 'middle';
  const font = (weight: number, size: number) => { ctx.font = `${weight} ${size}px system-ui, sans-serif`; };
  let y = PAD;
  for (const l of lines) {
    const middle = y + l.height / 2;
    if (l.kind === 'title') { font(700, 24); ctx.fillStyle = '#103d2d'; ctx.fillText(fit(ctx, l.cells[0], WIDTH - PAD * 2), PAD, middle); }
    if (l.kind === 'group') { font(700, 18); ctx.fillStyle = '#103d2d'; ctx.fillText(fit(ctx, l.cells[0], WIDTH - PAD * 2), PAD, middle); }
    if (l.kind === 'text') { font(400, 14); ctx.fillStyle = '#374151'; ctx.fillText(fit(ctx, l.cells[0], WIDTH - PAD * 2), PAD, middle); }
    if (l.kind === 'head' || l.kind === 'row') {
      if (l.kind === 'head') { ctx.fillStyle = '#e5efe9'; ctx.fillRect(PAD, y, WIDTH - PAD * 2, l.height); }
      font(l.kind === 'head' ? 700 : 400, l.kind === 'head' && columns.length > 5 ? 12 : 14);
      ctx.fillStyle = '#111827';
      let x = PAD;
      l.cells.forEach((cell, i) => {
        const text = fit(ctx, cell, columns[i] - 10);
        const right = columns.length > 5 && i > 3;
        ctx.textAlign = right ? 'right' : 'left';
        ctx.fillText(text, right ? x + columns[i] - 6 : x + 6, middle);
        x += columns[i];
      });
      ctx.textAlign = 'left';
      if (l.kind === 'row') { ctx.fillStyle = '#e5e7eb'; ctx.fillRect(PAD, y + l.height - 1, WIDTH - PAD * 2, 1); }
    }
    y += l.height;
  }
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made. Use PDF.'))), 'image/jpeg', 0.9));
}

export async function reportPictures(r: PictureReport): Promise<Blob[]> {
  const inner = WIDTH - PAD * 2;
  const few = r.headings.length <= 5;
  const first = few ? [44, 150, 270, 220] : [38, 124, 176, 86];
  const rest = (inner - first.reduce((a, b) => a + b, 0)) / (r.headings.length - 4);
  const columns = [...first, ...r.headings.slice(4).map(() => rest)];
  const top: Line[] = [{ kind: 'title', cells: [r.title], height: 36 }, { kind: 'text', cells: [r.period], height: 22 }, { kind: 'text', cells: [r.summary], height: 22 }];
  const head: Line = { kind: 'head', cells: r.headings, height: ROW };
  const pages: Line[][] = [[...top]];
  let used = 80;
  const next = (extra: Line[]) => { pages.push([{ kind: 'text', cells: [`${r.title}, ${r.period}, picture ${pages.length + 1}`], height: 24 }, ...extra]); used = 24 + extra.reduce((n, l) => n + l.height, 0); };
  for (const g of r.groups) {
    const start: Line[] = [{ kind: 'gap', cells: [], height: 16 }, { kind: 'group', cells: [`${g.name} (${g.rows.length})`], height: 28 }, { kind: 'text', cells: [g.summary], height: 24 }, head];
    if (used + 94 + ROW * 2 > MAX_HEIGHT) next(start);
    else { pages[pages.length - 1].push(...start); used += 94; }
    for (const row of g.rows) {
      if (used + ROW > MAX_HEIGHT) next([{ kind: 'group', cells: [`${g.name}, continued`], height: 28 }, head]);
      pages[pages.length - 1].push({ kind: 'row', cells: row, height: ROW });
      used += ROW;
    }
  }
  const pictures: Blob[] = [];
  for (const lines of pages) pictures.push(await draw(lines, columns));
  return pictures;
}

export async function savePictures(pictures: Blob[], name: string): Promise<void> {
  for (const [i, blob] of pictures.entries()) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = pictures.length === 1 ? `${name}.jpg` : `${name}-${i + 1}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    // Browsers drop downloads that start in the same moment.
    if (i < pictures.length - 1) await new Promise((r) => { window.setTimeout(r, 400); });
  }
}
