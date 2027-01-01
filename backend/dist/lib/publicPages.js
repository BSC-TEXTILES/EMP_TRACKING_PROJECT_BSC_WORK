import path from 'node:path';
/**
 * Addresses the web app opens (frontend/src/App.tsx). Anything else is answered with a real 404,
 * so search engines and AI tools do not take a mistyped address for a page.
 * tests/public-pages.test.ts fails when a route is added to the app but not here.
 */
const APP_ROUTES = [
    '/', '/setup', '/login', '/register', '/forgot-password', '/reset-password', '/qr/:code/:page?/:slug?',
    '/dashboard', '/my-section/:step?', '/approvals', '/leaving', '/support-requests', '/carry-bags', '/attendance-report', '/health-report',
    '/employee-requests', '/heads-work', '/head-locations', '/id-cards', '/store-comparison',
    '/mall/overview', '/mall/employees', '/mall/floor-sections', '/mall/attendance', '/mall/checklist', '/mall/grooming',
    '/mall/audit-issues', '/mall/stock', '/mall/sales', '/mall/reports', '/mall/employee-records', '/mall/employee-import', '/mall/store-directory',
    '/my/details', '/my/attendance', '/my/checklist',
    '/attendance', '/department-attendance', '/department-stock', '/role-sop', '/store-tasks', '/daily-figures', '/department-issues', '/department-eod',
    '/consolidated-eod', '/whatsapp-eod', '/billing', '/billing/:id', '/pending-bills', '/tasks', '/reports', '/chat', '/mailbox', '/tickets', '/issues', '/calendar',
    '/meetings', '/meetings/:id/room', '/meet/:code', '/kpi', '/activity', '/activity-tracking', '/activity-tracking/:id',
    '/leave', '/projects', '/collections', '/groups', '/employee-documents', '/hr/*', '/travel', '/organization', '/analytics',
    '/admin/backups', '/admin/employees', '/admin/organization', '/admin/store-structure', '/admin/office-times', '/admin/roles',
    '/admin/user-access', '/admin/qr-codes', '/admin/settings', '/admin/email',
    '/notifications', '/calls', '/settings', '/profile',
];
const toPattern = (route) => new RegExp(`^${route
    .replace(/\/:[a-z]+\?/gi, '(?:/[^/]+)?')
    .replace(/\/:[a-z]+/gi, '/[^/]+')
    .replace(/\/\*$/, '(?:/.*)?')}/?$`, 'i');
const PATTERNS = APP_ROUTES.map(toPattern);
export function isAppRoute(pathname) {
    return PATTERNS.some((pattern) => pattern.test(pathname));
}
/** Only files with their version in the name may be kept for good; the rest must be able to change. */
export function cacheControlFor(filePath) {
    const file = filePath.replace(/\\/g, '/');
    if (/\/(index\.html|sw\.js)$/.test(file))
        return 'no-cache, no-store, must-revalidate';
    if (/\/assets\/[^/]+$/.test(file))
        return 'public, max-age=31536000, immutable';
    if (/\.(png|jpe?g|webp|svg|ico)$/.test(file))
        return 'public, max-age=604800';
    return 'public, max-age=3600';
}
const DISCOVERY = '</llms.txt>; rel="describedby"; type="text/plain", </about.md>; rel="alternate"; type="text/markdown"';
/** The public pages and the app itself, for everything the static files did not answer. */
export function servePages(app, clientDir) {
    const markdown = (req) => req.accepts(['text/html', 'text/markdown']) === 'text/markdown';
    const describe = (res) => res.setHeader('Link', DISCOVERY).vary('Accept');
    const sendMarkdown = (res) => res.type('text/markdown').set('Cache-Control', 'public, max-age=3600').sendFile(path.join(clientDir, 'about.md'));
    app.get('/about', (req, res) => {
        describe(res);
        if (markdown(req)) {
            sendMarkdown(res);
            return;
        }
        res.set('Cache-Control', 'public, max-age=3600').sendFile(path.join(clientDir, 'about.html'));
    });
    app.get(/^\/(?!api\/|socket\.io\/).*/, (req, res) => {
        if (req.path === '/') {
            describe(res);
            if (markdown(req)) {
                sendMarkdown(res);
                return;
            }
        }
        // The page itself is sent either way: the app then leads a person back to the start.
        if (!isAppRoute(req.path))
            res.status(404);
        res.set('Cache-Control', 'no-cache').sendFile(path.join(clientDir, 'index.html'));
    });
}
//# sourceMappingURL=publicPages.js.map