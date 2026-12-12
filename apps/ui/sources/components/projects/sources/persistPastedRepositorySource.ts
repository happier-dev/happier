import type { ProjectSourceRepositorySelectorV1, ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import {
  readScmHostingRepositoryIdentity,
  sameScmHostingRepositoryIdentity,
} from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createProjectSourcesController } from './projectSourcesController';
import { readProjectSourcesCatalog } from './projectSourcesCatalog';

const identityOf = (selector: ProjectSourceRepositorySelectorV1) =>
  readScmHostingRepositoryIdentity({ ...selector.provider, nameWithOwner: selector.repository.nameWithOwner });

export type PersistPastedRepositorySourceResult =
  | Readonly<{ ok: true; source: ProjectSourceV1 }>
  | Readonly<{ ok: false; code: string }>;

/**
 * Persists a pasted repository through the canonical Sources controller at final reviewed creation (P30-R21):
 * attaches to an empty opening Project when `attachProjectSourceId` has no repository, otherwise creates a new Source.
 */
export async function persistPastedRepositorySource(
  input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    selector: ProjectSourceRepositorySelectorV1;
    attachProjectSourceId?: string | null;
  }>,
): Promise<PersistPastedRepositorySourceResult> {
  const { lifetime, selector, attachProjectSourceId } = input;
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
    const identity = identityOf(selector);
    if (attachProjectSourceId) {
      await controller.select(attachProjectSourceId);
      const { current, detailStatus, issue } = controller.getSnapshot();
      if (detailStatus !== 'ready' || current?.id !== attachProjectSourceId) {
        return { ok: false, code: issue ?? 'source_unavailable' };
      }
      if (!current.repository) {
        const updated = await controller.updateSource({ repository: selector }, current);
        if (updated?.ok) return { ok: true, source: updated.source };
        return { ok: false, code: updated?.error ?? controller.getSnapshot().issue ?? 'source_save_failed' };
      }
      if (sameScmHostingRepositoryIdentity(identityOf(current.repository), identity)) {
        return { ok: true, source: current };
      }
    }
    controller.beginCreate({ repository: selector });
    const source = await controller.save();
    if (source) return { ok: true, source };
    return { ok: false, code: controller.getSnapshot().issue ?? 'source_save_failed' };
  } finally {
    controller.dispose();
  }
}
