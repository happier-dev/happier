import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { EffectiveInputField } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderOptionsV1';
import { patchHappierActionInputPath } from '@happier-dev/plugin-ui/presentation';
import { router } from 'expo-router';

import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { usePromptLibraryCatalogSelection } from '@/sync/store/usePromptLibraryCatalog';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { createArtifactFolder } from './useArtifactBrowserTree';

const selectNothing = () => null;

/**
 * Presents a folder Action that did not settle: one waiting for approval offers its request, anything else is the
 * shared Artifact refusal. `openApproval` navigates in the caller's own route context.
 */
export async function presentArtifactFolderActionFailure(
  error: unknown,
  scope: AccountSettingsScope | null,
  openApproval: (href: string) => void,
): Promise<void> {
  const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(
    error instanceof HappyError ? error.details : null,
  );
  if (pending.success) {
    Modal.alert(t('connect.waitingForApproval'), undefined, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.open'),
        onPress: () => {
          if (scope)
            openApproval(
              buildApprovalHref(pending.data.artifactId, scope.serverId),
            );
        },
      },
    ]);
    return;
  }
  const [
    { alertActionFailure },
    { readArtifactActionFailure },
    { presentArtifactActionFailure },
  ] = await Promise.all([
    import('@/utils/errors/alertActionFailure'),
    import('./artifactActionsClient'),
    import('./artifactActionFailure'),
  ]);
  alertActionFailure(
    presentArtifactActionFailure(
      readArtifactActionFailure(error),
      t('artifacts.browser.folders.saveFailed'),
    ),
  );
}

/**
 * The "New folder…" step of an Action form's folder choice (`artifact.folders.available`): it asks for a name, makes
 * the folder through `artifact.folders.create` (or finds the one with that name), chooses it, and reads the folder
 * choices again. The folders row is observed only while such a field is shown, so creation writes at its revision.
 */
export function useArtifactFolderChoiceCreation(
  params: Readonly<{
    fields: readonly EffectiveInputField[];
    values: Readonly<Record<string, unknown>>;
    onPatch: (patch: Record<string, unknown>) => void;
    retry?: () => void;
    scope?: AccountSettingsScope | undefined;
  }>,
) {
  const enabled = params.fields.some(isArtifactFolderChoice);
  const activeScope = useAccountSettingsScope();
  const scope = params.scope ?? activeScope;
  usePromptLibraryCatalogSelection('folders', selectNothing, scope, {
    enabled,
    rowOnly: true,
  });
  return (field: EffectiveInputField) => {
    if (!enabled || !scope || !isArtifactFolderChoice(field)) return undefined;
    const create = async () => {
      const name = await Modal.prompt(
        t('artifacts.browser.folders.newFolder'),
        undefined,
        {
          placeholder: t('artifacts.browser.folders.namePlaceholder'),
          confirmText: t('artifacts.browser.folders.create'),
        },
      );
      if (!name?.trim()) return;
      try {
        const id = await createArtifactFolder(
          scope,
          createDefaultActionExecutor(),
          { id: randomUUID(), parentId: null, name },
        );
        params.onPatch(
          patchHappierActionInputPath(params.values, field.path, id),
        );
        params.retry?.();
      } catch (error) {
        await presentArtifactFolderActionFailure(error, scope, (href) =>
          router.push(href as never),
        );
      }
    };
    return {
      label: t('artifacts.browser.folders.newFolderEllipsis'),
      run: () => fireAndForget(create()),
    };
  };
}

function isArtifactFolderChoice(field: EffectiveInputField): boolean {
  return (
    field.widget === 'select' &&
    field.optionsSourceId === ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1
  );
}
