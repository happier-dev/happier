import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { isSafeWorkspaceFilePath } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { readReturnedSessionIdV1, type ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { buildTriageEntryPageV1 } from '@happier-dev/triage-protocol/v1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { HappierProvenanceChip } from '@happier-dev/plugin-ui/presentation';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { buildSessionExecutionRunRouteHref } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useCompactRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useReturnedRunName, useReturnedRunsRead } from '@/components/results/returnedRunName';
import { useWorkspaceFileOpener, type WorkspaceFileOpenTarget } from '@/components/workspaces/files/useWorkspaceFileOpener';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useAddressedProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { useAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { findWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useServerScopedMachineName, useSessionDisplayNameSource, useSessionReferenceTarget, useWorkspaceRefsSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';

import type { ArtifactProvenance as Provenance } from './artifactBrowserModel';

export const isSharedReader = (access: string | null | undefined) => Boolean(access && access !== 'owner');

/**
 * What to say about an artifact no producer recorded a source for: that someone shared it, or nothing when
 * it is simply the viewer's own (a word repeated on every row says nothing).
 */
export function readArtifactProvenanceFallback(artifact: Readonly<{ access?: string | null }>): string | null {
    return isSharedReader(artifact.access) ? t('artifacts.browser.provenance.sharedWithYou') : null;
}

/** The session and machine names a provenance names, from the store's narrow display projections. */
function useProvenanceNames(provenance: Provenance | null, returned: ArtifactReturnedV1 | null, serverId: string | null | undefined, reader: boolean): Readonly<{ sessionId: string | null; session: string; machine: string | null; runKnown: boolean; named: boolean }> {
    const sessionId = (provenance && 'sessionId' in provenance ? provenance.sessionId : null) ?? (returned ? readReturnedSessionIdV1(returned) ?? null : null);
    const source = useSessionDisplayNameSource(sessionId ?? '', serverId);
    const homeId = serverId ?? source?.serverId;
    const { deleted } = useSessionReferenceTarget(sessionId ?? '', homeId);
    // Somebody it was shared with can't tell a deleted conversation from one they may not see: neither is said, neither opens.
    const retired = deleted && !reader;
    const unknown = reader && (deleted || source === null);
    useSessionContentDemand(sessionId && homeId && !deleted ? [{ sessionId, serverId: homeId }] : [],
        { tag: 'artifacts.provenanceSession', hydrate: 'unsettled', contentDemand: 'list-display' });
    const isSessionVisible = useSessionRecordingVisibility();
    const identityVisible = sessionId === null || isSessionVisible({ sessionId, serverId: homeId });
    const run = useReturnedRunName(returned);
    const machine = useServerScopedMachineName(homeId, identityVisible ? provenance?.machineId : null, { loadHistorical: false });
    return {
        sessionId: deleted || unknown ? null : sessionId,
        // A Workflow's Run opens only for somebody whose Home lets them read it, as its name does.
        runKnown: run !== null,
        // An agent's work whose conversation isn't known: a list has nothing to say about it.
        named: retired || !identityVisible || run !== null || (source !== null && !unknown) || !returned || returned.by.kind === 'account',
        session: retired ? t('message.sessionReferenceUnavailable')
            : unknown && identityVisible && returned?.by.kind === 'account' ? t('artifacts.browser.provenance.sharedWithYou')
            : !identityVisible || (returned?.by.kind === 'account' && provenance === null && !source) ? t('message.provenanceSession')
            // An Automation's work is known by the Automation's name, not by the one conversation a step worked in.
            : run ?? (source && !unknown ? getSessionName(source)
            // What an agent gave back came from its work, not from the file it wrote.
            : returned ? t('artifacts.browser.provenance.agentWork')
                : t('artifacts.browser.provenance.fromFile', { name: provenance?.path.split(/[\\/]/).filter(Boolean).pop() ?? provenance?.path ?? '' })),
        machine,
    };
}

/**
 * Where the one the line names opens: its conversation, or an Automation's Run when its step had none.
 */
function makerRoute(returned: ArtifactReturnedV1 | null, { sessionId, runKnown }: Readonly<{ sessionId: string | null; runKnown: boolean }>,
    serverId: string | null | undefined): Readonly<{ href: string; run: boolean }> | null {
    if (sessionId !== null) return { href: buildScopedSessionRouteHref({ sessionId, serverId }), run: false };
    return returned?.by.kind === 'workflow_run' && runKnown ? { href: createWorkflowRunRoute(returned.by.id, serverId), run: true } : null;
}

/** A Run inside a Session, at the address stored with its result: the line names the Session that asked, not the Run. */
function runInSessionHref(returned: ArtifactReturnedV1 | null, sessionId: string | null, serverId: string | null | undefined): string | null {
    const by = returned?.by;
    return by?.kind === 'execution_run' && sessionId !== null && by.sessionId === sessionId
        ? buildSessionExecutionRunRouteHref({ sessionId, runId: by.id, serverId }) : null;
}

/**
 * Where an artifact came from: "session · machine". `line` sits under a card or row title;
 * `chip` heads the artifact view and opens the session it came from.
 */
export const ArtifactProvenanceLabel = React.memo(function ArtifactProvenanceLabel(props: Readonly<{
    provenance: Provenance | null;
    /** What to say when no producer recorded a source (an artifact someone wrote by hand). */
    fallback: string;
    /** Who gave it back, for an artifact that is a result: said while its Session's name isn't known. */
    returned?: ArtifactReturnedV1 | null;
    /** The viewer's access to the artifact. Only its owner is told that a conversation is gone. */
    access: string | null | undefined;
    /** When it was handed over, for a chip that closes an opened result with who made it, and when. */
    madeAt?: number;
    presentation: 'line' | 'chip';
    serverId?: string | null;
    testID?: string;
}>) {
    // A posted snapshot has no source file; it came from the conversation whose page it shows.
    if (props.provenance === null && props.returned?.by.kind !== 'account' && props.madeAt === undefined) return <ProvenanceText icon="user-circle" session={props.fallback} machine={null} presentation={props.presentation} testID={props.testID} />;
    return <SourcedProvenance provenance={props.provenance} returned={props.returned ?? null} reader={isSharedReader(props.access)} madeAt={props.madeAt} presentation={props.presentation} serverId={props.serverId} testID={props.testID} />;
});

/** How long ago it was handed over. It follows the clock by itself, so the line isn't drawn again for it. */
function MadeAge({ at }: Readonly<{ at: number }>) {
    return <>{useCompactRelativeTime(at)}</>;
}

function SourcedProvenance(props: Readonly<{ provenance: Provenance | null; returned: ArtifactReturnedV1 | null; reader: boolean; madeAt?: number; presentation: 'line' | 'chip'; serverId?: string | null; testID?: string }>) {
    // A list has read its Runs already; an opened result reads its own.
    const alone = React.useMemo(() => [{ returned: props.returned }], [props.returned]);
    useReturnedRunsRead(alone, props.presentation === 'chip');
    const names = useProvenanceNames(props.provenance, props.returned, props.serverId, props.reader);
    const opens = props.presentation === 'chip' ? makerRoute(props.returned, names, props.serverId) : null;
    const runHref = runInSessionHref(props.returned, names.sessionId, props.serverId);
    const router = useRouter();
    if (props.presentation === 'line' && !names.named) return null;
    // Nobody to name and nothing to open: a plain line, not a chip.
    if (!names.named && names.sessionId === null) return <Text variant="meta" style={stylesheet.quiet} testID={props.testID}>
        {names.session}{props.madeAt === undefined ? null : <>{' · '}<MadeAge at={props.madeAt} /></>}
    </Text>;
    const source = <ProvenanceText icon="chat-circle" session={names.session} machine={names.machine}
        presentation={props.presentation} chevron={opens !== null} testID={props.testID}
        {...(opens ? {
            accessibilityLabel: opens.run ? `${t('runs.openRun')}: ${names.session}` : t('artifacts.browser.provenance.openSession', { session: names.session }),
            onPress: () => router.push(opens.href as never),
        } : {})} />;
    return props.madeAt === undefined ? source : <>
        <Text variant="meta" style={stylesheet.quiet}>{t('sessionWork.allResults.madeBy')}</Text>
        {source}
        <Text variant="meta" style={stylesheet.quiet}><MadeAge at={props.madeAt} /></Text>
        {runHref === null ? null : <View><TextLinkButton testID="artifact:run" presentation="inline" size="meta" label={t('runs.openRun')}
            onPress={() => router.push(runHref as never)} /></View>}
    </>;
}

type ResultTask = Readonly<{ title: string; href: string }>;

/**
 * The Task an opened result was returned to, as the App's own list of Tasks has it now: the one that holds this version,
 * else the newest that holds the document. The Inbox uses the same list, so it is read once. Null without that list, and
 * for anyone whose list has no such Task.
 */
export function useResultTask(lifetime: ServerAccountScopeLifetime | null, artifactId: string, bodyVersion: number | undefined): ResultTask | null {
    const read = useAccountTaskInventory(bodyVersion === undefined ? null : lifetime);
    const inventory = 'inventory' in read ? read.inventory : null;
    return React.useMemo(() => {
        if (!inventory) return null;
        const holding = inventory.todos.filter(task => task.results?.some(result => result.artifactId === artifactId));
        const exact = holding.filter(task => task.results?.some(result => result.artifactId === artifactId && result.bodyVersion === bodyVersion));
        const [first, ...others] = exact.length > 0 ? exact : holding;
        if (!first) return null;
        const task = others.reduce((newest, other) => other.updatedAt > newest.updatedAt ? other : newest, first);
        const sharedOwner = task.ownerAccountId === inventory.scope.accountId ? undefined : task.ownerAccountId;
        return { title: task.title, href: buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1,
            ...internalTaskLocalRefV1(task.id, sharedOwner) })) };
    }, [artifactId, bodyVersion, inventory]);
}

