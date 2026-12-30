import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { CollectionCellText } from '@happier-dev/plugin-ui';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';

import { resolveSessionListRowIdentityMetrics } from '@/components/sessions/shell/resolveSessionListDensityViewState';
import { SessionListIdentity } from '@/components/sessions/shell/SessionListIdentity';
import { resolveSessionSectionIcon } from '@/components/sessions/organization/sessionSectionIcons';
import { Icon } from '@/components/ui/icons/Icon';
import { SessionRowProgressChip } from '@/components/sessions/shell/row/SessionRowReportsChip';
import { useSessionRowActivityAge } from '@/components/sessions/shell/row/SessionRowActivityTime';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { sessionWorkStatusFactsFromStatus } from '@/components/work/status/sessionWorkStatusFacts';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { resolveAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { useSessionStatus } from '@/utils/sessions/sessionUtils';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { readSessionListDisplayModelId } from '@/components/sessions/shell/sessionListRowViewModels';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';

const IDENTITY = resolveSessionListRowIdentityMetrics({
  density: 'minimal',
  readableNativePhoneMinimal: false,
});
const NO_SUBSCRIPTION = {
  subscribeToSession: false,
  subscribeToTranscript: false,
} as const;

/** The row's work status, as the Session list row resolves it (the same facts, tone and words). */
function useSessionsLibraryWorkStatus(session: SessionListRenderableSession) {
  const awareness = useSessionStatus(session, NO_SUBSCRIPTION);
  return React.useMemo(
    () => ({
      connected: awareness.isConnected,
      status: resolveWorkStatusTone({
        kind: 'session',
        facts: sessionWorkStatusFactsFromStatus(session, awareness),
      }),
    }),
    [awareness, session],
  );
}

/**
 * Engine and model: the Agent by its catalog name (the one the row's mark and the Agent filter use), then the model the
 * Session runs, never the raw agent id.
 */
export function readSessionsLibraryEngine(session: SessionListRenderableSession): string | null {
  const agentId = readSessionRowPresentationAgentId(session);
  const engine = agentId ? resolveAgentCatalogTitle(agentId) : null;
  const model = readSessionListDisplayModelId(session);
  return engine && model ? `${engine} · ${model}` : engine ?? model;
}

/** The Agent mark the Session list row leads with. */
export function SessionsLibraryGlyph({
  session,
  serverId,
}: Readonly<{
  session: SessionListRenderableSession;
  serverId: string | null;
}>) {
  const { theme } = useUnistyles();
  const { connected } = useSessionsLibraryWorkStatus(session);
  return (
    <SessionListIdentity
      session={session}
      display="agentLogo"
      serverId={serverId}
      color={theme.colors.text.primary}
      avatarSize={IDENTITY.slotSize}
      agentLogoSize={IDENTITY.agentLogoSize}
      connected={connected}
    />
  );
}

/** A folder row's mark: the folder glyph the column's Folder rows draw (lab fFolders), in the row's glyph slot. */
export function SessionsLibraryFolderGlyph() {
  const { theme } = useUnistyles();
  return (
    <Icon
      name={resolveSessionSectionIcon(null, { folder: true })}
      size={HAPPIER_COLLECTION_LIST_METRICS.rowGlyph}
      color={theme.colors.text.tertiary}
    />
  );
}

/** Status: the row's mark while it works, needs you or failed, then its bucket's one label (Needs you, Working, Finished, Idle, Offline); Updated already says when. */
export function SessionsLibraryStatus(props: Readonly<{ session: SessionListRenderableSession } & (
  | { labelOnly: true }
  | { labelOnly?: false; testID: string }
)>) {
  const { status } = useSessionsLibraryWorkStatus(props.session);
  const label = <CollectionCellText>{describeWorkStatusBucket(status.bucket)}</CollectionCellText>;
  if (props.labelOnly === true) return label;
  return (
    <View style={styles.status}>
      <WorkStatusRowMark
        status={status}
        testIDSuffix={props.testID}
      />
      {label}
    </View>
  );
}

/**
 * A lead's status after its title, as the Session list row draws it: the awareness owner's done/total ring
 * (sub-sessions, task list or explicit count) and the amber count of the sub-sessions that need the person.
 */
export function SessionsLibraryLeadStatus({
  session,
  occurrenceId,
}: Readonly<{ session: SessionListRenderableSession; occurrenceId: string }>) {
  const status = useSessionStatus(session, NO_SUBSCRIPTION);
  return (
    <SessionRowProgressChip
      sessionId={session.id}
      occurrenceId={occurrenceId}
      progress={status.awareness.progress ?? null}
      runningWorkCount={status.awareness.runningWorkCount}
      reports={session.managedSessions}
    />
  );
}

/** The Machine's name as the Machine list shows it, else the host it reported. */
export function SessionsLibraryMachine({
  serverId,
  machineId,
  host,
}: Readonly<{
  serverId: string;
  machineId: string | undefined;
  host: string | undefined;
}>) {
  const presented = useLayoutPresentationActive();
  const names = useMachineDisplayNamesById(machineId ? [machineId] : NO_IDS, { serverId, presented });
  const name = (machineId ? names[machineId] : undefined) ?? host;
  return name ? <CollectionCellText>{name}</CollectionCellText> : null;
}
const NO_IDS: readonly string[] = [];

const NO_SCOPE = Object.freeze({ serverId: '', accountId: '' });

/**
 * Names the person who started a Session the viewer does not own, through the Account actor owner
 * (named, unnamed or former). Each visible cell demands one id from its Home's People read; the read
 * gathers the ids demanded together into one request per Home. "Someone else" stays only until an actor exists.
 */
export function SessionsLibraryStarterName({
  lifetime,
  accountId,
}: Readonly<{
  lifetime: ServerAccountScopeLifetime | null;
  accountId: string;
}>) {
  const presented = useLayoutPresentationActive();
  const accountIds = React.useMemo(() => [accountId], [accountId]);
  const people = useDiscussionParticipantProfiles({
    scope: lifetime?.scope ?? NO_SCOPE,
    roster: null,
    accountIds,
    enabled: presented && lifetime?.isCurrent() === true,
    accountLifetime: lifetime,
  });
  const actor = people.accounts.get(accountId);
  return (
    <CollectionCellText>
      {actor ? resolveAccountActorName(actor, false) : t('sessionsList.library.starter.other_account')}
    </CollectionCellText>
  );
}

/** Updated: the row's age on the Session list clock ("now", "2m"), as the column says it. */
export function SessionsLibraryAge({ at }: Readonly<{ at: number }>) {
  return (
    <CollectionCellText tabular>
      {useSessionRowActivityAge(at)}
    </CollectionCellText>
  );
}

const styles = StyleSheet.create((theme) => ({
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    minWidth: 0,
  },
}));
