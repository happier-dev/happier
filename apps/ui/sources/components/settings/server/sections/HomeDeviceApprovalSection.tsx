import * as React from 'react';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildAuthenticatedAccountEntryHref } from '@/components/navigation/accountEntry/authenticatedAccountEntryRoute';
import { createHomeLoginRequesterFingerprintV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { Platform, StyleSheet, View } from 'react-native';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readHomeAccountDepartures } from '@/sync/runtime/orchestration/homeAccountChange';

import {
    decideHomeDeviceApproval,
    type HomeDeviceApprovalDecisionResult,
    type HomeDeviceApprovalDecision,
} from '@/auth/approval/homeDeviceApprovalClient';
import {
    formatEnrollmentExpiry,
    formatHomeEnrollmentTargetLabel,
} from '@/auth/pairing/pairingPresentation';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { Text } from '@/components/ui/text/Text';
import {
    buildHomeConnectionDescriptorForProfile,
    resolveServerProfileScopeId,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import {
    cancelPendingDirectoryHomeEnrollment,
    getPendingDirectoryHomeEnrollment,
    resumePendingDirectoryHomeEnrollment,
    subscribePendingDirectoryHomeEnrollment,
} from '@/sync/ops/accountDirectory/enrollDirectoryHome';
import type { AccountPostAuthInput, AccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';
import { AccountServiceContinuation } from '@/components/account/auth/AccountServiceContinuation';
import { describeAccountPostAuthResultReason } from '@/components/account/auth/accountServiceFailurePresentation';
import { AccountServiceHomeAuthenticationAdapter } from '@/components/account/auth/AccountServiceHomeAuthenticationAdapter';
import { AUTHENTICATED_ACCOUNT_ENTRY_ROUTE } from '@/components/navigation/accountEntry/authenticatedAccountEntryRoute';
import { t } from '@/text';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import { resolveHomeDisplayLabel, resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';

import {
    ApprovalProjectionContext,
    HomeDeviceApprovalProjectionProvider,
    withHomeApprovalTarget,
    type ApprovalProjection,
    type ApprovalReadFailure,
    type PendingApproval,
} from './homeDeviceApprovalProjection';

type LoadState =
    | Readonly<{ kind: 'loading'; items: readonly PendingApproval[] }>
    | Readonly<{ kind: 'ready'; items: readonly PendingApproval[] }>
    | Readonly<{
        kind: 'error';
        items: readonly PendingApproval[];
        reason: string | null;
        /** The Homes that did not answer, when that is the whole failure (not an error they returned). */
        unreachableServerIds: readonly string[];
    }>;

type StatusAnnouncement = Readonly<{
    revision: number;
    text: string;
}>;

type ApprovalDecisionFailure = Extract<HomeDeviceApprovalDecisionResult, { ok: false }>;

function homeLabel(home: ServerProfile): string {
    return resolveHomeDisplayLabel(home, home.id);
}

function describeApprovalDecisionFailure(failure: ApprovalDecisionFailure, home: ServerProfile): string | null {
    if (failure.reason === 'unauthorized') {
        return failure.status === 401
            ? t('server.homes.signInAgainTitle', { name: resolveHomeSentenceLabel(home, home.id) })
            : t('errors.permissionDenied');
    }
    if (failure.reason === 'not_found') return t('common.unavailable');
    return null;
}

/** The Home itself was never asked: it didn't answer, or this device's certificate was the cause. */
function neverAnswered({ result }: ApprovalReadFailure): boolean {
    return !result.ok && (result.status === 0 || result.certificateFailure !== undefined);
}

/** Why the list could not load, naming the Homes that failed: a certificate cause, else unreachable ones, else erroring ones. */
function describeApprovalLoadFailure(
    failures: readonly ApprovalReadFailure[],
): string | null {
    const certificates = failures.flatMap(({ home, result }) => {
        const copy = !result.ok && result.certificateFailure ? describeHomeCertificateFailure(result.certificateFailure.code) : null;
        return copy ? [`${homeLabel(home)}: ${copy.title}`] : [];
    });
    if (certificates.length > 0) return certificates.join(', ');
    const unreachable = failures.filter(({ result }) => !result.ok && result.status === 0).map(({ home }) => homeLabel(home));
    if (unreachable.length > 0) return t('homeDeviceApproval.loadErrorUnreachable', { homes: unreachable.join(', ') });
    const failing = failures.map(({ home }) => homeLabel(home));
    return failing.length > 0 ? t('homeDeviceApproval.loadErrorFailed', { homes: failing.join(', ') }) : null;
}

function describeApprovalItems(items: readonly PendingApproval[]): string {
    return items.length === 0
        ? t('inbox.emptyDescription')
        : `${t('homeDeviceApproval.title')}: ${items.map(({ home }) => homeLabel(home)).join(', ')}`;
}

/**
 * Reads a resumed enrollment result with the continuation card's own reason, so
 * the announcement and the card this section renders never disagree.
 */
function pendingEnrollmentResultAnnouncement(
    homeName: string,
    result: AccountPostAuthResult | null | void,
): string {
    const prefix = `${homeName}. `;
    if (!result || result.kind === 'stopped') return `${prefix}${t('homeDeviceApproval.stopWaiting')}`;
    // This section's continuation offers direct Home sign-in (onOpenHomeAuthentication).
    return `${prefix}${describeAccountPostAuthResultReason(result, { signInToHome: true, homeName })}`;
}

const styles = StyleSheet.create({
    requesterFingerprint: {
        fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
    },
    requesterDetails: {
        paddingHorizontal: 16,
        paddingVertical: 8,
        gap: 4,
    },
});

export function HomeDeviceApprovalSection({ homes }: Readonly<{ homes: readonly ServerProfile[] }>) {
    const projection = React.useContext(ApprovalProjectionContext);
    return projection
        ? <HomeDeviceApprovalSectionContent homes={homes} projection={projection} />
        : <HomeDeviceApprovalProjectionProvider homes={homes}><StandaloneApprovalSection homes={homes} /></HomeDeviceApprovalProjectionProvider>;
}

function StandaloneApprovalSection({ homes }: Readonly<{ homes: readonly ServerProfile[] }>) {
    return <HomeDeviceApprovalSectionContent homes={homes} projection={React.useContext(ApprovalProjectionContext)!} />;
}

function HomeDeviceApprovalSectionContent({ homes, projection }: Readonly<{
    homes: readonly ServerProfile[];
    projection: ApprovalProjection;
}>) {
    const router = useRouter();
    const invokingPath = usePathname();
    const { observations, register } = projection;
    const presented = useLayoutPresentationActive();
    React.useLayoutEffect(() => presented ? register(homes) : undefined, [homes, presented, register]);
    const selected = React.useMemo(() => homes.map((home) => {
        const observation = observations.get(resolveServerProfileScopeId(home));
        return observation?.home === home ? observation : undefined;
    }), [homes, observations]);
    const state = React.useMemo<LoadState>(() => {
        const items = selected.flatMap((observation) => observation?.items ?? []);
        if (selected.some((observation) => !observation || observation.kind === 'loading')) return { kind: 'loading', items };
        const errors = selected.filter((observation) => observation?.kind === 'error');
        if (errors.length === 0) return { kind: 'ready', items };
        const failures = errors.flatMap((observation) => observation?.failure ? [observation.failure] : []);
        return {
            kind: 'error', items, reason: describeApprovalLoadFailure(failures),
            unreachableServerIds: failures.length === errors.length && failures.every(neverAnswered)
                ? failures.map(({ home }) => resolveServerProfileScopeId(home)) : [],
        };
    }, [selected]);
    const load = React.useCallback(async () => {
        await Promise.all(selected.map((observation) => observation?.load()));
    }, [selected]);
    const [busyKeys, setBusyKeys] = React.useState<readonly string[]>([]);
    const [decisionFailures, setDecisionFailures] = React.useState<ReadonlyMap<string, ApprovalDecisionFailure>>(() => new Map());
    const [expandedRequestKeys, setExpandedRequestKeys] = React.useState<readonly string[]>([]);
    const [continuation, setContinuation] = React.useState<Readonly<{ input: AccountPostAuthInput; result: AccountPostAuthResult }> | null>(null);
    const [homeAuthentication, setHomeAuthentication] = React.useState<Readonly<{
        input: AccountPostAuthInput; previous: AccountPostAuthResult; homeServerIdentityId: string;
    }> | null>(null);
    const [announcement, setAnnouncement] = React.useState<StatusAnnouncement>({
        revision: 0,
        text: t('common.loading'),
    });
    const mountedRef = React.useRef(false);
    const pendingEnrollment = React.useSyncExternalStore(
        subscribePendingDirectoryHomeEnrollment,
        getPendingDirectoryHomeEnrollment,
        getPendingDirectoryHomeEnrollment,
    );
    const publishAnnouncement = React.useCallback((text: string) => {
        if (!mountedRef.current) return;
        setAnnouncement((current) => ({ revision: current.revision + 1, text }));
    }, []);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const lastAnnouncement = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (state.kind === 'loading') return;
        const text = state.kind === 'error' ? t('homeDeviceApproval.loadError') : describeApprovalItems(state.items);
        if (text === lastAnnouncement.current) return;
        lastAnnouncement.current = text;
        publishAnnouncement(text);
    }, [publishAnnouncement, state]);

    const decide = React.useCallback(async (item: PendingApproval, decision: HomeDeviceApprovalDecision) => {
        const serverId = resolveServerProfileScopeId(item.home);
        const observation = observations.get(serverId);
        const isCurrent = () => readHomeAccountDepartures(serverId) === item.accountDepartures;
        if (!isCurrent()) return;
        const key = `${item.home.id}:${item.approval.approvalId}`;
        setBusyKeys((current) => current.includes(key) ? current : [...current, key]);
        setDecisionFailures((current) => {
            if (!current.has(key)) return current;
            const next = new Map(current);
            next.delete(key);
            return next;
        });
        const unavailable = { ok: false, reason: 'request_failed', status: 0 } as const;
        let result: Awaited<ReturnType<typeof decideHomeDeviceApproval>>;
        try {
            result = await withHomeApprovalTarget(
                item.home,
                unavailable,
                (target) => isCurrent() ? decideHomeDeviceApproval(target, item.approval.approvalId, decision) : Promise.resolve(unavailable),
            );
        } catch {
            result = unavailable;
        } finally {
            setBusyKeys((current) => current.filter((candidate) => candidate !== key));
        }
        if (!isCurrent()) return;
        if (!result.ok) {
            if (result.reason === 'already_decided') {
                await observation?.load();
                return;
            }
            const failure = result;
            setDecisionFailures((current) => new Map(current).set(key, failure));
            const reason = describeApprovalDecisionFailure(failure, item.home);
            publishAnnouncement(reason ?? `${t('homeDeviceApproval.decisionError')}: ${homeLabel(item.home)}`);
            return;
        }
        setExpandedRequestKeys((current) => current.filter((candidate) => candidate !== key));
        if (state.kind === 'ready') {
            lastAnnouncement.current = describeApprovalItems(state.items.filter((candidate) => (
                candidate.home !== item.home || candidate.approval.approvalId !== item.approval.approvalId
            )));
        }
        observation?.remove(item.approval.approvalId);
        publishAnnouncement(`${decision === 'approve' ? t('homeDeviceApproval.approved') : t('homeDeviceApproval.rejected')}: ${homeLabel(item.home)}`);
    }, [observations, publishAnnouncement, state]);

    const runPendingEnrollmentOperation = React.useCallback(async (
        homeName: string,
        operationKind: 'resume' | 'cancel',
        operation: () => Promise<AccountPostAuthResult | null | void>,
    ) => {
        const pendingKey = 'pending-enrollment';
        setBusyKeys((current) => current.includes(pendingKey) ? current : [...current, pendingKey]);
        try {
            const pending = getPendingDirectoryHomeEnrollment();
            const result = await operation();
            if (mountedRef.current && pending && result && operationKind === 'resume') setContinuation({ input: pending.input, result });
            if (operationKind === 'cancel') setContinuation(null);
            publishAnnouncement(
                operationKind === 'cancel'
                    ? `${homeName}. ${t('homeDeviceApproval.stopWaiting')}`
                    : pendingEnrollmentResultAnnouncement(homeName, result),
            );
        } catch {
            publishAnnouncement(`${homeName}. ${t('errors.operationFailed')}. ${t('common.retry')}`);
        } finally {
            setBusyKeys((current) => current.filter((key) => key !== pendingKey));
        }
    }, [publishAnnouncement]);
    const pendingEnrollmentHome = pendingEnrollment
        ? homes.find((candidate) => (
            candidate.serverIdentityId === pendingEnrollment.homeServerIdentityId
            || (candidate.legacyServerIds ?? []).includes(pendingEnrollment.homeServerIdentityId)
        )) ?? null
        : null;
    const pendingEnrollmentName = pendingEnrollmentHome?.name
        ?? pendingEnrollment?.homeServerIdentityId
        ?? '';
    const pendingEnrollmentDescriptor = pendingEnrollmentHome
        ? buildHomeConnectionDescriptorForProfile(pendingEnrollmentHome)
        : null;
    const pendingEnrollmentTarget = pendingEnrollmentDescriptor
        ? formatHomeEnrollmentTargetLabel(pendingEnrollmentDescriptor)
        : null;
    const pendingEnrollmentExpiry = pendingEnrollment?.kind === 'approval_required'
        ? formatEnrollmentExpiry(pendingEnrollment.expiresAtMs)
        : '';
    const pendingEnrollmentBusy = busyKeys.includes('pending-enrollment');

    const pendingEnrollmentGroup = pendingEnrollment ? (
        <ItemGroup title={t('common.homeProductName')}>
            <Item
                testID="settings.server.homeEnrollment.pending"
                title={pendingEnrollmentName}
                subtitle={[
                    pendingEnrollmentTarget,
                    pendingEnrollment.kind === 'approval_required'
                        ? t('connect.waitingForApproval')
                        : t('connect.homeEnrollmentRetryBody'),
                    pendingEnrollmentExpiry
                        ? `${t('connect.expiresAtLabel')}: ${pendingEnrollmentExpiry}`
                        : null,
                ].filter((value): value is string => typeof value === 'string').join(' · ')}
                accessibilityLabel={`${pendingEnrollmentName}. ${
                    pendingEnrollment.kind === 'approval_required'
                        ? t('connect.waitingForApproval')
                        : t('connect.homeEnrollmentRetryBody')
                }${pendingEnrollmentExpiry ? `. ${t('connect.expiresAtLabel')}: ${pendingEnrollmentExpiry}` : ''}`}
                mode="info"
                showChevron={false}
            />
            <Item
                testID="settings.server.homeEnrollment.pending.retry"
                title={t('common.retry')}
                accessibilityLabel={`${t('common.retry')}: ${pendingEnrollmentName}`}
                disabled={pendingEnrollmentBusy}
                loading={pendingEnrollmentBusy}
                onPress={() => void runPendingEnrollmentOperation(
                    pendingEnrollmentName,
                    'resume',
                    resumePendingDirectoryHomeEnrollment,
                )}
            />
            <Item
                testID="settings.server.homeEnrollment.pending.cancel"
                title={t('homeDeviceApproval.stopWaiting')}
                accessibilityLabel={`${t('homeDeviceApproval.stopWaiting')}: ${pendingEnrollmentName}`}
                disabled={pendingEnrollmentBusy}
                onPress={() => void runPendingEnrollmentOperation(
                    pendingEnrollmentName,
                    'cancel',
                    cancelPendingDirectoryHomeEnrollment,
                )}
            />
        </ItemGroup>
    ) : null;

    const renderSection = (content: React.ReactNode) => (
        <>
            <PoliteAccessibilityStatus
                announcement={announcement.text}
                statusTestID="settings.server.homeApprovals.status"
                transitionKey={String(announcement.revision)}
            />
            {pendingEnrollmentGroup}
            {continuation && continuation.result.kind !== 'stopped' ? (
                <View testID="settings.server.homeEnrollment.continuation">
                    {homeAuthentication ? <AccountServiceHomeAuthenticationAdapter {...homeAuthentication}
                        returnTo={AUTHENTICATED_ACCOUNT_ENTRY_ROUTE} accountEntryReturnTo={invokingPath}
                        onBack={() => setHomeAuthentication(null)}
                        onResult={(result) => {
                            setContinuation({ input: homeAuthentication.input, result });
                            setHomeAuthentication(null);
                        }} /> : <AccountServiceContinuation input={continuation.input} result={continuation.result}
                        onOpenHomeAuthentication={(input, homeServerIdentityId, previous) => setHomeAuthentication({ input, homeServerIdentityId, previous })}
                        onReauthenticate={(input) => router.push(buildAuthenticatedAccountEntryHref({
                            service: input.service,
                            intent: input.intent,
                            returnTo: invokingPath,
                        }))}
                        onResult={(result, input) => setContinuation({ input: input ?? continuation.input, result })}
                        onBack={() => setContinuation(null)} />}
                </View>
            ) : null}
            {content}
        </>
    );

    // Pending approvals are rare. While the first check runs, the section adds nothing rather than a
    // loading row that would vanish again and move every section below it.
    if (state.kind === 'loading' && state.items.length === 0) {
        return renderSection(null);
    }

    if (state.kind === 'error' && state.items.length === 0) {
        return renderSection(
            <ItemGroup title={t('homeDeviceApproval.title')}>
                <ItemLoadStateRows
                    testID="settings.server.homeApprovals.error"
                    state={{
                        kind: 'failed',
                        reason: [t('homeDeviceApproval.loadError'), state.reason].filter(Boolean).join(' '),
                        onRetry: () => load(),
                        // When only unreachable Homes failed, the page's banner may already say so.
                        ...(state.unreachableServerIds.length > 0 ? { homeServerIds: state.unreachableServerIds } : {}),
                    }}
                />
            </ItemGroup>,
        );
    }

    if (state.items.length === 0) {
        return renderSection(null);
    }

    return renderSection(
        <ItemGroup title={t('homeDeviceApproval.title')}>
            {state.items.map((item) => {
                const key = `${item.home.id}:${item.approval.approvalId}`;
                const busy = busyKeys.includes(key);
                const decisionFailure = decisionFailures.get(key);
                const requestDetailsExpanded = expandedRequestKeys.includes(key);
                const requesterFingerprint = createHomeLoginRequesterFingerprintV1(
                    item.approval.requesterBoxPublicKeyBase64,
                );
                const approvalExpiresAt = formatEnrollmentExpiry(item.approval.expiresAtMs);
                const requestingDeviceName = item.approval.deviceLabel?.trim() || t('homeDeviceApproval.deviceFallback');
                const approvalDetails = [
                    t('homeDeviceApproval.homeLabel', { home: homeLabel(item.home) }),
                    t('homeDeviceApproval.expiresLabel', { expiry: approvalExpiresAt }),
                ];
                return (
                    <React.Fragment key={key}>
                        <Item
                            testID={`settings.server.homeApprovals.${item.approval.approvalId}`}
                            title={requestingDeviceName}
                            subtitle={approvalDetails.join(' · ')}
                            accessibilityLabel={`${requestingDeviceName}. ${approvalDetails.join('. ')}`}
                            mode="info"
                            showChevron={false}
                        />
                        <Item
                            testID={`settings.server.homeApprovals.${item.approval.approvalId}.details`}
                            title={t('homeDeviceApproval.requestDetails')}
                            subtitle={t('homeDeviceApproval.requestDetailsHint')}
                            accessibilityExpanded={requestDetailsExpanded}
                            onPress={() => setExpandedRequestKeys((current) => current.includes(key)
                                ? current.filter((candidate) => candidate !== key)
                                : [...current, key])}
                            showChevron
                        />
                        {requestDetailsExpanded ? (
                            <View
                                testID={`settings.server.homeApprovals.${item.approval.approvalId}.fingerprint`}
                                style={styles.requesterDetails}
                            >
                                <Text>{t('homeDeviceApproval.requestDetailsHelp')}</Text>
                                <Text selectable style={styles.requesterFingerprint}>
                                    {t('homeDeviceApproval.fingerprintLabel')}: {requesterFingerprint}
                                </Text>
                            </View>
                        ) : null}
                        {decisionFailure ? (
                            <Item
                                testID={`settings.server.homeApprovals.${item.approval.approvalId}.error`}
                                title={t('homeDeviceApproval.decisionError')}
                                subtitle={describeApprovalDecisionFailure(decisionFailure, item.home) ?? t('homeDeviceApproval.decisionRecovery')}
                                mode="info"
                                showChevron={false}
                            />
                        ) : null}
                        <Item
                            testID={`settings.server.homeApprovals.${item.approval.approvalId}.approve`}
                            title={t('homeDeviceApproval.approve')}
                            accessibilityLabel={`${t('homeDeviceApproval.approve')}: ${requestingDeviceName}`}
                            disabled={busy}
                            loading={busy}
                            onPress={() => void decide(item, 'approve')}
                        />
                        <Item
                            testID={`settings.server.homeApprovals.${item.approval.approvalId}.reject`}
                            title={t('homeDeviceApproval.reject')}
                            accessibilityLabel={`${t('homeDeviceApproval.reject')}: ${requestingDeviceName}`}
                            disabled={busy}
                            destructive
                            onPress={() => void decide(item, 'reject')}
                        />
                    </React.Fragment>
                );
            })}
        </ItemGroup>,
    );
}
