import * as React from 'react';
import type { AccountDisplayProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { InternalTaskAccessOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type {
  HostPeopleDirectory,
  HostPeopleDirectoryRequest,
  HostPerson,
} from '@happier-dev/plugin-ui/hostApi';

import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import type {
  SessionAccessCandidateRowModel,
  SessionAccessGrantOperationModel,
} from '@/components/sessions/access/sessionAccessEditorTypes';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { shareRecipientReadinessLabels } from '@/components/sharing/shareRecipientReadinessLabels';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

const NO_OPERATIONS: Readonly<
  Record<string, SessionAccessGrantOperationModel>
> = Object.freeze({});
const NO_TEAMS = Object.freeze([]);
const ACCOUNT_ONLY = Object.freeze(['account'] as const);
const NO_ROWS: readonly SessionAccessCandidateRowModel[] = Object.freeze([]);

function person(
  principal: SessionAccessCandidateRowModel['principal'],
  profile: AccountDisplayProfileV1 | null | undefined,
): HostPerson | null {
  if (principal.ref.kind !== 'account') return null;
  return {
    accountId: principal.ref.accountId,
    name: principal.displayName,
    ...(profile && formatAccountDisplayName(profile) ? {} : { nameIsFallback: true as const }),
    ...(principal.secondaryLabel === undefined
      ? {}
      : { handle: principal.secondaryLabel }),
  };
}

const NO_NOTES: ReadonlyMap<string, string> = new Map();

/** Who the Task is shared with and can't open it, in the Share sheet's words. Read each time the picker opens. */
function useTaskReadinessNotes(
  scope: HostPeopleDirectoryRequest['scope'],
  task: HostPeopleDirectoryRequest['task'],
): ReadonlyMap<string, string> {
  const { serverId, accountId } = scope;
  const { taskId, ownerAccountId, opened = 0 } = task ?? {};
  const key = JSON.stringify([serverId, accountId, ownerAccountId, taskId]);
  const [read, setRead] = React.useState<Readonly<{ key: string; notes: ReadonlyMap<string, string> }> | null>(null);
  React.useEffect(() => {
    if (opened === 0 || taskId === undefined || ownerAccountId === undefined) return undefined;
    let shown = true;
    void createFrontDoorActionExecute()('tasks.internal.grants', { taskId, ownerAccountId },
      { surface: 'ui', serverId, expectedAccountId: accountId }).then((result) => {
      const access = result.ok ? InternalTaskAccessOutputSchema.safeParse(result.result) : null;
      if (!shown || !access?.success || access.data.status !== 'access') return;
      setRead({ key, notes: new Map(access.data.grants.flatMap(({ principal, readiness }) => {
        const note = principal.kind === 'account' ? shareRecipientReadinessLabels(readiness, false).join(' · ') : '';
        return principal.kind === 'account' && note ? [[principal.accountId, note] as const] : [];
      })) });
    }, () => {});
    return () => { shown = false; };
  }, [accountId, key, opened, ownerAccountId, serverId, taskId]);
  return read?.key === key ? read.notes : NO_NOTES;
}

/**
 * The plugin-ui people directory, bound to the collaboration directory the share sheet uses: the viewer first,
 * then the Accounts they may name (accepted friends and current Team co-members), as that owner pages them. The
 * picker supplies its active query and continues the matching page through the same directory.
 */
export function usePluginUiPeopleDirectory(
  request: HostPeopleDirectoryRequest,
): HostPeopleDirectory {
  const { enabled, task } = request;
  const query = request.query?.trim() ?? '';
  const { serverId, accountId } = request.scope;
  const scope = React.useMemo(
    () => ({ serverId, accountId }),
    [serverId, accountId],
  );
  const directory = useSessionAccessDirectory({
    scope,
    availability: 'available',
    contextTeams: NO_TEAMS,
    operations: NO_OPERATIONS,
    revision: 0,
    enabled,
    principalKinds: ACCOUNT_ONLY,
  });
  const viewerProfile = useShareViewerProfile(scope);
  const notes = useTaskReadinessNotes(scope, task);
  const resolve = directory.sections.find(
    (section) => section.kind === 'account',
  )?.resolveCandidates;
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!enabled || resolve === undefined) return;
    const controller = new AbortController();
    void resolve(query, controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [enabled, resolve, query, attempt]);
  const page = directory.accountSearchPage?.query === query ? directory.accountSearchPage : undefined;
  const rows = page?.rows ?? NO_ROWS;
  const status = !enabled ? 'idle' : page?.failed ? 'failed' : page ? 'ready' : 'loading';
  const retryAccounts = directory.retry;
  const loadMoreAccounts = directory.loadMore;
  const retry = React.useCallback(() => {
    retryAccounts('account');
    if (!page?.nextCursor) setAttempt((current) => current + 1);
  }, [page?.nextCursor, retryAccounts]);
  const loadMore = React.useCallback(() => loadMoreAccounts('account'), [loadMoreAccounts]);
  const continuationLabel = t(page?.loadingMore ? 'common.loading' : 'common.loadMore');
  const people = React.useMemo(() => {
    const viewer = person(presentSharePrincipal({
      ref: { kind: 'account', accountId },
      profile: viewerProfile,
      viewerProfile,
      viewerAccountId: accountId,
    }), viewerProfile)!;
    // The Home searches collaborators. Match the separately presented viewer by the same name-word and username prefixes.
    const search = query.toLowerCase();
    const name = viewer.name.toLowerCase();
    const username = viewerProfile?.username?.trim().toLowerCase();
    const showViewer = name.startsWith(search) || name.includes(` ${search}`)
      || username?.startsWith(search.replace(/^@/, '')) === true;
    return [
      ...(showViewer ? [viewer] : []),
      ...rows.flatMap((row) => {
        const profile = row.principalSummary?.kind === 'account' ? row.principalSummary : undefined;
        const candidate = person(row.principal, profile);
        return candidate === null || candidate.accountId === accountId
          ? []
          : [candidate];
      }),
    ].map((candidate): HostPerson => {
      const note = notes.get(candidate.accountId);
      return note === undefined ? candidate : { ...candidate, note };
    });
  }, [accountId, notes, query, rows, viewerProfile]);
  return React.useMemo(() => ({
    status,
    people,
    retry,
    searchable: true,
    ...(page?.nextCursor && !page.failed
      ? { continuation: { label: continuationLabel, loading: page.loadingMore === true, load: loadMore } }
      : {}),
  }), [continuationLabel, loadMore, page?.failed, page?.loadingMore, page?.nextCursor, people, retry, status]);
}
