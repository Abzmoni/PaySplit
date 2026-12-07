/** Applies pending migrations and exits. The server also migrates on start; this is for CI and first deploys. */
import { config } from '../lib/config.js';
import { logger } from '../lib/logger.js';
import { createDb } from './db.js';

const db = await createDb({ url: config.DATABASE_URL, pgliteDir: config.PGLITE_DIR });
logger.info({ db: db.kind }, 'migrations applied');
await db.close();
