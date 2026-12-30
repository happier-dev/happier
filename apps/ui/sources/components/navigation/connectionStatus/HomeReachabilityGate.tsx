import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { router } from 'expo-router';
import { resolveHref } from 'expo-router/build/link/href';

import { useAuth } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { Modal } from '@/modal';
import { keepAccountE2eeMaterial } from '@/sync/ops/account/accountE2eeMaterialCustody';
import { buildHomeRecoveryHref } from '@/components/settings/server/navigation/serverSettingsRouteParams';
import { useAppUpdateStatus } from '@/updates/useAppUpdateStatus';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveHomeNameOrHost, resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { presentPersonalHomeStartSheet } from '@/components/settings/server/localControl/presentPersonalHomeStartSheet';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileById,
    isServerProfilePersonalHomeBootstrapCompleted,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import {
    getAppliedActiveServerId,
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    retryActiveServerConnection,
    subscribeAppliedActiveServer,
    subscribeAppliedActiveServerRuntimeAvailability,
} from '@/sync/runtime/orchestration/connectionManager';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { HOME_IDENTITY_MISMATCH_AUTH_CODE } from '@/auth/flows/authenticationFailure';
import { storage } from '@/sync/domains/state/storage';
import { readUnappliedHomeEndpoint } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import type { HomeAdmissionSnapshot } from '@/sync/store/domains/realtime';
import { readSessionListHomeObservationForServerId } from '@/sync/domains/session/listing/sessionListHomeObservation';
import { selectSyncErrorForServer } from '@/sync/runtime/connectivity/syncErrorScope';
import { resolveServerScopedMachineInventoryKeys } from '@/sync/domains/machines/resolveServerScopedMachines';

import { resolveHomeAdmissionConnectionSummary, resolveHomeConnectionSummary, type HomeConnectionSummary } from './resolveHomeConnectionSummary';
import { isHomeEndpointRestarting, resolveConnectionHealth } from './resolveConnectionHealth';
import { HomeUnreachablePane } from './HomeUnreachablePane';
import { useHomeCertificateProblem } from './useHomeCertificateProblem';
import { resolveHomeAdmissionFailureCopy } from './homeAdmissionFailureCopy';
import { presentHomesChooserSheet } from '@/components/navigation/accountPopover/presentHomesChooserSheet';

function subscribeApplied(listener: () => void): () => void {
    return subscribeAppliedActiveServer(() => listener());
}

/** The Home whose health the connection summary reports: the applied one, else the requested one. */
const subscribeNoHome = () => () => {};
const readNoHome = () => null;
export function useReportedHomeServerId(enabled = true): string | null {
    const requestedServerId = useActiveServerSnapshot(enabled).serverId;
    const readAppliedServerId = enabled ? getAppliedActiveServerId : readNoHome;
    const appliedServerId = React.useSyncExternalStore(enabled ? subscribeApplied : subscribeNoHome, readAppliedServerId, readAppliedServerId);
    return appliedServerId || requestedServerId || null;
}

/** Whether the Home this device uses doesn't answer. A read that failed at a Home that answers (its list of computers) is no such cause. */
export function useActiveHomeUnavailable(): boolean {
    return React.useSyncExternalStore(subscribeAppliedHomeEndpoint,
        readAppliedHomeUnavailable, readAppliedHomeUnavailable);
}

/** A cause the endpoint names: another Home at the saved address, or its gateway refusing this device's certificate. */
function readAppliedHomeEndpointReason(): string | null {
    if (!isAppliedActiveServerRuntimeAvailable()) return readUnappliedHomeEndpoint(getAppliedActiveServerSnapshot()).reason;
    return storage.getState().endpointReason;
}

/** The applied transport's verdict, before the Home summary adds socket and inventory failures. */
function readAppliedHomeEndpointStatus() {
    if (!isAppliedActiveServerRuntimeAvailable()) return readUnappliedHomeEndpoint(getAppliedActiveServerSnapshot()).status;
    const { endpointStatus, endpointReason } = storage.getState();
    return isHomeEndpointRestarting(endpointStatus, endpointReason) ? 'connecting' : endpointStatus;
}

function subscribeAppliedHomeEndpoint(listener: () => void): () => void {
    const unsubscribe = storage.subscribe(listener, { homeAdmission: true, endpointStatus: true, endpointReason: true });
    const unsubscribeApplied = subscribeAppliedActiveServer(listener);
    const unsubscribeAvailability = subscribeAppliedActiveServerRuntimeAvailability(listener);
    return () => { unsubscribe(); unsubscribeApplied(); unsubscribeAvailability(); };
}

