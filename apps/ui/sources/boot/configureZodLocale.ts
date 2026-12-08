import { config } from 'zod/mini';
import en from 'zod/v4/locales/en.js';

// Configure before Router, sync, or native headless modules parse Mini schemas.
// Select Zod's interpreter before validation for the app's no-eval CSP rollout.
config({ ...en(), jitless: true });
