import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierFieldBoxHeightScope, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { DeploymentPosthogProjectSelectionV1, DeploymentPosthogProjectV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';

import { useHomeAccountDisplayName } from '@/components/account/useHomeAccountProfiles';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import {
    deploymentPosthogService, readDeploymentPosthogAccounts, readDeploymentPosthogProjects,
    type DeploymentPosthogAccountOption, type DeploymentPosthogProjectOption,
} from './deploymentPosthogProjects';
import { useFirstConnection } from './useFirstConnection';

export type DeploymentPosthogReads = Readonly<{ accounts: typeof readDeploymentPosthogAccounts; projects: typeof readDeploymentPosthogProjects }>;
const HOME_READS: DeploymentPosthogReads = { accounts: readDeploymentPosthogAccounts, projects: readDeploymentPosthogProjects };

/** `undefined` leaves the saved project, `null` takes it away; an account without its project can't be saved yet. */
export type DeploymentPosthogProjectDraft = DeploymentPosthogProjectSelectionV1 | null | undefined | 'incomplete';

type Accounts = Readonly<{ status: 'idle' | 'loading' | 'unavailable' | 'ready'; options: readonly DeploymentPosthogAccountOption[] }>;
type Projects = Readonly<{ status: 'idle' | 'loading' | 'unavailable' | 'ready'; options: readonly DeploymentPosthogProjectOption[] }>;
const IDLE = { status: 'idle', options: [] } as const;
const ANOTHER_ID = 'connect-another';
const AGAIN_ID = 'try-again';
const FIELDS_PX = 228;
const PHONE_CONTROL_PX = 44;

const accountKey = ({ service, accountId }: QualifiedConnectedAccountRef) => JSON.stringify([service.pluginId, service.localId, accountId]);

/** One running read of a kind: a newer one, closing the sheet and a retired Account end it. */
function useOneRead(lifetime: ServerAccountScopeLifetime) {
    const running = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        const retirement = lifetime.onRetire(() => running.current?.abort());
        return () => { retirement.dispose(); running.current?.abort(); };
    }, [lifetime]);
    return React.useCallback(async <T,>(read: (signal: AbortSignal) => Promise<T>, settled: (value: T) => void) => {
        running.current?.abort();
        const request = new AbortController();
        running.current = request;
        try {
            const value = await read(request.signal);
            if (!request.signal.aborted) settled(value);
        } catch (error) {
            if (!request.signal.aborted) throw error;
        }
    }, []);
}

