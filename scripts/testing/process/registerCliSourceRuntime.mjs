import { fileURLToPath } from 'node:url';

// A repository harness can load CLI modules without a CLI-owned entry point.
process.env.TSX_TSCONFIG_PATH = fileURLToPath(new URL('../../../apps/cli/tsconfig.runtime.json', import.meta.url));
await import('../../../packages/cli-common/registerSourceRuntime.mjs');