function readAppliedHomeUnavailable(): boolean {
    return readAppliedHomeEndpointStatus() === 'offline';
}

/** Whether the page already says this Home can't be reached: the applied Home, read once from the same verdict. */
export function readHomeShownUnavailable(serverId: string | null | undefined): boolean {
    if (!readAppliedHomeUnavailable()) return false;
    return !serverId || areServerProfileIdentifiersEquivalent(serverId, getAppliedActiveServerSnapshot().serverId);
}

/** The canonical connection summary of the applied Home, read without subscribing to its machines. */
function readAppliedHomeSummaryKind() {
    if (!isAppliedActiveServerRuntimeAvailable()) {
        return readUnappliedHomeEndpoint(getAppliedActiveServerSnapshot()).status === 'offline' ? 'unavailable' : 'reconnecting';
    }
    const state = storage.getState();
    const serverId = getAppliedActiveServerSnapshot().serverId;
    const syncError = selectSyncErrorForServer(state.syncError, serverId);
    const statuses = state.machineListStatusByServerId;
    const keys = resolveServerScopedMachineInventoryKeys({ serverId, machineListByServerId: statuses });
    const status = keys.map(key => statuses[key]).find(value => value !== undefined) ?? 'loading';
    // Machine counts refine connected-state labels but cannot make a Home
    // unavailable. Its list's error/sign-in state still enters the same classifier.
    const health = resolveConnectionHealth({ socketStatus: state.socketStatus,
        endpointStatus: state.endpointStatus, endpointReason: state.endpointReason,
        hasSyncError: Boolean(syncError), syncErrorKind: syncError?.kind,
        machineGroups: [{ machineCount: null, onlineCount: null, status }] });
    return resolveHomeConnectionSummary({ healthKind: health.kind }).kind;
}

function subscribeAppliedHomeSummary(listener: () => void): () => void {
    const unsubscribe = storage.subscribe(listener, {
        homeAdmission: true, syncError: true, machineListStatusByServerId: true, socketStatus: true, endpointStatus: true, endpointReason: true,
    });
    const unsubscribeApplied = subscribeAppliedActiveServer(listener);
    const unsubscribeAvailability = subscribeAppliedActiveServerRuntimeAvailability(listener);
    return () => { unsubscribe(); unsubscribeApplied(); unsubscribeAvailability(); };
}

/** Use the applied transport's verdict or a settled observation from the secondary Home's runtime. */
export function readScopedHomeEndpointStatus(serverId: string | null | undefined) {
    if (!serverId) return null;
    if (areServerProfileIdentifiersEquivalent(serverId, getAppliedActiveServerSnapshot().serverId)) {
        return readAppliedHomeEndpointStatus();
    }
    const observation = readSessionListHomeObservationForServerId(
        storage.getState().concurrentSessionListCacheByServerId, serverId,
    );
    if (observation?.phase === 'offline') return 'offline';
    if (observation?.phase === 'ready') return 'online';
    return null;
}

export function useScopedHomeEndpointStatus(serverId: string | null | undefined) {
    const read = React.useCallback(() => readScopedHomeEndpointStatus(serverId), [serverId]);
    const subscribe = React.useCallback((listener: () => void) => {
        if (!serverId) return subscribeNoHome();
        const unsubscribeApplied = subscribeAppliedHomeEndpoint(listener);
        const unsubscribeSecondary = storage.subscribe(listener, { concurrentSessionListCacheByServerId: true });
        return () => { unsubscribeApplied(); unsubscribeSecondary(); };
    }, [serverId]);
    return React.useSyncExternalStore(subscribe, read, read);
}

/** Why this saved Home's gateway turned this device's certificate away, while it is the Home in use. */
export function useScopedHomeCertificateProblem(profile: ServerProfile, lifetime: 'reason' | 'saved' = 'reason') {
    const read = () => areServerProfileIdentifiersEquivalent(profile.id, getAppliedActiveServerSnapshot().serverId)
        ? readAppliedHomeEndpointReason() : null;
    return useHomeCertificateProblem(profile, React.useSyncExternalStore(subscribeAppliedHomeSummary, read, read), retryHome, lifetime);
}

