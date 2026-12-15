import type { ProjectSourceRepositorySelectorV1, ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createProjectSourcesController } from './projectSourcesController';
import { readProjectSourcesCatalog } from './projectSourcesCatalog';

export type PersistPastedRepositorySourceResult =
  | Readonly<{ ok: true; source: ProjectSourceV1 }>
  | Readonly<{ ok: false; code: string }>;

/** Attach the repository to the exact Project revision captured for the Create review. */
export async function persistPastedRepositorySource(
  input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    selector: ProjectSourceRepositorySelectorV1;
    project: Pick<ProjectSourceV1, 'id' | 'revision'>;
  }>,
): Promise<PersistPastedRepositorySourceResult> {
  const { lifetime, selector, project } = input;
  if (!lifetime.isCurrent()) {
    return { ok: false, code: 'action_account_scope_changed' };
  }
  const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
  const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
  const catalog = readProjectSourcesCatalog(lifetime, execute);
  const controller = createProjectSourcesController(
    { serverId: lifetime.scope.serverId, accountId: lifetime.scope.accountId },
    execute,
    undefined,
    catalog.read,
  );
  try {
    const updated = await controller.updateSource({ repository: selector }, project);
    if (updated?.ok) return { ok: true, source: updated.source };
    return { ok: false, code: updated?.error ?? controller.getSnapshot().issue ?? 'source_save_failed' };
  } finally {
    controller.dispose();
  }
}