/** Opens that Task, in the shape of the link to the conversation beside it. */
export function ResultTaskLink({ task }: Readonly<{ task: ResultTask }>) {
    const router = useRouter();
    return <ProvenanceText icon="check-square" session={task.title} machine={null} presentation="chip" chevron testID="artifact:task"
        accessibilityLabel={`${t('sessionWork.cameBack.toTask.openTask')}: ${task.title}`}
        onPress={() => router.push(task.href as never)} />;
}

const copyDateFormat: Intl.DateTimeFormatOptions = { dateStyle: 'medium' };

export type ArtifactFileProvenanceAddress = Readonly<{
    serverId: string | null;
    activeScope: ServerAccountScope | null;
    lifetime: ServerAccountScopeLifetime | null;
}>;

export function ArtifactFileProvenance(props: Readonly<{
    provenance: Provenance;
    createdAt: number;
    address: ArtifactFileProvenanceAddress;
    testID: string;
}>) {
    const { provenance, address } = props;
    const sourceScope = address.activeScope ?? address.lifetime?.scope;
    const { canOpen, open } = useWorkspaceFileOpener();
    const sessionId = 'sessionId' in provenance ? provenance.sessionId : null;
    const isSessionVisible = useSessionRecordingVisibility(sessionId !== null);
    const visible = sessionId === null || isSessionVisible({ sessionId, serverId: address.serverId });
    const session = useSessionMachineTarget(sourceScope && sessionId ? { ...sourceScope, sessionId } : null);
    const resolveProjectId = (refs: readonly WorkspaceRefV1[]) => sourceScope && 'rootPath' in provenance
        ? findWorkspaceRefByScope(refs, { serverId: sourceScope.serverId, machineId: provenance.machineId, rootPath: provenance.rootPath })?.id ?? null
        : null;
    const activeProjectId = useWorkspaceRefsSelector(refs => address.activeScope ? resolveProjectId(refs) : null);
    const { result } = useAddressedProjectCheckoutCensus(
        canOpen && 'rootPath' in provenance && !address.activeScope ? address.lifetime : null,
    );
    const projectId = result?.snapshot ? resolveProjectId(result.snapshot.workspaceRefs) : activeProjectId;
    let target: WorkspaceFileOpenTarget | null = null;
    if (sourceScope && canOpen && visible && isSafeWorkspaceFilePath(provenance.path)) {
        const { path, machineId } = provenance;
        const { serverId } = sourceScope;
        if ('rootPath' in provenance && projectId) {
            target = { kind: 'project', workspaceRefId: projectId, serverId, machineId, rootPath: provenance.rootPath, path };
        } else if (sessionId && session?.machineId === machineId) {
            target = { kind: 'session', serverId, sessionId, path };
        }
    }
    const label = visible ? t('artifacts.browser.provenance.copiedFromFile', {
        path: provenance.path,
        date: formatWithCachedDateTimeFormatter(props.createdAt, undefined, copyDateFormat),
    }) : t('message.provenanceSession');
    const openTarget = target;
    return <ProvenanceText icon="file-text" session={label} machine={null} presentation="chip" wrap
        chevron={openTarget !== null} testID={props.testID}
        onPress={openTarget ? () => { void open(openTarget); } : undefined} />;
}