/** The PostHog project whose flags stand in this Environment's list: an account of the person, then one of its projects. */
export const DeploymentPosthogProjectCard = React.memo(function DeploymentPosthogProjectCard({ lifetime, environmentName, saved, draft, onChange, canManage, disabled, reads = HOME_READS }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    environmentName: string;
    saved: DeploymentPosthogProjectV1 | null;
    draft: DeploymentPosthogProjectDraft;
    onChange: (draft: DeploymentPosthogProjectDraft) => void;
    canManage: boolean;
    disabled: boolean;
    reads?: DeploymentPosthogReads;
}>) {
    const phone = useDeviceType() === 'phone';
    const mine = saved !== null && saved.chooserAccountId === lifetime.scope.accountId;
    const chooserName = useHomeAccountDisplayName(lifetime.scope.serverId, saved?.chooserAccountId ?? null);
    const [accounts, setAccounts] = React.useState<Accounts>(IDLE);
    const [projects, setProjects] = React.useState<Projects>(IDLE);
    const [account, setAccount] = React.useState<QualifiedConnectedAccountRef | null>(mine && canManage ? saved.account : null);
    const [openMenu, setOpenMenu] = React.useState<'account' | 'project' | null>(null);
    const readAccounts = useOneRead(lifetime);
    const readProjects = useOneRead(lifetime);

    const loadProjects = (from: QualifiedConnectedAccountRef, then: 'choose' | 'open') => {
        setProjects({ status: 'loading', options: [] });
        void readProjects((signal) => reads.projects(lifetime, from, signal), (result) => {
            if (result.status === 'idle') return setProjects(IDLE);
            if (result.status === 'unavailable') return setProjects({ status: 'unavailable', options: 'projects' in result ? result.projects : [] });
            setProjects({ status: 'ready', options: result.value.projects });
            if (then === 'open') setOpenMenu('project');
            else if (result.value.onlyProject) choose(result.value.onlyProject);
        });
    };
    const choose = ({ selection }: DeploymentPosthogProjectOption) => {
        const unchanged = mine && saved.origin === selection.origin && saved.projectId === selection.projectId
            && sameQualifiedConnectedAccountRef(saved.account, selection.account);
        onChange(unchanged ? undefined : selection);
    };
    const pickAccount = (picked: QualifiedConnectedAccountRef) => {
        setOpenMenu(null);
        if (account && sameQualifiedConnectedAccountRef(account, picked)) return;
        setAccount(picked);
        onChange('incomplete');
        loadProjects(picked, 'choose');
    };
    const loadAccounts = (then: 'names' | 'choose') => {
        setAccounts((was) => ({ ...was, status: 'loading' }));
        void readAccounts((signal) => reads.accounts(lifetime, signal), (result) => {
            if (result.status === 'unavailable') return setAccounts((was) => ({ ...was, status: 'unavailable' }));
            setAccounts({ status: 'ready', options: result.value });
            if (then !== 'choose' || result.value.length === 0) return;
            if (result.value.length === 1) pickAccount(result.value[0]!.account);
            else setOpenMenu('account');
        });
    };
    const connection = useFirstConnection(canManage ? lifetime : null, canManage ? deploymentPosthogService : null, (connected) => {
        pickAccount(connected);
        loadAccounts('names');
    });
    const named = account ? accounts.options.find((option) => sameQualifiedConnectedAccountRef(option.account, account)) : undefined;
    // The name of an account connected just now comes with the profile, a moment after the connection itself.
    const settling = connection.awaitingPublication;
    const loadNames = React.useEffectEvent(() => { if (account && !named) loadAccounts('names'); });
    React.useEffect(() => { if (!settling) loadNames(); }, [settling]);

    const missing = account === null && (connection.missing || (accounts.status === 'ready' && accounts.options.length === 0));
    // Somebody else's project stays in view until an account of one's own is chosen for it.
    const reading = !canManage || (saved !== null && !mine && draft === undefined && accounts.status !== 'unavailable'
        && !(accounts.status === 'ready' && accounts.options.length === 0) && openMenu === null);
    const project = typeof draft === 'object' && draft !== null ? draft : draft === undefined ? saved : null;
    const chosen = project !== null;
    const remove = () => {
        void readProjects(async () => null, () => {});
        setAccount(null);
        setProjects(IDLE);
        setOpenMenu(null);
        onChange(saved ? null : undefined);
    };
    const connect = () => { setOpenMenu(null); void connection.connect(); };

    const removable = canManage && (account !== null || (saved !== null && !mine && draft === undefined));
    const removeLink = removable ? <TextLinkButton testID="project-deployments.telemetry.posthog.remove" label={t('common.remove')} size="label"
        accessibilityLabel={`${t('common.remove')}: ${t('visitorVersions.posthogTitle')}`} disabled={disabled} onPress={remove} /> : null;
    const accountItems: readonly DropdownMenuItem[] = [
        ...accounts.options.map(({ account: option, displayName }) => ({ id: accountKey(option), testID: `project-deployments.telemetry.posthog.account.${option.accountId}`, title: displayName, icon: <MenuIcon name="user-circle" /> })),
        { id: ANOTHER_ID, title: t('visitorVersions.posthogConnectAnother'), icon: <MenuIcon name="plus" />, category: ANOTHER_ID },
    ];
    const projectItems: readonly DropdownMenuItem[] = [
        ...projects.options.map(({ id, name, organization }) => ({ id, testID: `project-deployments.telemetry.posthog.project.${id}`, title: name, subtitle: organization })),
        ...(projects.status === 'unavailable' ? [{ id: AGAIN_ID, title: t('visitorVersions.tryAgain'), subtitle: t('visitorVersions.posthogSomeMissing'), category: AGAIN_ID }] : []),
    ];

    const fields = reading ? (
        <View style={[styles.read, phone ? styles.readPhone : null]}>
            <Text testID="project-deployments.telemetry.posthog.project-name" variant="label" style={styles.title} numberOfLines={2}>{saved?.name ?? t('visitorVersions.posthogNone')}</Text>
            {saved && chooserName ? <Text variant="meta" style={styles.quiet} numberOfLines={1}>{t('visitorVersions.posthogChosenBy', { name: chooserName })}</Text> : null}
            {canManage ? <View style={styles.change}><RoundButton testID="project-deployments.telemetry.posthog.change" size="small" display="secondary" title={t('common.change')}
                accessibilityLabel={`${t('common.change')}: ${t('visitorVersions.posthogTitle')}`} loading={accounts.status === 'loading'} disabled={disabled}
                onPress={() => { if (connection.missing) connect(); else loadAccounts('choose'); }} /></View> : null}
        </View>
    ) : missing ? (
        <RoundButton testID="project-deployments.telemetry.posthog.connect" size={phone ? 'sheet' : 'normal'} display="secondary" title={t('visitorVersions.posthogConnect')} disabled={disabled} onPress={connect} />
    ) : (<>
        <Field testID="project-deployments.telemetry.posthog.account" label={t('visitorVersions.posthogAccount')} placeholder={t('common.choose')}
            value={account ? named?.displayName ?? (accounts.status === 'unavailable' || accounts.status === 'ready' && !settling ? 'PostHog' : null) : null}
            loading={accounts.status === 'loading' && !named || settling && !named} items={accountItems} selectedId={account && accountKey(account)} disabled={disabled}
            open={openMenu === 'account'} onOpenChange={(open) => {
                if (!open) return setOpenMenu(null);
                if (accounts.status === 'ready') {
                    if (account === null && accounts.options.length === 1) pickAccount(accounts.options[0]!.account);
                    else setOpenMenu('account');
                } else if (accounts.status !== 'loading') loadAccounts('choose');
            }}
            onSelect={(id) => {
                const option = accounts.options.find((candidate) => accountKey(candidate.account) === id);
                if (option) pickAccount(option.account);
                else connect();
            }} />
        {account === null ? accounts.status === 'unavailable'
            ? <Failure text={t('visitorVersions.posthogAccountsAway')} disabled={disabled} onRetry={() => loadAccounts('choose')} /> : null
        : projects.status === 'loading' ? (
            <View testID="project-deployments.telemetry.posthog.loading" role="status" accessibilityLiveRegion="polite" style={[styles.line, styles.loading, phone ? styles.linePhone : null]}>
                <ActivitySpinner size="small" />
                <Text variant="body" style={styles.quiet} numberOfLines={1}>{t('visitorVersions.posthogLoading')}</Text>
            </View>
        ) : projects.status === 'unavailable' && projects.options.length === 0
            ? <Failure text={t('visitorVersions.posthogSilent')} disabled={disabled} onRetry={() => loadProjects(account, draft === undefined ? 'open' : 'choose')} />
        : projects.status === 'ready' && projects.options.length === 0
            ? <View role="status" accessibilityLiveRegion="polite" style={[styles.line, phone ? styles.linePhone : null]}><Text variant="body" style={styles.quiet} numberOfLines={2}>{t('visitorVersions.posthogNoProjects')}</Text></View>
        : <Field testID="project-deployments.telemetry.posthog.project" label={t('visitorVersions.posthogTitle')} placeholder={t('visitorVersions.posthogChooseProject')}
            value={project?.name ?? null} items={projectItems} selectedId={project?.projectId ?? null} disabled={disabled}
            open={openMenu === 'project'} onOpenChange={(open) => {
                // The saved project is known by its name; PostHog is asked when another one is wanted.
                if (open && projects.status === 'idle') loadProjects(account, 'open');
                else setOpenMenu(open ? 'project' : null);
            }}
            onSelect={(id) => {
                setOpenMenu(null);
                const option = projects.options.find((candidate) => candidate.id === id);
                if (option) choose(option);
                else loadProjects(account, 'open');
            }} />}
    </>);

    // As high with "Choose…" as with both fields, so nothing below it moves while choosing.
    return (
        <ItemGroup header="none">
            <View testID="project-deployments.telemetry.posthog" style={[styles.card, phone ? styles.cardPhone : null, canManage ? { minHeight: phone ? 194 : 112 } : null]}>
                <View style={phone ? null : styles.words}>
                    <View style={styles.head}>
                        <Text variant="label" style={[styles.title, styles.grow]}>{t('visitorVersions.posthogTitle')}</Text>
                        {phone ? removeLink : null}
                    </View>
                    <Text variant="body" style={styles.quiet}>{missing && !reading ? t('visitorVersions.posthogNoAccount')
                        : chosen ? t('visitorVersions.posthogChosen') : t('visitorVersions.posthogNotChosen', { environment: environmentName })}</Text>
                    {phone || !removeLink ? null : <View style={styles.remove}>{removeLink}</View>}
                </View>
                <View style={phone ? styles.fieldsPhone : styles.fields}>
                    {phone ? <HappierFieldBoxHeightScope heightPx={PHONE_CONTROL_PX}>{fields}</HappierFieldBoxHeightScope> : fields}
                </View>
            </View>
        </ItemGroup>
    );
});

