import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { SvgXml } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';

import { inboxAccountCauseKey } from '@/activity/presentation/inboxAccountCauses';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { createAgentSettingsRoute, createCustomAcpAgentSettingsRoute } from '@/agents/catalog/agentSettingsRoutes';
import { resolveConnectedServiceBrandIconXml } from '@/agents/registry/resolveConnectedServiceBrandIconXml';
import {
    useProjectedConnectedServicesRegistry,
    useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useAgentCollection } from '@/components/settings/agents/collection/AgentCollectionList';
import { openAgentRowSignIn } from '@/components/settings/agents/collection/openAgentRowSignIn';
import { useAgentAdministrationCatalog } from '@/components/settings/agents/collection/useAgentAdministrationCatalog';
import { usePluginAdministrationSummary } from '@/components/settings/plugins/model/pluginAdministrationSummary';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { resolveConnectedServiceRegistryEntryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { presentConnectedAccountSignedOut } from '@/components/settings/connectedServices/account/connectedAccountCredentialStatusLabel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { describeConnectedAccountsNeedingSignIn, listConnectedAccountsNeedingSignIn, projectSignInFacts } from '@/sync/domains/connectedServices/connectedAccountsNeedingSignIn';
import { resolveConnectedAccountUiNegotiation } from '@/sync/domains/connectedServices/resolveConnectedAccountUiNegotiation';
import { useServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { normalizeCredentialScopeServerId } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';
import { describeUpdatesSettingsSubtitle } from '@/components/updates/describeUpdatesSummary';
import { UPDATES_ROUTE } from '@/components/updates/updatesRoute';
import { useSharedUpdatesSummary } from '@/updates/useUpdatesSummary';

import { useActiveHomeUnavailable, useReportedHomeServerId } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { useSessionGettingStartedGuidanceBaseModel } from '@/components/sessions/guidance/useSessionGettingStartedGuidanceBaseModel';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { retrySessionListQueryHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { summarizeMachinesNeedingAttention, useMachinesNeedingAttention, type MachinesNeedingAttentionSummary } from '@/components/machines/attention/useMachinesNeedingAttention';
import { machinePageHref, machinesIndexHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { beginMachinePageTabIntent } from '@/components/machines/page/machinePageIntent';

import type { HubSectionProps } from './hubSectionProps';
import { useHomeAttention, type HomeAttention } from '@/hooks/inbox/useHomeAttention';
import { HubQuestionRow, HubWayRow } from './HubQuestionRow';

const MARK_SIZE = 18;

export type AttentionItem = Readonly<{
    key: string;
    mark: React.ReactNode;
    title: string;
    actionLabel: string;
    onAction: (event?: unknown) => void;
}>;

/** A question draws its own row: its words, and its choices when one short one answers it. */
export type AttentionContent = Readonly<{ key: string; content: React.ReactNode }>;

/**
 * Home shows the Inbox's first question and says how many other items Needs you holds, the view Review opens;
 * unread Updates wait for nobody. While the Inbox is read for the first time the row names it without a number.
 */
function useInboxNeedingAttention({ question, way, otherCount: count, otherCountLoading }: HomeAttention, review: () => void): (AttentionItem | AttentionContent)[] {
    const { theme } = useUnistyles();
    const asks = question !== null || way !== null;
    const others = React.useMemo(() => count !== null && count > 0 ? [{
        key: 'inbox',
        mark: <Icon name="chat-circle" size={MARK_SIZE} color={theme.colors.text.secondary} />,
        title: otherCountLoading ? t('tabs.inbox') : asks ? t('inbox.work.question.more', { count }) : t('homeIndex.inboxWaiting', { count }),
        actionLabel: t('settingsOverview.review'),
        onAction: review,
    }] : [], [asks, count, otherCountLoading, review, theme.colors.text.secondary]);
    return question ? [{ key: 'question', content: <HubQuestionRow question={question} /> }, ...others]
        : way ? [{ key: 'way', content: <HubWayRow key={way.entry.artifact.id} way={way} /> }, ...others] : others;
}

/**
 * Agents on the Agents machine whose CLI reports it is signed out. It reads the last detection the
 * Agents pages made and never probes the machine itself: a sign-in probe can start the agent's CLI.
 */
function useAgentsNeedingSignIn(): AttentionItem[] {
    const router = useRouter();
    const { theme } = useUnistyles();
    const catalog = useAgentAdministrationCatalog({ loadProjection: false, targetRows: 'selected' });
    const { collection, machineAgents } = useAgentCollection(catalog, '', { detect: false });
    const machine = catalog.executionTarget?.machine ?? null;
    const serverId = catalog.executionTarget?.serverId ?? null;
    return React.useMemo(() => collection.onMachine
        .filter((row) => row.trouble)
        .map((row) => ({
            key: `agent:${row.key}`,
            mark: (
                <AgentCatalogIdentityIcon
                    entry={row.entry}
                    machineId={machine?.id ?? null}
                    serverId={serverId}
                    current={catalog.projectionCurrent}
                    color={theme.colors.text.secondary}
                    size={MARK_SIZE}
                />
            ),
            title: catalog.machineLabel
                ? t('settingsOverview.agentNeedsSignIn', { agent: row.entry.title, machine: catalog.machineLabel })
                : t('settingsOverview.agentNeedsSignInNoMachine', { agent: row.entry.title }),
            actionLabel: t('settingsOverview.signIn'),
            onAction: () => {
                if (openAgentRowSignIn(row, { machineAgents, machine, serverId })) return;
                router.push((row.definition ? createCustomAcpAgentSettingsRoute(row.definition.id) : createAgentSettingsRoute(row.entry)) as never);
            },
        })), [catalog.machineLabel, catalog.projectionCurrent, collection.onMachine, machine, machineAgents, router, serverId, theme.colors.text.secondary]);
}

/**
 * Connected accounts whose sign-in expired, from the Account profile the app already holds, each named so
 * two of a service can be told apart. Personal labels are only read while there is a row to name.
 */
function useConnectedAccountsNeedingSignIn() {
    const { theme } = useUnistyles();
    // The sign-in need, not the Profile: refresh flaps and quota fields move the Profile far more often.
    const selectFacts = React.useMemo(() => {
        const read = (state: ReturnType<typeof storage.getState>) => ({
            profile: projectSignInFacts(state.profile),
            scope: state.profileScope?.accountId === state.profile.id ? state.profileScope : null,
        });
        let facts: ReturnType<typeof read> | undefined;
        return (state: ReturnType<typeof storage.getState>) => {
            facts = retainDeep(facts, read(state));
            return facts;
        };
    }, []);
    const { profile, scope } = useStorage(selectFacts, { profileScope: true, profile: ['id', 'connectedServicesV2', 'connectedAccountsV4'] });
    const accountTransport = resolveConnectedAccountUiNegotiation(useServerFeaturesRuntimeSnapshot());
    const registry = useProjectedConnectedServicesRegistry();
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const needs = React.useMemo(() => listConnectedAccountsNeedingSignIn({
        profile,
        accountTransport,
        entries: registry.entries,
    }), [accountTransport, profile, registry.entries]);
    const labelsByKey = useConnectedMetadataCatalog(needs.length > 0 ? undefined : null, selectConnectedMetadataLabels);
    const { present: presentIdentity } = useConnectedAccountIdentityPrivacy();
    return React.useMemo(() => {
        const owner = scope ? { ...scope, serverId: normalizeCredentialScopeServerId(scope.serverId) || scope.serverId } : null;
        const inboxKeys = new Set<string>();
        const rows = describeConnectedAccountsNeedingSignIn({
            accounts: needs,
            profile,
            labelsByKey,
            presentIdentity,
            serviceTitle: (entry) => resolveConnectedServiceRegistryEntryDisplayName(entry, t, localizePluginText),
        }).map(({ need: account, service, account: accountName }): AttentionItem => {
            if (owner && account.accountId !== null) {
                inboxKeys.add(inboxAccountCauseKey(owner, buildQualifiedPluginContributionKey(account.service), account.accountId));
            }
            const signedOut = presentConnectedAccountSignedOut({ ref: account, authenticationModeId: account.authenticationModeId });
            const brandXml = resolveConnectedServiceBrandIconXml(account.entry.legacyServiceId, theme);
            return {
                key: `service:${account.key}`,
                mark: brandXml
                    ? <SvgXml xml={brandXml} width={MARK_SIZE} height={MARK_SIZE} />
                    : <Icon name="key" size={MARK_SIZE} color={theme.colors.text.secondary} />,
                title: joinHappierFacts(service, accountName, signedOut.state),
                actionLabel: signedOut.action,
                onAction: () => {
                    fireAndForget(presentConnectSheet({
                        service: account.service,
                        intent: account.accountId ? 'reconnect' : 'add',
                        ...(account.accountId ? { account: { service: account.service, accountId: account.accountId } } : {}),
                    }), { tag: 'HubAttentionSection.reconnect' });
                },
            };
        });
        return { rows, inboxKeys };
    }, [labelsByKey, localizePluginText, needs, presentIdentity, profile, scope, theme]);
}

/**
 * Updates that wait on the person (an update to take, one that did not finish, a restart), from the
 * shared Updates summary the app shell already computes — never a fetch of its own.
 */
function useUpdatesNeedingAttention(): AttentionItem[] {
    const router = useRouter();
    const { theme } = useUnistyles();
    const summary = useSharedUpdatesSummary();
    const needsPerson = summary.phase === 'available' || summary.phase === 'failed' || summary.phase === 'required' || summary.phase === 'ready';
    const title = needsPerson ? describeUpdatesSettingsSubtitle(summary) : null;
    return React.useMemo(() => (title ? [{
        key: 'updates',
        mark: <Icon name="download" size={MARK_SIZE} color={theme.colors.text.secondary} />,
        title,
        actionLabel: t('updates.action.openUpdates'),
        onAction: () => router.push(UPDATES_ROUTE),
    }] : []), [router, theme.colors.text.secondary, title]);
}

/** Plugin changes the Plugins machine last reported as waiting for a decision (cache only). */
function usePluginChangesAwaitingReview(): AttentionItem[] {
    const router = useRouter();
    const { theme } = useUnistyles();
    const { awaitingDecision } = usePluginAdministrationSummary();
    return React.useMemo(() => (awaitingDecision > 0 ? [{
        key: 'plugins:awaitingReview',
        mark: <Icon name="shield-check" size={MARK_SIZE} color={theme.colors.text.secondary} />,
        title: t('settingsOverview.pluginChangesAwaitingReview', { count: awaitingDecision }),
        actionLabel: t('settingsOverview.review'),
        onAction: () => router.push(SETTINGS_ROUTES.plugins as never),
    }] : []), [awaitingDecision, router, theme.colors.text.secondary]);
}

/**
 * Selected Homes that are not answering, from the getting-started model (the same per-Home
 * reachability fact the Homes status reads). The home never waits on them; it says so here. For the Home
 * in use its connection decides: a failed list of its computers doesn't make it unreachable.
 */
function useHomesNotAnswering(): AttentionItem[] {
    const { theme } = useUnistyles();
    // A Home that is not answering is reported from what is already known: this row waits for no inventory.
    const { unavailableServerIds } = useSessionGettingStartedGuidanceBaseModel(false);
    const homeInUse = useReportedHomeServerId();
    const homeInUseUnavailable = useActiveHomeUnavailable();
    return React.useMemo(() => unavailableServerIds.filter((serverId) => homeInUseUnavailable
        || !areServerProfileIdentifiersEquivalent(serverId, homeInUse)).map((serverId) => ({
        key: `home:${serverId}`,
        mark: <Icon name="cloud-slash" size={MARK_SIZE} color={theme.colors.text.secondary} />,
        title: t('sidebarFooter.homeUnreachableLine', {
            home: resolveHomeDisplayLabel(getServerProfileById(serverId), t('settingsAccount.thisHome')),
        }),
        actionLabel: t('common.retry'),
        onAction: () => fireAndForget(retrySessionListQueryHome(serverId), { tag: 'HubAttentionSection.retryHome' }),
    })), [homeInUse, homeInUseUnavailable, theme.colors.text.secondary, unavailableServerIds]);
}

/**
 * Machines that need you now (MPG-23), as one row like the Sessions above: one machine by its name and
 * reason with its action, several as a count that opens the list of machines — through the rail door.
 */
function useMachinesNeedingYou(summary: MachinesNeedingAttentionSummary | null, open: (target: MachinesNeedingAttentionSummary['machine']) => void): AttentionItem[] {
    const { theme } = useUnistyles();
    return React.useMemo(() => {
        if (!summary) return [];
        return [{
            key: 'machines',
            mark: <Icon name="desktop" size={MARK_SIZE} color={theme.colors.text.secondary} />,
            title: summary.title,
            actionLabel: summary.actionLabel,
            onAction: () => open(summary.machine),
        }];
    }, [summary, open, theme.colors.text.secondary]);
}

/** What setup can repair: what stops work (Homes not answering, sign-ins), then updates and plugin reviews. */
function useSetupNeedingAttention() {
    const homes = useHomesNotAnswering();
    const updates = useUpdatesNeedingAttention();
    const agents = useAgentsNeedingSignIn();
    const services = useConnectedAccountsNeedingSignIn();
    const plugins = usePluginChangesAwaitingReview();
    return { blocking: [...homes, ...agents, ...services.rows], waiting: [...updates, ...plugins], shownAccountCauseKeys: services.inboxKeys };
}

/**
 * Home's list: only what needs the person now, each with the action that resolves it: what stops work, then
 * the first question, then the rest. The section is absent when nothing does: a healthy setup is quiet.
 */
export const HubAttentionSection = React.memo(function HubAttentionSection(props: HubSectionProps) {
    const setup = useSetupNeedingAttention();
    const attention = useHomeAttention(true, setup.shownAccountCauseKeys);
    const machines = useMachinesNeedingAttention();
    const machine = React.useMemo(() => summarizeMachinesNeedingAttention(machines), [machines]);
    const router = useRouter();
    const review = React.useCallback(() => router.push('/inbox'), [router]);
    const openMachine = React.useCallback((target: MachinesNeedingAttentionSummary['machine']) => {
        if (!target) {
            router.push(machinesIndexHref('rail') as never);
            return;
        }
        beginMachinePageTabIntent({ machineId: target.machineId, serverId: target.serverId }, target.tab);
        router.push(machinePageHref({ door: 'rail', target: { machineId: target.machineId, serverId: target.serverId },
            ...(target.tab ? { tab: target.tab } : {}) }) as never);
    }, [router]);
    return <HubHomeAttentionView attention={attention} machine={machine} setup={setup} review={review} openMachine={openMachine} menu={props.menu} />;
});

export function HubHomeAttentionView(props: Readonly<{
    attention: HomeAttention;
    machine: MachinesNeedingAttentionSummary | null;
    setup?: Pick<ReturnType<typeof useSetupNeedingAttention>, 'blocking' | 'waiting'>;
    review: () => void;
    openMachine: (target: MachinesNeedingAttentionSummary['machine']) => void;
    menu?: React.ReactNode;
}>) {
    const inbox = useInboxNeedingAttention(props.attention, props.review);
    const machines = useMachinesNeedingYou(props.machine, props.openMachine);
    return <HubAttentionList items={[...machines, ...(props.setup?.blocking ?? []), ...inbox, ...(props.setup?.waiting ?? [])]} menu={props.menu} />;
}
/**
 * Settings › Overview's list: what setup can repair, on the same rows. What waits in the Inbox belongs to
 * Home and the Inbox, and the page's own Machines section already says which machines need the person.
 */
export const SettingsAttentionSection = React.memo(function SettingsAttentionSection(props: Readonly<{
    /** Without the rail (phones) the Settings pages lead: several needs fold into one row that opens them. */
    folded?: boolean;
}>) {
    const setup = useSetupNeedingAttention();
    return <HubAttentionList items={[...setup.blocking, ...setup.waiting]} folded={props.folded} />;
});


/** The needs-you rows as drawn, each with its action (the `/dev/home` fixture draws it too). Absent when empty. */
export function HubAttentionList(props: Readonly<{ items: readonly (AttentionItem | AttentionContent)[]; menu?: React.ReactNode; folded?: boolean }>) {
    const { items } = props;
    const { theme } = useUnistyles();
    if (items.length === 0) return null;
    const rows = items.map((item) => 'content' in item ? <React.Fragment key={item.key}>{item.content}</React.Fragment>
        : <HubAttentionRow key={item.key} item={item} />);
    // Folded, several needs are one row that says what they share and how many, opening them in place;
    // a single need is already one row, so it stands as itself.
    if (props.folded && items.length > 1) return (
        <ItemGroup density="compact">
            <CountedDisclosureItem
                testID="settings-overview-attention.folded"
                title={t('settingsOverview.attentionTitle')}
                count={items.length}
                icon={<Icon name="warning-circle" size={MARK_SIZE} color={theme.colors.text.secondary} />}
            >
                {rows}
            </CountedDisclosureItem>
        </ItemGroup>
    );
    return (
        // One line per thing that needs the person: the list shape, so the block stays short above the cards.
        <ItemGroup title={props.folded ? undefined : t('settingsOverview.attentionTitle')} action={props.menu} density="compact">
            {rows}
        </ItemGroup>
    );
}

function HubAttentionRow({ item }: Readonly<{ item: AttentionItem }>) {
    return (
        <Item
            testID={`settings-overview-attention.${item.key}`}
            title={item.title}
            // The mark shares the section's leading column (brand marks are identity; the
            // glyph marks are the same size), so it is a leading element, not a wrapped icon.
            leftElement={item.mark}
            showChevron={false}
            // On a phone the sentence keeps its line; the button goes below it.
            accessoryLayout="adaptive"
            rightElement={(
                <RoundButton
                    testID={`settings-overview-attention.${item.key}.action`}
                    size="small"
                    display="secondary"
                    title={item.actionLabel}
                    onPress={item.onAction}
                />
            )}
        />
    );
}