/** The conversation something came from, by its name; nothing while that isn't known. */
export function ConversationProvenanceLine({ serverId, sessionId, testID }: Readonly<{ serverId: string; sessionId: string; testID?: string }>) {
    const name = useConversationName(serverId, sessionId);
    return name === null ? null : <ProvenanceText icon="chat-circle" session={name} machine={null} presentation="line" testID={testID} />;
}

function ProvenanceText(props: Readonly<{
    icon: 'chat-circle' | 'check-square' | 'file-text' | 'user-circle';
    session: string;
    machine: string | null;
    presentation: 'line' | 'chip';
    wrap?: boolean;
    chevron?: boolean;
    testID?: string;
    accessibilityLabel?: string;
    onPress?: () => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const chip = props.presentation === 'chip';
    if (chip) return <HappierProvenanceChip testID={props.onPress && props.testID ? `${props.testID}:open` : props.testID}
        label={[props.session, props.machine].filter(Boolean).join(' · ')}
        accessibilityLabel={props.accessibilityLabel} onPress={props.onPress} style={styles.chipPress}
        colors={{ foreground: theme.colors.text.primary, background: theme.colors.surface.elevated,
            focus: theme.colors.border.focus }}
        badgeStyle={[styles.chip, props.wrap ? styles.multilineChip : { paddingVertical: 0 }]}
        leading={<Icon name={props.icon} size={13} color={theme.colors.text.tertiary} />}
        trailing={props.chevron ? <Icon name="caret-right" size={11} color={theme.colors.text.tertiary} /> : undefined}
        labelContent={<View style={styles.row} testID={props.onPress ? props.testID : undefined}>
            <Text numberOfLines={props.wrap ? undefined : 1} style={[styles.session, styles.chipText]}>{props.session}</Text>
            {props.machine ? <Text numberOfLines={1} style={styles.machine}>{`· ${props.machine}`}</Text> : null}
        </View>} />;
    return (
        <View style={styles.row} testID={props.testID}>
            <Icon name={props.icon} size={12} color={theme.colors.text.tertiary} />
            <Text numberOfLines={1} style={styles.session}>{props.session}</Text>
            {props.machine ? <Text numberOfLines={1} style={styles.machine}>{`· ${props.machine}`}</Text> : null}
            {props.chevron ? <Icon name="caret-right" size={11} color={theme.colors.text.tertiary} /> : null}
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        minWidth: 0,
        maxWidth: '100%',
        flexShrink: 1,
    },
    chip: {
        alignSelf: 'flex-start',
        height: 26,
        paddingLeft: theme.space.s8,
        paddingRight: theme.space.s8,
        borderRadius: 13,
        backgroundColor: theme.colors.surface.elevated,
    },
    multilineChip: { height: 'auto', minHeight: 26, paddingVertical: theme.space.s4 },
    chipPress: {
        alignSelf: 'flex-start',
        borderRadius: 13,
    },
    session: {
        flexShrink: 1,
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    chipText: {
        color: theme.colors.text.primary,
    },
    quiet: { color: theme.colors.text.secondary },
    // Where there is no room for both, the computer's name gives way before the name of the work.
    machine: {
        flexShrink: 10,
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
}));