function MenuIcon({ name }: Readonly<{ name: 'user-circle' | 'plus' }>) {
    const { theme } = useUnistyles();
    return <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
}

function Failure({ text, disabled, onRetry }: Readonly<{ text: string; disabled: boolean; onRetry: () => void }>) {
    const phone = useDeviceType() === 'phone';
    return (
        <View testID="project-deployments.telemetry.posthog.failed" role="alert" accessibilityLiveRegion="polite" style={[styles.line, styles.failure, phone ? styles.linePhone : null]}>
            <Text variant="body" style={[styles.title, styles.failureText]} numberOfLines={2}>{text}</Text>
            <RoundButton testID="project-deployments.telemetry.posthog.retry" size="small" display="secondary" title={t('visitorVersions.tryAgain')} disabled={disabled} onPress={onRetry} />
        </View>
    );
}

function Field({ testID, label, value, placeholder, loading = false, items, selectedId, disabled, open, onOpenChange, onSelect }: Readonly<{
    testID: string;
    label: string;
    value: string | null;
    placeholder: string;
    loading?: boolean;
    items: readonly DropdownMenuItem[];
    selectedId: string | null;
    disabled: boolean;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSelect: (id: string) => void;
}>) {
    const { theme } = useUnistyles();
    const box = React.useRef<View | null>(null);
    return (
        <DropdownMenu testID={testID} open={open && !disabled} onOpenChange={onOpenChange} items={items} selectedId={selectedId} onSelect={onSelect}
            placement="bottom" matchTriggerWidth showCategoryTitles={false} separateCategories popoverPortalWebTarget="body" popoverAccessibilityLabel={label} fieldAnchorRef={box}
            solidOverlay overlayStyle={{ backgroundColor: theme.colors.edge.floatingFill }}
            trigger={({ open: shown, toggle }) => (
                <HappierPressable testID={`${testID}.trigger`} accessibilityRole="button" accessibilityLabel={`${label}: ${value ?? t('visitorVersions.posthogNone')}`}
                    expanded={shown} hasPopup="menu" disabled={disabled} onPress={toggle} style={styles.field}>
                    {renderDropdownItemTriggerRightElement({ detail: value, placeholder, open: shown, loading, fieldSpan: 'row', boxRef: box,
                        detailColor: theme.colors.text.primary, chevronColor: theme.colors.text.secondary, field: resolveFieldBoxColors(theme, 'idle') })}
                </HappierPressable>
            )} />
    );
}

const styles = StyleSheet.create((theme) => ({
    card: { flexDirection: 'row', gap: theme.space.s16, paddingVertical: 13, paddingHorizontal: theme.space.s16 },
    cardPhone: { flexDirection: 'column', gap: theme.space.s12, paddingHorizontal: theme.space.s14, paddingBottom: theme.space.s14 },
    words: { flex: 1, minWidth: 0 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    grow: { flex: 1 },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    remove: { flexGrow: 1, flexDirection: 'row', alignItems: 'flex-end', paddingTop: theme.space.s6 },
    fields: { width: FIELDS_PX, gap: theme.space.s8 },
    fieldsPhone: { gap: theme.space.s8 },
    field: { width: '100%', justifyContent: 'center' },
    line: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    linePhone: { minHeight: PHONE_CONTROL_PX },
    loading: { paddingLeft: theme.space.s12 },
    failure: { justifyContent: 'space-between' },
    failureText: { flexShrink: 1 },
    read: { alignItems: 'flex-end', gap: theme.space.s2 },
    readPhone: { alignItems: 'flex-start' },
    change: { paddingTop: theme.space.s8 },
}));
