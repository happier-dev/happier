import { pluginActionIsInternalStep } from '@happier-dev/protocol/plugins/actions/internalStep';
import type { QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ResolvedActionDefinition } from '@/plugins/projection/registry/types';

/**
 * An internal step called by its Action. That Action already followed the person's settings, and no
 * list offers the step, so a choice saved for it can't be seen or undone. Through the API it is
 * started on its own and keeps them.
 */
export function isCalledAsInternalStep(definition: Pick<ResolvedActionDefinition, 'surfaces'>, surface: string): boolean {
  return surface === 'plugin' && pluginActionIsInternalStep(Object.entries(definition.surfaces)
    // The host adds `api` to every plugin Action; no plugin declares it.
    .flatMap(([declared, offered]) => offered === true && declared !== 'api' ? [declared] : []));
}

/** What the person saved, without what names this one step: the Account's settings, or a profile's. */
export function omitInternalStep<T extends Readonly<{
  actions?: Readonly<Record<string, unknown>>;
  approvalWaivedSurfaces?: Readonly<Record<string, unknown>>;
  scopedApprovalPreferences?: readonly Readonly<{ actionId: string }>[];
  profileActionDefaults?: readonly Readonly<{ readOnly?: boolean }>[];
}>>(saved: T, id: QualifiedPluginActionId): T {
  return {
    ...saved,
    ...(saved.actions ? { actions: omitKey(saved.actions, id) } : {}),
    ...(saved.approvalWaivedSurfaces ? { approvalWaivedSurfaces: omitKey(saved.approvalWaivedSurfaces, id) } : {}),
    ...(saved.scopedApprovalPreferences ? { scopedApprovalPreferences: saved.scopedApprovalPreferences.filter((row) => row.actionId !== id) } : {}),
    // A profile of selected Actions can't name the step. Read only still judges what the step does.
    ...(saved.profileActionDefaults ? { profileActionDefaults: saved.profileActionDefaults.filter((profile) => profile.readOnly) } : {}),
  };
}

function omitKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const { [key]: _omitted, ...rest } = record;
  return rest;
}