/**
 * Whether the Home this device uses is still being reached (its connection summary reads "reconnecting"):
 * right after sign-in, a restart or a network change. A read that fails in that gap has not settled
 * into a failure; it reads as loading and is read again once the Home answers or is declared unreachable.
 */
export function useSettlingHomeServerId(): string | null {
    // Until the connection manager has applied the Home, the connection health owner reads it as connecting too.
    const settling = React.useSyncExternalStore(subscribeAppliedHomeSummary,
        () => readAppliedHomeSummaryKind() === 'reconnecting', () => false);
    const reportedServerId = useReportedHomeServerId();
    return settling ? reportedServerId : null;
}

export function useActiveHomeSettling(homeServerId?: string): boolean {
    const settlingServerId = useSettlingHomeServerId();
    // Only the Home this device uses has a connection summary; another Home's reads settle on their own.
    return settlingServerId !== null && (homeServerId === undefined
        || areServerProfileIdentifiersEquivalent(homeServerId, settlingServerId));
}

function useReportedReadHomeServerId(homeServerIds: readonly string[]): string | null {
    const serverId = useReportedHomeServerId(homeServerIds.length > 0);
    return serverId !== null && homeServerIds.every((id) => areServerProfileIdentifiersEquivalent(id, serverId))
        ? serverId : null;
}

export function useReportedReadHomeEndpoint(homeServerIds: readonly string[]) {
    const serverId = useReportedReadHomeServerId(homeServerIds);
    const status = React.useSyncExternalStore(subscribeAppliedHomeEndpoint, readAppliedHomeEndpointStatus, readAppliedHomeEndpointStatus);
    return { serverId, status: serverId === null ? null : status };
}

/**
 * Whether a failed read that needed only these Homes is explained by the Home this device uses being
 * unreachable: every one of them is that Home, and its connection's verdict is that it doesn't
 * answer (the fact the page's "can't reach" banner shows). Such a read defers to
 * that one banner instead of reporting the same cause again.
 */
export function useFailureExplainedByUnreachableHome(homeServerIds: readonly string[]): boolean {
    // A closed or non-pending caller observes no health. Pending callers select only
    // the Home's unavailable bit, never its machine inventory or display details.
    const enabled = homeServerIds.length > 0;
    const readUnavailable = React.useCallback(() => enabled && readAppliedHomeUnavailable(), [enabled]);
    const subscribeUnavailable = React.useCallback((listener: () => void) => enabled ? subscribeAppliedHomeEndpoint(listener) : () => {}, [enabled]);
    const unavailable = React.useSyncExternalStore(subscribeUnavailable, readUnavailable, readUnavailable);
    const reportedServerId = useReportedReadHomeServerId(homeServerIds);
    return unavailable && reportedServerId !== null;
}

/**
 * Why an open Session's Home can't be used: no answer, a refused certificate or another Home at its address.
 * A message can find that out before the connection does (`reportUnanswered`): the same line says it then, until
 * the Home is back or the next message goes out.
 */
export function useSessionHomeUnusableNotice(serverId: string | null | undefined) {
    const reportedServerId = useReportedHomeServerId();
    const status = useScopedHomeEndpointStatus(serverId && areServerProfileIdentifiersEquivalent(serverId, reportedServerId) ? serverId : null);
    const [unanswered, setUnanswered] = React.useState(false);
    React.useEffect(() => {
        if (status === 'online' || status === null) setUnanswered(false);
    }, [serverId, status]);
    const notice = useHomeNotice(reportedServerId, status === 'offline' || unanswered, status);
    /** False when this device's connection is to another Home: that line and its Retry speak only for the Home in use. */
    const reportUnanswered = React.useCallback((next: boolean): boolean => {
        if (status === null) return false;
        setUnanswered(next);
        return true;
    }, [status]);
    return { notice, reportUnanswered };
}

/**
 * Why the Home this device uses can't be used, and how to recover: a refused certificate, another Home at its
 * address, or no answer. A list's notice and a Session's status line say the same words.
 */
