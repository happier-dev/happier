import { fileURLToPath } from 'node:url';
import { readThisReloadRecord } from '../stack/source_reload_record.mjs';
import { resolveStackBaseDir } from '../utils/paths/paths.mjs';

const stackName = process.argv[2];
if (stackName === '--generated-current') {
  const { canResolveSourceRevisions, resolveSourceCommit } = await import('../build/source_revision_selection.mjs');
  const configuredRepo = process.env.HAPPIER_STACK_REPO_DIR;
  const configuredWorkspace = configuredRepo && await canResolveSourceRevisions({ repoDir: configuredRepo });
  const repoDir = configuredWorkspace
    ? configuredRepo
    : fileURLToPath(new URL('../../../../', import.meta.url));
  if (configuredWorkspace || await canResolveSourceRevisions({ repoDir })) {
    const cut = await resolveSourceCommit({ repoDir, generatedFallbackRef: null });
    console.log(cut?.revision ?? 'current');
  } else {
    console.error('[app-seat] controller has no committed workspace; using worker origin');
    console.log('current');
  }
} else {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(stackName ?? '')) throw new Error('Expected a named Home Stack');
  const { baseDir: stackBaseDir } = resolveStackBaseDir(stackName);
  const reload = await readThisReloadRecord({ stackBaseDir, startedAt: 0 });
  const server = reload?.sourceCaptures.server;
  if (reload?.status !== 'ready' || !/^[0-9a-f]{40}$/u.test(server?.revision ?? '') || server.overlayDigest) {
    console.error(`Home Stack ${stackName} has no ready Git source cut`);
    process.exitCode = 1;
  } else console.log(server.revision);
}
