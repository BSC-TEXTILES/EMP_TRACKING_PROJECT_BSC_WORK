import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cacheControlFor, isAppRoute, servePages } from '../src/lib/publicPages.js';
import { publicDownloadsRouter } from '../src/routes/publicDownloads.js';

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-pages-'));
let app: Express;

beforeAll(() => {
  for (const file of ['about.html', 'about.md', 'robots.txt', 'llms.txt', 'sitemap.xml']) fs.copyFileSync(path.join(frontend, 'public', file), path.join(dir, file));
  fs.copyFileSync(path.join(frontend, 'index.html'), path.join(dir, 'index.html'));
  app = express();
  app.use(express.static(dir, { index: false }));
  servePages(app, dir);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('public pages', () => {
  it('knows every address the web app opens', () => {
    const source = fs.readFileSync(path.join(frontend, 'src/App.tsx'), 'utf8');
    const routes = [...source.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]).filter((r) => r !== '*');
    expect(routes.length).toBeGreaterThan(70);
    const missing = routes.map((r) => `/${r.replace(/^\//, '')}`).filter((r) => {
      const full = r.replace(/:[a-z]+\??/gi, 'x1').replace('*', 'x1');
      const short = r.replace(/\/:[a-z]+\?/gi, '').replace(/:[a-z]+/gi, 'x1').replace('/*', '');
      return !isAppRoute(full) || !isAppRoute(short);
    });
    expect(missing).toEqual([]);
  });

  it('opens app pages and answers 404 for addresses that do not exist', async () => {
    for (const url of ['/', '/login', '/mall/overview', '/meetings/12/room', '/tasks/']) expect((await request(app).get(url)).status, url).toBe(200);
    const missing = await request(app).get('/no-such-page');
    expect(missing.status).toBe(404);
    expect(missing.text).toContain('id="root"');
  });

  it('gives browsers HTML and AI tools Markdown', async () => {
    const browser = await request(app).get('/').set('Accept', 'text/html,application/xhtml+xml,*/*;q=0.8');
    expect(browser.headers['content-type']).toContain('text/html');
    expect(browser.headers.link).toContain('/llms.txt');
    expect((await request(app).get('/').set('Accept', '*/*')).headers['content-type']).toContain('text/html');
    const tool = await request(app).get('/').set('Accept', 'text/markdown');
    expect(tool.headers['content-type']).toContain('text/markdown');
    expect(tool.text).toMatch(/^# BSC Textiles Workforce/);
  });

  it('serves the discovery files as themselves', async () => {
    expect((await request(app).get('/llms.txt')).text).toMatch(/^# /);
    expect((await request(app).get('/robots.txt')).text).toContain('Sitemap: https://');
    expect((await request(app).get('/sitemap.xml')).text).toContain('<urlset');
    expect((await request(app).get('/about')).text).toContain('<h1>');
  });

  it('describes the business in valid structured data', () => {
    const html = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8');
    const data = JSON.parse(html.match(/ld\+json">([\s\S]*?)<\/script>/)![1]);
    expect(data['@graph'].map((n: { '@type': string }) => n['@type'])).toEqual(['Organization', 'WebSite', 'WebApplication']);
  });

  it('keeps for good only files with a version in the name', () => {
    expect(cacheControlFor('/x/dist/assets/index-AbC.js')).toContain('immutable');
    expect(cacheControlFor('C:\\x\\dist\\index.html')).toContain('no-store');
    expect(cacheControlFor('/x/dist/robots.txt')).toBe('public, max-age=3600');
  });

  it('says whether there is an Android app to download', async () => {
    const downloads = express().use('/api/downloads', publicDownloadsRouter);
    const info = await request(downloads).get('/api/downloads/apk/info');
    expect(info.status).toBe(200);
    expect(info.body.release).toMatchObject({ filename: 'bsc-hrms-release.apk', available: expect.any(Boolean) });
    expect(info.body.debug).toMatchObject({ filename: 'bsc-hrms-debug.apk', available: expect.any(Boolean) });
    expect((await request(downloads).get('/api/downloads/apk/other')).status).toBe(404);
  });
});
