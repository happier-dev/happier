import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { collectRoleTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { isActionApprovalDeclinedErrorCode,
  type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { showArtifactCopyDestinationSheet } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import { invalidateRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { Modal } from '@/modal';
import { roleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { roleActions } from '@/sync/ops/roles/roleActions';
import { t } from '@/text';

/** The id `roles.create` answers with, for opening the role it made. */
export function readCreatedRoleId(created: unknown): string | null {
  return created && typeof created === 'object' && 'roleId' in created && typeof created.roleId === 'string'
    ? created.roleId : null;
}

export async function reportRoleSaveResult(
  result: ActionExecuteResult,
  invalidateCatalog = true,
): Promise<boolean> {
  if (result.ok) {
    if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) return false;
    if (invalidateCatalog) invalidateRoleCatalog();
    return true;
  }
  if (isActionApprovalDeclinedErrorCode(result.errorCode)) return false;
  await Modal.alertAsync(t('roles.settings.saveFailed'), presentActionExecutionFailure(result, undefined, { transportTarget: 'home' }).reason);
  return false;
}

export function canCopyRole(entry: RoleCatalogEntry): boolean {
  return entry.source === 'user' || entry.source === 'shared';
}

export function showRoleCopyTo({ entry, scope, onCopied, anchor }: Readonly<{
  entry: RoleCatalogEntry;
  scope: ServerAccountScope;
  onCopied: (roleId: string) => void;
  anchor?: PopoverAnchor;
}>) {
  return showArtifactCopyDestinationSheet({ scope, copy: async (owner, action) => {
    const body = await prepareTeamArtifactDraft({
      body: { ...entry.originalRole, name: t('roles.settings.duplicateName', { name: roleDisplayName(entry.role) }) },
      owner, scope, collect: collectRoleTeamReferencesV1, parse: value => RoleArtifactV1Schema.parse(value),
      isCurrent: action.isCurrent, signal: action.getSignal(),
    });
    if (!body) return false;
    const result = await roleActions.create(body, action.execute, owner);
    if (!(await reportRoleSaveResult(result)) || !result.ok) return false;
    const id = readCreatedRoleId(result.result);
    if (id) onCopied(id);
    return true;
  } }, anchor);
}
