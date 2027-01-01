import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionAuthoringOpenResultV1Schema } from '@happier-dev/protocol/plugins/ui';

import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { ProjectsListModel } from './useProjectsListModel';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

const LazyProjectSourceDetail = retryableLazy(async () => ({
  default: (await import('./sources/ProjectSourceDetail')).ProjectSourceDetail,
}));

type SaveAsSourceHost = Pick<
  ProjectsListModel,
  | 'saveAsSource'
  | 'saveSourceCreation'
  | 'dismissSourceCreation'
  | 'sourceCreation'
  | 'teamName'
>;
type RowCreationHost = SaveAsSourceHost & Pick<ProjectsListModel, 'newSessionHere'>;
type SaveResult = Awaited<ReturnType<ProjectsListModel['saveSourceCreation']>>;

type SaveAsSourceModalProps = CustomModalInjectedProps &
  Readonly<{
    controller: ProjectsListModel['sourceCreation']['controller'];
    serverId: string;
    accountId: string;
    teamName: ProjectsListModel['teamName'];
    /** Settles the sheet with the checkout link result from the create acknowledgement. */
    settle: () => Promise<SaveResult>;
    discard: () => void;
  }>;

/**
 * "Save as a source" (lab p-projects TREE row menu): the existing new-Source editor, prefilled from
 * this checkout, in a sheet. Save creates the Source and links the checkout through the Source controller.
 * The sheet keeps edits made during creation visible. A refused link keeps the created Source and says so.
 */
function ProjectSaveAsSourceModal(props: SaveAsSourceModalProps) {
  const { controller, settle, discard, onClose } = props;
  const state = React.useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const homeName = resolveHomeDisplayLabel(
    getServerProfileById(props.serverId),
    props.serverId,
  );
  const finish = React.useCallback(() => {
    void settle().then((result) => {
      onClose();
      if (
        result.kind === 'provenance_not_saved' ||
        result.kind === 'unavailable'
      ) {
        Modal.alert(
          t('projects.identity.sourceSavedNotLinkedTitle'),
          t('projects.identity.sourceSavedNotLinkedBody'),
        );
      }
    });
  }, [onClose, settle]);
  return (
    <React.Suspense fallback={null}>
      <LazyProjectSourceDetail
        state={state}
        controller={controller}
        accountId={props.accountId}
        homeName={homeName}
        teamName={props.teamName}
        creating={state.current === null}
        onCreated={() => {
          if (!controller.getSnapshot().draft) finish();
        }}
        onDraftResolved={finish}
        onDiscardCreate={() => {
          discard();
          onClose();
        }}
        onOpen={() => {}}
        onOpenCheckout={() => {}}
        onDeleted={onClose}
      />
    </React.Suspense>
  );
}

/**
 * "Save as a source" for one checkout, wherever it is offered (the Projects row menu, a Project's Deployments
 * page without a source): the existing new-Source editor in a sheet, or one line that it could not open.
 */
export function useProjectSaveAsSource(host: SaveAsSourceHost) {
  const {
    saveAsSource,
    saveSourceCreation,
    dismissSourceCreation,
    sourceCreation,
    teamName,
  } = host;
  const accountScope = useActiveServerAccountScope();
  return React.useCallback(
    async (ref: WorkspaceRefV1) => {
      const result = await saveAsSource(ref);
      if (result.kind === 'editing') {
        Modal.show({
          component: ProjectSaveAsSourceModal,
          props: {
            controller: sourceCreation.controller,
            serverId: ref.serverId,
            accountId: accountScope?.accountId ?? '',
            teamName,
            settle: saveSourceCreation,
            discard: dismissSourceCreation,
          },
          chrome: {
            kind: 'card',
            header: 'none',
            material: 'solid',
            title: t('projects.identity.saveAsSource'),
            testID: 'projects-save-as-source',
            scrollHost: 'body',
            bodyScroll: 'none',
            dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.86, size: 'lg' },
            phonePresentation: 'sheet',
          },
          onRequestClose: dismissSourceCreation,
        });
        return;
      }
      if (
        result.kind === 'not_saved' ||
        result.kind === 'unavailable' ||
        result.kind === 'missing' ||
        result.kind === 'ambiguous' ||
        result.kind === 'invalid'
      ) {
        Modal.alert(t('projects.identity.saveAsSourceUnavailable'));
      }
    },
    [
      accountScope?.accountId,
      dismissSourceCreation,
      saveAsSource,
      saveSourceCreation,
      sourceCreation.controller,
      teamName,
    ],
  );
}

/**
 * The row menu's "New session here" and "Save as a source" for every Projects entrance, settled
 * visibly: the session opens or one line says it could not; Save as a source opens its editor.
 */
export function useProjectRowCreationActions(host: RowCreationHost) {
  const { newSessionHere } = host;
  const newSession = React.useCallback(
    async (ref: WorkspaceRefV1) => {
      const result = await newSessionHere(ref);
      if (!result.ok && (result.errorCode === 'action_account_scope_changed'
        // The person's own No opens nothing and needs no explanation.
        || isActionApprovalDeclinedErrorCode(result.errorCode))) return;
      if (result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) return;
      const outcome = result.ok ? SessionAuthoringOpenResultV1Schema.safeParse(result.result) : null;
      if (outcome?.success && (outcome.data.kind === 'opened' || outcome.data.kind === 'stale')) return;
      Modal.alert(t('projects.identity.newSessionUnavailable'));
    },
    [newSessionHere],
  );
  const saveSource = useProjectSaveAsSource(host);
  return { newSession, saveSource };
}
