import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { ShareSheet } from '@happier-dev/plugin-ui/components';
import type {
  ShareSheetActions,
  ShareSheetModel,
  ShareSheetPresentation,
} from '../shareSheetTypes';
import { useSharePrincipalNames } from '../sharePrincipalNames';
import { createTaskShareAdapter, readTaskShareNamedPeople, useTaskShareFactsDisclosure } from './taskShareAdapter';
import { presentTaskShareFailure } from './taskShareFailure';
import { useTaskShareController } from './useTaskShareController';

export type TaskShareSheetProps = Readonly<{
  taskId: string;
  ownerAccountId: string;
  scope?: ServerAccountScope;
  presentation?: ShareSheetPresentation;
  onRequestClose?: () => void;
  onAccessChanged?: () => void;
  /** A pane's measured height: the list scrolls within it. */
  maxHeight?: number;
  testID?: string;
}>;

const DEFAULT_TEST_ID = 'task-share-editor';

function ScopedTaskShareSheet(
  props: TaskShareSheetProps & Readonly<{ scope: ServerAccountScope }>,
): React.ReactElement {
  const controller = useTaskShareController({
    taskId: props.taskId,
    ownerAccountId: props.ownerAccountId,
    scope: props.scope,
    onAccessChanged: props.onAccessChanged,
  });
  const facts = useTaskShareFactsDisclosure();
  // The directory names other people; the viewer is already named in this sheet's own rows.
  const { names } = useSharePrincipalNames(
    controller.disclosure ? readTaskShareNamedPeople(controller.disclosure) : null, props.scope.serverId, controller.viewerName);
  const adapter = createTaskShareAdapter({
    disclosure: controller.disclosure,
    editTitle: controller.editTitle,
    names,
    facts,
    encrypted: controller.encrypted,
    readiness: controller.readiness,
    ...(controller.sendKeys ? { sendKeys: controller.sendKeys } : {}),
    sendingKeys: controller.sendingKeys,
    loading: controller.loading,
    ...(controller.issue ? { issue: controller.issue } : {}),
    ...(controller.notice ? { notice: controller.notice } : {}),
    readOnly:
      !controller.loading && !controller.issue && !controller.model.editable,
    retryContent: controller.retryContent,
  });
  return (
    <ShareSheet host={SHARE_SHEET_HOST}
      model={controller.model}
      actions={controller.actions}
      adapter={adapter}
      presentation={props.presentation ?? 'full'}
      onRequestClose={props.onRequestClose}
      testID={props.testID ?? DEFAULT_TEST_ID}
      {...(props.maxHeight === undefined ? {} : { maxHeight: props.maxHeight })}
    />
  );
}

const noop = () => {};
const UNSCOPED_ACTIONS: ShareSheetActions = {
  setQuery: noop,
  retryDirectory: noop,
  loadMore: noop,
  addPrincipal: noop,
  retryMutation: noop,
  setAccessLevel: noop,
  requestRemove: noop,
  confirmRemove: noop,
  cancelRemove: noop,
  explain: noop,
};
const UNSCOPED_MODEL: ShareSheetModel = {
  revision: 0,
  editable: false,
  stale: false,
  owner: null,
  grants: [],
  directory: { query: '', sections: [] },
};

/** Share one personal or shared Happier task: the one share sheet with the task adapter over the task grant Actions. */
export function TaskShareSheet(props: TaskShareSheetProps): React.ReactElement {
  const activeScope = useActiveServerAccountScope();
  const scope = props.scope ?? activeScope;
  if (scope)
    return (
      <ScopedTaskShareSheet
        key={`${scope.serverId}:${scope.accountId}:${props.ownerAccountId}:${props.taskId}`}
        {...props}
        scope={scope}
      />
    );
  const adapter = createTaskShareAdapter({
    disclosure: null,
    encrypted: false,
    readiness: new Map(),
    loading: false,
    readOnly: false,
    retryContent: noop,
    issue: presentTaskShareFailure('not_authenticated'),
  });
  return (
    <ShareSheet host={SHARE_SHEET_HOST}
      model={UNSCOPED_MODEL}
      actions={UNSCOPED_ACTIONS}
      adapter={adapter}
      presentation={props.presentation ?? 'full'}
      onRequestClose={props.onRequestClose}
      testID={props.testID ?? DEFAULT_TEST_ID}
    />
  );
}

