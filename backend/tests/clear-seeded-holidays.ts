import { closePool, execute } from '../src/db/index.js';
import { config } from '../src/config.js';

/** The demo data has real holidays. Tests use days counted from today as working days, so they failed whenever one was a holiday. */
if (process.env.NODE_ENV !== 'test' || !/test/i.test(config.db.database)) throw new Error('clear-seeded-holidays runs only on the test database');
await execute('DELETE FROM holidays');
await closePool();
