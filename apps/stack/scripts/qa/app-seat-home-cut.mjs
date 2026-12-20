import { readThisReloadRecord } from '../stack/source_reload_record.mjs';
import { resolveStackBaseDir } from '../utils/paths/paths.mjs';

const stackName = process.argv[2];
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(stackName ?? '')) throw new Error('Expected a named Home Stack');
const { baseDir: stackBaseDir } = resolveStackBaseDir(stackName);
const reload = await readThisReloadRecord({ stackBaseDir, startedAt: 0 });
const server = reload?.sourceCaptures.server;
if (reload?.status !== 'ready' || !/^[0-9a-f]{40}$/u.test(server?.revision ?? '') || server.overlayDigest) {
  console.error(`Home Stack ${stackName} has no ready Git source cut`);
  process.exitCode = 1;
} else {
  console.log(server.revision);
}
