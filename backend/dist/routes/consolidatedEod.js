import { Router } from 'express';
import { asyncHandler, intParam } from '../lib/http.js';
import { authenticate, currentUser } from '../middleware/auth.js';
import { ConsolidatedEodService } from '../services/ConsolidatedEodService.js';
export const consolidatedEodRouter = Router();
consolidatedEodRouter.use(authenticate);
const optInt = (v) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));
consolidatedEodRouter.get('/dashboard', asyncHandler(async (req, res) => {
    res.json(await ConsolidatedEodService.getDashboard(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        locationId: optInt(req.query.locationId),
    }));
}));
consolidatedEodRouter.get('/department/:departmentId', asyncHandler(async (req, res) => {
    res.json(await ConsolidatedEodService.getDepartmentDrilldown(currentUser(req), intParam(req.params.departmentId), typeof req.query.date === 'string' ? req.query.date : undefined));
}));
consolidatedEodRouter.get('/pdf', asyncHandler(async (req, res) => {
    const buf = await ConsolidatedEodService.exportConsolidatedPdf(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        locationId: optInt(req.query.locationId),
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="bsc-consolidated-store-eod.pdf"');
    res.send(buf);
}));
//# sourceMappingURL=consolidatedEod.js.map