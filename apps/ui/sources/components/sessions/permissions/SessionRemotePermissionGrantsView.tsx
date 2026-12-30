import * as React from 'react';

import {
    SessionPermissionRemoteGrantRevokeOutputV1Schema,
    type SessionPermissionRemoteGrantRevokeOutputV1,
    SessionPermissionRemoteGrantsListOutputV1Schema,
    type SessionPermissionRemoteGrantSummaryV1,
} from '@happier-dev/protocol/sessions/permissions/v1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Icon } from '@/components/ui/icons/Icon';
import { SessionAllowedActionsSection } from './SessionAllowedActionsSection';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';
import { useUnistyles } from 'react-native-unistyles';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';

const REMOTE_PERMISSION_GRANTS_PAGE_SIZE = 50;

type OwnerGrant = SessionPermissionRemoteGrantSummaryV1 & Readonly<{
    projection: Extract<SessionPermissionRemoteGrantSummaryV1['projection'], Readonly<{ kind: 'owner' }>>;
}>;

type GrantListState =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'unavailable'; code: string }>
    | Readonly<{
        kind: 'ready';
        grants: readonly OwnerGrant[];
        nextCursor: string | null;
        loadingMore: boolean;
    }>;

type RevokeRefusalCode = Extract<SessionPermissionRemoteGrantRevokeOutputV1, { status: 'rejected' }>['code'];
type OperationIssue =
    | Readonly<{ kind: 'loadMore' }>
    | Readonly<{ kind: 'revoke'; code?: RevokeRefusalCode }>;

function readOperationIssueReason(issue: OperationIssue): string {
    if (issue.kind === 'loadMore') return t('sessionRemotePermissionGrants.loadMoreFailedReason');
    switch (issue.code) {
        case 'ownerMachineUnavailable': return t('sessionRemotePermissionGrants.unavailableReason');
        case 'sessionUnavailable': return t('errors.sessionRunnerUnavailable');
        case 'notFound': return t('errors.actionTargetUnavailable');
        case 'mediationStateUnavailable': return t('sessionRemotePermissionGrants.unavailableTitle');
        case 'canceled': return t('status.canceled');
        default: return t('sessionRemotePermissionGrants.revokeFailedReason');
    }
}

function isOwnerGrant(grant: SessionPermissionRemoteGrantSummaryV1): grant is OwnerGrant {
    return grant.projection.kind === 'owner';
}

function mergeGrants(current: readonly OwnerGrant[], next: readonly OwnerGrant[]): readonly OwnerGrant[] {
    const merged = new Map(current.map((grant) => [grant.grantId, grant] as const));
    for (const grant of next) {
        merged.set(grant.grantId, grant);
    }
    return [...merged.values()];
}

function formatActor(grant: OwnerGrant): string {
    return `${grant.actor.namespace}:${grant.actor.principalId}`;
}