function useHomeNotice(serverId: string | null, shown: boolean, status: ReturnType<typeof readAppliedHomeEndpointStatus> | null) {
    const endpointReason = React.useSyncExternalStore(subscribeAppliedHomeEndpoint,
        readAppliedHomeEndpointReason, readAppliedHomeEndpointReason);
    // Named in a sentence: the Home's name, else its host (never "This Home" mid-sentence, never a whole address).
    const profile = React.useMemo(() => serverId ? getServerProfileById(serverId) : null, [serverId]);
    const answeredAsOther = endpointReason === HOME_IDENTITY_MISMATCH_AUTH_CODE;
    const canRepair = status !== null && status !== 'online' && status !== 'auth_failed' && !answeredAsOther;
    const certificate = useHomeCertificateProblem(canRepair ? profile : null,
        canRepair && shown ? endpointReason : null, retryHome, 'home');
    if (!shown && !certificate?.hasTrialFailure) return null;
    const home = resolveHomeNameOrHost(profile);
    const retry = { label: t('common.retry'), testID: 'home-unreachable-retry', onPress: certificate?.retry ?? retryHome };
    return {
        profile, home, certificate, answeredAsOther, retry,
        line: certificate?.title
            ?? (answeredAsOther ? t('errors.homeIdentityMismatch', { home }) : t('sidebarFooter.homeUnreachableLine', { home })),
        action: certificate?.action ?? retry,
        secondaryAction: certificate?.action && certificate.retryAlongsideRepair ? retry : undefined,
    };
}

/**
 * Wraps a surface's quiet loading state (the home pane, the session list's skeleton rows). While the
 * Home is still being reached it shows that loading state; once its connection's verdict
 * is that the Home doesn't answer, it says so by name and
 * offers Retry instead of loading forever. A list or page can also keep this gate mounted beside
 * retained rows or waiting widgets (with no children), so the same Home fact and Retry stay visible:
 * the app's one offline line, one quiet state line with its Retry beside the sentence (a column states its
 * condition in one line, never a bordered strip; WAVE-ACCEPT-1117C). A page header's notice slot keeps the
 * inline freshness line, which carries when its kept content was read.
 */
export function HomeReachabilityGate(props: Readonly<{
    /** `pane`: a whole pane (glyph, title, one line, Retry). `line`: one quiet line in a list. */
    variant: 'pane' | 'line';
    children: React.ReactNode;
    /** For multi-Home lists, only report this Home when it is part of the visible query. */
    relevantServerIds?: readonly string[];
    onUnavailable?: () => void;
    /** `line` only: drawn inline in a page header's notice slot, with the time the kept content was read. */
    presentation?: 'inline';
    asOf?: number | null;
    /** Wrap a card-style line when it is visible. */
    wrapNotice?: (notice: React.ReactElement) => React.ReactElement;
}>) {
    const { onUnavailable, relevantServerIds } = props;
    // Name the Home whose health this reports: the applied one (during a switch the requested Home
    // is not yet the one the transport is talking to), as the footer's Home line does.
    const serverId = useReportedHomeServerId();
    const relevant = relevantServerIds === undefined
        || (serverId !== null && relevantServerIds.some((id) => areServerProfileIdentifiersEquivalent(id, serverId)));
    const status = React.useSyncExternalStore(subscribeAppliedHomeEndpoint,
        readAppliedHomeEndpointStatus, readAppliedHomeEndpointStatus);
    const shown = status === 'offline' && relevant;
    const notice = useHomeNotice(serverId, shown, relevant ? status : null);
    React.useLayoutEffect(() => {
        if (shown) onUnavailable?.();
    }, [onUnavailable, shown]);

    if (!notice) return <>{props.children}</>;
    const { home, line, certificate, answeredAsOther, retry, action, secondaryAction } = notice;
    if (props.variant === 'line' && props.presentation === 'inline') {
        return (
            <SurfaceFreshnessLine
                testID="home-unreachable"
                glyph="cloud-slash"
                reason={line}
                actions={secondaryAction ? [action, secondaryAction] : [action]}
                presentation="inline"
                {...(props.asOf !== undefined ? { asOf: props.asOf } : {})}
            />
        );
    }
    if (props.variant === 'line') {
        const card = (
            <SurfaceStateCard
                testID="home-unreachable"
                size="line"
                kind="unavailable"
                iconName="cloud-slash"
                title={line}
                {...(certificate ? { reason: certificate.body, lineLayout: 'notice' as const } : {})}
                action={action}
                secondaryAction={secondaryAction}
            />
        );
        return props.wrapNotice?.(card) ?? card;
    }
    return <HomeUnreachablePane home={home} onRetry={retry.onPress}
        {...(certificate ? { title: certificate.title, body: certificate.body, repair: certificate.action, retryAlongsideRepair: certificate.retryAlongsideRepair }
            : answeredAsOther ? { body: line } : { onStartHome: resolveStartHostedHome(notice.profile) })} />;
}

