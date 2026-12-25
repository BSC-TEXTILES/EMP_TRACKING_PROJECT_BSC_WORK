import 'dotenv/config';
import { resetDatabaseToAdminOnly } from './resetAdminOnly.js';
import { closePool } from './index.js';
async function main() {
    const result = await resetDatabaseToAdminOnly();
    console.log('Database reset to admin-only data:', result);
    await closePool();
}
main().catch((err) => {
    console.error('Admin-only reset failed:', err);
    process.exit(1);
});
//# sourceMappingURL=reset-admin-only.js.map