export function SessionRemotePermissionGrantsView(props: Readonly<{
    sessionId: string;
    serverId: string | null;
    /** The Session's Machine, whose contributed Actions the Actions section names. */
    machineId?: string | null;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const routeKey = props.serverId
        ? sessionAddressKey({ serverId: props.serverId, sessionId: props.sessionId })
        : JSON.stringify(['legacy_unscoped_session', props.sessionId]);
    const routeKeyRef = React.useRef(routeKey);
    routeKeyRef.current = routeKey;
    const listGenerationRef = React.useRef(0);
    const revokeGenerationRef = React.useRef(0);
    const listAbortControllerRef = React.useRef<AbortController | null>(null);
    const revokeAbortControllerRef = React.useRef<AbortController | null>(null);
    const [state, setState] = React.useState<GrantListState>({ kind: 'loading' });
    const [operationIssue, setOperationIssue] = React.useState<OperationIssue | null>(null);
    const [revokingGrantId, setRevokingGrantId] = React.useState<string | null>(null);

    const executor = React.useMemo(() => createDefaultActionExecutor({
        resolveServerIdForSessionId: (sessionId) => sessionId === props.sessionId ? props.serverId : null,
    }), [props.serverId, props.sessionId]);

    const load = React.useCallback(async (cursor: string | null, append: boolean) => {
        const requestRouteKey = routeKey;
        const requestGeneration = ++listGenerationRef.current;
        listAbortControllerRef.current?.abort();
        const abortController = new AbortController();
        listAbortControllerRef.current = abortController;
        const isCurrent = () => (
            listGenerationRef.current === requestGeneration
            && routeKeyRef.current === requestRouteKey
            && !abortController.signal.aborted
        );

        if (append) {
            setState((previous) => previous.kind === 'ready'
                ? { ...previous, loadingMore: true }
                : previous);
        } else {
            setOperationIssue(null);
            setState({ kind: 'loading' });
        }

        try {
            const result = await executor.execute(
                'session.permission.remote.grants.list',
                {
                    sessionId: props.sessionId,
                    limit: REMOTE_PERMISSION_GRANTS_PAGE_SIZE,
                    ...(cursor ? { cursor } : {}),
                },
                {
                    surface: 'ui',
                    defaultSessionId: props.sessionId,
                    serverId: props.serverId,
                    signal: abortController.signal,
                },
            );
            if (!isCurrent()) return;

            if (!result.ok) {
                if (append) {
                    setOperationIssue({ kind: 'loadMore' });
                    setState((previous) => previous.kind === 'ready'
                        ? { ...previous, loadingMore: false }
                        : previous);
                } else {
                    setState({ kind: 'unavailable', code: result.errorCode ?? 'action_failed' });
                }
                return;
            }

            const parsed = SessionPermissionRemoteGrantsListOutputV1Schema.safeParse(result.result);
            if (!parsed.success || !parsed.data.grants.every(isOwnerGrant)) {
                if (append) {
                    setOperationIssue({ kind: 'loadMore' });
                    setState((previous) => previous.kind === 'ready'
                        ? { ...previous, loadingMore: false }
                        : previous);
                } else {
                    setState({ kind: 'unavailable', code: 'invalid_grant_projection' });
                }
                return;
            }

            const grants = parsed.data.grants;
            setOperationIssue(null);
            setState((previous) => ({
                kind: 'ready',
                grants: append && previous.kind === 'ready'
                    ? mergeGrants(previous.grants, grants)
                    : grants,
                nextCursor: parsed.data.nextCursor,
                loadingMore: false,
            }));
        } catch {
            if (!isCurrent()) return;
            if (append) {
                setOperationIssue({ kind: 'loadMore' });
                setState((previous) => previous.kind === 'ready'
                    ? { ...previous, loadingMore: false }
                    : previous);
            } else {
                setState({ kind: 'unavailable', code: 'action_failed' });
            }
        }
    }, [executor, props.serverId, props.sessionId, routeKey]);

    React.useEffect(() => {
        void load(null, false);
    }, [load]);

    React.useEffect(() => {
        return () => {
            listGenerationRef.current += 1;
            revokeGenerationRef.current += 1;
            listAbortControllerRef.current?.abort();
            revokeAbortControllerRef.current?.abort();
        };
    }, [routeKey]);

    const revoke = React.useCallback(async (grant: OwnerGrant) => {
        if (routeKeyRef.current !== routeKey) return;

        const requestRouteKey = routeKey;
        const requestGeneration = ++revokeGenerationRef.current;
        revokeAbortControllerRef.current?.abort();
        const abortController = new AbortController();
        revokeAbortControllerRef.current = abortController;
        const isCurrent = () => (
            revokeGenerationRef.current === requestGeneration
            && routeKeyRef.current === requestRouteKey
            && !abortController.signal.aborted
        );

        setOperationIssue(null);
        setRevokingGrantId(grant.grantId);
        try {
            const result = await executor.execute(
                'session.permission.remote.grants.revoke',
                {
                    sessionId: props.sessionId,
                    turnId: grant.turnId,
                    requestId: grant.requestId,
                    grantId: grant.grantId,
                },
                {
                    surface: 'ui',
                    defaultSessionId: props.sessionId,
                    serverId: props.serverId,
                    signal: abortController.signal,
                },
            );
            if (!isCurrent()) return;

            if (!result.ok) {
                setOperationIssue({ kind: 'revoke' });
                return;
            }

            const parsed = SessionPermissionRemoteGrantRevokeOutputV1Schema.safeParse(result.result);
            const outcome = parsed.success ? parsed.data : null;
            if (outcome?.status === 'rejected') {
                setOperationIssue({ kind: 'revoke', code: outcome.code });
                return;
            }
            if (outcome?.grantId !== grant.grantId) {
                setOperationIssue({ kind: 'revoke' });
                return;
            }

            await load(null, false);
        } catch {
            if (isCurrent()) {
                setOperationIssue({ kind: 'revoke' });
            }
        } finally {
            if (isCurrent()) {
                setRevokingGrantId(null);
            }
        }
    }, [executor, load, props.serverId, props.sessionId, routeKey]);

    const loadMore = React.useCallback(() => {
        if (state.kind !== 'ready' || !state.nextCursor || state.loadingMore) return;
        void load(state.nextCursor, true);
    }, [load, state]);

    const actionsAddress = React.useMemo(() => props.serverId
        ? { serverId: props.serverId, sessionId: props.sessionId } : null, [props.serverId, props.sessionId]);
    // A Session sub-page names its Session: the page stays "Allowed" (bar, tab, title), and the Session it
    // belongs to is the header's one fact, so a phone opened straight here still says whose permissions these are.
    const sessionTitle = useSessionDisplayTitles(React.useMemo(() => [{ sessionId: props.sessionId, serverId: props.serverId }], [props.serverId, props.sessionId]))[0] ?? null;
    const headerMeta = React.useMemo(() => sessionTitle
        ? [{ key: 'session', icon: 'chat-circle' as const, text: sessionTitle, testID: 'session-allowed-session' }] : undefined, [sessionTitle]);
    const header = (
        <PageHeader
            title={t('sessionRemotePermissionGrants.title')}
            description={t('sessionPages.permissions.description')}
            meta={headerMeta}
            // Back stays in the phone bar on a deep link: the route hands it the way back to this Session.
            alwaysShowBack
        />
    );
    // The Session's own Action overrides lead; the native remote grants keep their own section and states.
    const actions = actionsAddress
        ? <SessionAllowedActionsSection address={actionsAddress} machineId={props.machineId ?? null} />
        : null;
    const grantsTitle = t('sessionRemotePermissionGrants.listTitle');

    if (state.kind === 'loading') {
        return (
            <ItemList style={{ paddingTop: 0 }}>
                {header}
                {actions}
                <ItemGroup title={grantsTitle}>
                    <SurfaceStateCard
                        testID="session-remote-permission-grants-loading"
                        size="line"
                        kind="loading"
                        title={t('sessionRemotePermissionGrants.loadingTitle')}
                        reason={t('sessionRemotePermissionGrants.loadingReason')}
                        accessibilitySemantics="status"
                    />
                </ItemGroup>
            </ItemList>
        );
    }

    if (state.kind === 'unavailable') {
        return (
            <ItemList style={{ paddingTop: 0 }}>
                {header}
                {actions}
                <ItemGroup title={grantsTitle}>
                    <SurfaceStateCard
                        testID="session-remote-permission-grants-unavailable"
                        size="line"
                        kind="unavailable"
                        title={t('sessionRemotePermissionGrants.unavailableTitle')}
                        reason={t('sessionRemotePermissionGrants.unavailableReason')}
                        diagnosticCode={state.code}
                        action={{ label: t('sessionRemotePermissionGrants.retry'), onPress: () => load(null, false) }}
                        accessibilitySemantics="alert"
                    />
                </ItemGroup>
            </ItemList>
        );
    }

    if (state.grants.length === 0 && !state.nextCursor) {
        return (
            <ItemList style={{ paddingTop: 0 }}>
                {header}
                {actions}
                <ItemGroup title={grantsTitle}>
                    <SurfaceStateCard
                        testID="session-remote-permission-grants-empty"
                        size="line"
                        kind="empty"
                        title={t('sessionRemotePermissionGrants.emptyTitle')}
                        reason={t('sessionRemotePermissionGrants.emptyReason')}
                        accessibilitySemantics="status"
                    />
                </ItemGroup>
            </ItemList>
        );
    }

    return (
        <ItemList style={{ paddingTop: 0 }}>
            {header}
            {actions}

            {operationIssue ? (
                <ItemGroup>
                    <Item
                        testID="session-remote-permission-grants-operation-error"
                        title={t('sessionRemotePermissionGrants.revokeFailedTitle')}
                        subtitle={readOperationIssueReason(operationIssue)}
                        icon={<Icon name="warning-circle" size={20} color={theme.colors.state.danger.foreground} />}
                        mode="info"
                    />
                </ItemGroup>
            ) : null}

            <ItemGroup title={grantsTitle}>
                {state.grants.map((grant) => {
                    const revoked = grant.revokedAtMs != null;
                    const grantTestId = `session-remote-permission-grant-${grant.grantId}`;
                    return (
                        <React.Fragment key={grant.grantId}>
                            <Item
                                testID={grantTestId}
                                title={grant.projection.rule.identifier}
                                subtitle={revoked
                                    ? t('sessionRemotePermissionGrants.grantRevoked', { actor: formatActor(grant) })
                                    : t('sessionRemotePermissionGrants.grantActive', { actor: formatActor(grant) })}
                                detail={t('sessionRemotePermissionGrants.grantDetail', {
                                    grantId: grant.grantId,
                                    sourceRef: grant.sourceRef,
                                    sourceRevisionOrEpoch: grant.sourceRevisionOrEpoch,
                                })}
                                mode="info"
                                copy={grant.grantId}
                            />
                            {revoked ? null : (
                                <Item
                                    testID={`${grantTestId}-revoke`}
                                    title={t('sessionRemotePermissionGrants.revoke')}
                                    subtitle={revokingGrantId === grant.grantId
                                        ? t('sessionRemotePermissionGrants.revoking')
                                        : undefined}
                                    onPress={() => { void revoke(grant); }}
                                    disabled={revokingGrantId !== null}
                                    loading={revokingGrantId === grant.grantId}
                                    showChevron={false}
                                    destructive
                                />
                            )}
                        </React.Fragment>
                    );
                })}
            </ItemGroup>

            {state.nextCursor ? (
                <ItemGroup>
                    <Item
                        testID="session-remote-permission-grants-load-more"
                        title={state.loadingMore
                            ? t('sessionRemotePermissionGrants.loadingMore')
                            : t('sessionRemotePermissionGrants.loadMore')}
                        onPress={loadMore}
                        disabled={state.loadingMore}
                        loading={state.loadingMore}
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}
        </ItemList>
    );
}