/** The requested Home's admission chooses what can mount before the Account opens. */
export function HomeStartupReachabilityGate({ stage, admission, returnTo, onUnavailable, children }: Readonly<{
    /** `refused`: a mounted native workspace keeps its navigator under the Home's answer. */
    stage: 'restoring' | 'prepaint' | 'refused' | 'settled';
    admission: HomeAdmissionSnapshot | null;
    returnTo: string;
    onUnavailable: () => void;
    children: React.ReactNode;
}>) {
    const summary = admission && stage !== 'settled' ? resolveHomeAdmissionConnectionSummary(admission.verdict) : null;
    const showRecovery = summary !== null;
    React.useLayoutEffect(() => {
        if (showRecovery) onUnavailable();
    }, [onUnavailable, showRecovery]);

    if (summary && admission) {
        const { serverId } = admission.target;
        const profile = getServerProfileById(serverId);
        const recovery = renderHomeAdmissionRecovery({
            admission, summary, returnTo,
            // Named inside the card's sentences ("Sign in again to use this Home").
            home: resolveHomeSentenceLabel(profile, serverId, serverId),
            unreachableHome: resolveHomeNameOrHost(profile),
            onStartHome: resolveStartHostedHome(profile),
        });
        return stage === 'refused' ? <>{null}{children}<View style={styles.refusedWindow}>{recovery}</View></> : recovery;
    }
    // Admission may already have succeeded while the first Sync loads its Account.
    // In that phase the applied Home's existing recovery pane owns a disconnect.
    if (stage === 'restoring') {
        return <View style={styles.restoringWindow}>
            <HomeReachabilityGate variant="pane" onUnavailable={onUnavailable}>{children}</HomeReachabilityGate>
        </View>;
    }
    return <>{null}{children}</>;
}

const styles = StyleSheet.create((theme) => ({
    restoringWindow: { flex: 1, justifyContent: 'center' },
    refusedWindow: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    recoveryWindow: { flex: 1, justifyContent: 'center', backgroundColor: theme.colors.background.canvas },
}));

function retryHome(): void {
    fireAndForget(retryActiveServerConnection(), { tag: 'HomeReachabilityGate.retry' });
}

/** The Home this computer hosts is started here; every other Home can only be asked again. */
function resolveStartHostedHome(profile: ServerProfile | null): (() => void) | undefined {
    if (!isServerProfilePersonalHomeBootstrapCompleted(profile)) return undefined;
    const homeLabel = resolveHomeNameOrHost(profile);
    return () => { presentPersonalHomeStartSheet({ homeLabel, onRunning: retryHome }); };
}

