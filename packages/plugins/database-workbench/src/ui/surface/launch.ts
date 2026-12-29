import {
  DatabaseDescriptorV1Schema,
  DatabaseTargetsListInputV1Schema,
  type DatabaseDescriptorV1,
  type DatabaseTargetsListInputV1,
} from '@happier-dev/plugin-sdk/database';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';

/** Launch input supplies the scope, selected database and optional selection for a details tab. */
export type WorkbenchLaunchInput = Readonly<{
  scope: DatabaseTargetsListInputV1['scope'];
  descriptor?: DatabaseDescriptorV1;
  place?: string;
}>;

export function readWorkbenchLaunchInput(
  context: Pick<RenderContext, 'launchInput' | 'launch' | 'surface'>,
  linkedDescriptor?: DatabaseDescriptorV1,
): WorkbenchLaunchInput | null {
  if (linkedDescriptor) {
    const target = linkedDescriptor.target;
    const scope: WorkbenchLaunchInput['scope'] = 'environment' in target
      ? { kind: 'environment', environment: target.environment }
      : target.kind === 'connection' ? { kind: 'catalog' }
        : target.kind === 'session_file' ? { kind: 'session' }
          : { kind: 'worktree', accountId: target.accountId, workspace: target.workspace,
              installationId: target.installationId, projectKey: target.projectKey };
    return { scope, descriptor: linkedDescriptor };
  }
  const input = context.launchInput ?? context.launch?.input;
  const target = context.surface.target;
  if (input === undefined && (target.kind === 'services' || target.kind === 'session' || target.kind === 'project')) {
    const project = target.kind === 'project' ? target : target.project;
    const { installationId } = target;
    const checkout = project?.checkout;
    const account = context.surface.accountScope;
    if (!checkout || !project || !installationId || !account) return null;
    const parsed = DatabaseTargetsListInputV1Schema.safeParse({ scope: {
      kind: 'worktree', accountId: account.accountId, installationId, projectKey: project.projectKey,
      workspace: { serverId: checkout.serverId, machineId: checkout.machineId, workspaceId: checkout.id, rootPath: checkout.rootPath },
    } });
    return parsed.success ? { scope: parsed.data.scope } : null;
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  // Launch input is host-delivered JSON; the P1 owner's own parsers admit the place and the database.
  const fields = input as Readonly<Record<string, unknown>>;
  const scope = DatabaseTargetsListInputV1Schema.safeParse({ scope: fields.scope });
  if (!scope.success) return null;
  const launch = { scope: scope.data.scope, ...(typeof fields.place === 'string' ? { place: fields.place } : {}) };
  if (fields.descriptor === undefined) return launch;
  const descriptor = DatabaseDescriptorV1Schema.safeParse(fields.descriptor);
  return descriptor.success ? { ...launch, descriptor: descriptor.data } : null;
}