function renderHomeAdmissionRecovery(props: Readonly<{
    admission: HomeAdmissionSnapshot;
    summary: HomeConnectionSummary;
    returnTo: string;
    home: string;
    unreachableHome: string;
    onStartHome: (() => void) | undefined;
}>) {
    const { target, verdict } = props.admission;
    if (!('retryable' in verdict)) return null;
    const { updateGuide, ...copy } = resolveHomeAdmissionFailureCopy(verdict, { home: props.home, place: props.unreachableHome });
    // The card is the whole window, as the unreachable Home's page is: cached chrome painted before admission takes no
    // input, and beside a page-sized card it kept only the lower part of a phone (its sheets opened there, clipped).
    const presentInStartup = (card: React.ReactNode) => <View style={styles.recoveryWindow}>{card}</View>;
    const useAnother = { testID: 'home-unreachable-use-another',
        label: t('sidebarFooter.homeUnreachableUseAnother'), onPress: () => { presentHomesChooserSheet(); } };
    switch (verdict.kind) {
        case 'auth_failed': {
            if (verdict.code === 'account_mode_downgrade_unverified') {
                return presentInStartup(<HomeAccountNotEncryptedCard target={target} copy={copy} secondaryAction={useAnother} />);
            }
            return presentInStartup(<SurfaceStateCard kind="unavailable" size="page" testID="home-unreachable" {...copy}
                action={props.summary.action === 'restore' ? {
                    testID: 'home-admission-restore', label: t('server.homes.signIn'),
                    onPress: () => {
                        const recovery = buildHomeRecoveryHref({ profileRef: target.serverId, returnTo: props.returnTo });
                        // The cold web shell has not mounted its navigator. Enter the
                        // existing public Home recovery route in this document's tab.
                        const result = runGuardedNavigation(() => Platform.OS === 'web'
                            ? window.location.assign(resolveHref(recovery)) : router.push(recovery));
                        if (result !== true) fireAndForget(result, { tag: 'HomeAdmissionRecovery.restore' });
                    },
                } : undefined} />);
        }
        case 'update_required': {
            if (!updateGuide) return presentInStartup(<HomeAdmissionClientUpdateCard diagnosticCode={copy.diagnosticCode} />);
            return presentInStartup(<SurfaceStateCard kind="unavailable" size="page" testID="home-unreachable" {...copy}
                action={props.summary.action === 'update' ? updateGuide : undefined} />);
        }
        case 'offline':
        case 'unavailable':
        case 'transient':
            return <HomeUnreachablePane home={props.unreachableHome} presentation="screen" onRetry={retryHome}
                onStartHome={props.onStartHome}
                startup={{
                    diagnosticCode: copy.diagnosticCode,
                    diagnosticDetail: verdict.kind === 'unavailable' && verdict.carrier === 'iroh'
                        ? t('systemStatus.transport.irohCurrent') : undefined,
                }} />;
        case 'failed':
            return presentInStartup(<SurfaceStateCard kind="unavailable" size="page" testID="home-unreachable" {...copy}
                action={{ label: t('common.retry'), testID: 'home-unreachable-retry', onPress: retryHome }}
                secondaryAction={useAnother} />);
        case 'fail_closed':
        case 'refused':
            // Asking this Home again can't help; another Home can.
            return <HomeRefusedPane serverId={target.serverId} code={verdict.code} home={props.unreachableHome}
                refusal={presentInStartup(<SurfaceStateCard kind="unavailable" size="page" testID="home-unreachable" {...copy} action={useAnother} />)} />;
    }
}

/** A refused certificate can be replaced, here or in the browser, and the Home asked again; any other refusal stands. */
function HomeRefusedPane({ serverId, code, home, refusal }: Readonly<{
    serverId: string;
    code: string;
    home: string;
    refusal: React.ReactElement;
}>) {
    const certificate = useHomeCertificateProblem(getServerProfileById(serverId), code, retryHome);
    return certificate
        ? <HomeUnreachablePane home={home} presentation="screen" onRetry={retryHome}
            title={certificate.title} body={certificate.body} repair={certificate.action} retryAlongsideRepair={certificate.retryAlongsideRepair} />
        : refusal;
}

/** The person's own answer; the Home's report alone never moves this device's keys to history. */
function HomeAccountNotEncryptedCard({ target, copy, secondaryAction }: Readonly<{
    target: HomeAdmissionSnapshot['target'];
    copy: Pick<React.ComponentProps<typeof SurfaceStateCard>, 'title' | 'reason' | 'diagnosticCode'>;
    secondaryAction: React.ComponentProps<typeof SurfaceStateCard>['secondaryAction'];
}>) {
    const auth = useAuth();
    const keepKeys = async (): Promise<void> => {
        try {
            const credentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
            // Saving the credential reconnects its Home.
            const kept = credentials !== null && await keepAccountE2eeMaterial({
                credentials, captured: { target }, persistCredentials: auth.loginWithCredentials,
            });
            if (!kept) throw new Error('Account encryption key custody was not saved');
        } catch {
            await Modal.alertAsync(t('common.error'), t('settingsAccount.keepEncryptionKeyFailed'));
        }
    };
    return <SurfaceStateCard kind="warning" size="page" testID="home-unreachable" {...copy}
        action={{ testID: 'home-admission-keep-keys', label: t('settingsAccount.keepEncryptionKeyAction'), invitation: true, onPress: keepKeys }}
        secondaryAction={secondaryAction} />;
}

function HomeAdmissionClientUpdateCard({ diagnosticCode }: Readonly<{ diagnosticCode: string }>) {
    const update = useAppUpdateStatus();
    const available = update.model.item.action.kind === 'run';
    return <SurfaceStateCard kind="unavailable" size="page" testID="home-unreachable"
        title={t('updates.summary.required')} diagnosticCode={diagnosticCode}
        action={{
            testID: 'home-admission-update',
            label: available ? t('updates.action.update') : t('updates.action.checkNow'),
            onPress: () => {
                fireAndForget(available ? update.run() : update.checkNow(), { tag: 'HomeAdmissionRecovery.update' });
            },
        }} />;
}
