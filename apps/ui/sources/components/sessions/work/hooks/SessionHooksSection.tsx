import * as React from 'react';
import type { ManagedSessionHookInventoryRowV1 } from '@happier-dev/protocol/sessions/external/hookManagementV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { useSessionMachineDisplayIdentity } from '@/components/sessions/model/useSessionMachineTarget';
import { WorkSection, WorkSectionDescription } from '@/components/sessions/work/WorkSection';
import { resolveSessionInstructionsAccess } from '@/components/sessions/work/instructions/SessionInstructionsSection';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { Session } from '@/sync/domains/state/storageTypes';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { sessionHookReadOnlyFact, sessionHookTitle, useSessionHooks, type SessionHooksReadFailure, type SessionHooksState } from './useSessionHooks';

const TEST_ID = 'session-setup-hooks';

function scopeLabel(scope: ManagedSessionHookInventoryRowV1['scope']): string | null {
    switch (scope) {
        case 'session': return t('sessionHooks.scope.session');
        case 'workspace': return t('sessionHooks.scope.workspace');
        case 'user': return t('sessionHooks.scope.user');
        case 'managed': return t('sessionHooks.scope.managed');
        case 'plugin': return t('sessionHooks.scope.plugin');
        case 'unknown': return null;
    }
}

function describeReadFailure(failure: SessionHooksReadFailure): Readonly<{ title: string; kind: 'error' | 'unavailable' }> {
    if (failure.kind === 'action') return { kind: 'error',
        title: resolveActionExecutionFailureMessage(failure.result, t('sessionHooks.readFailed')) ?? t('sessionHooks.readFailed') };
    switch (failure.diagnostic.code) {
        case 'unsupported': return { kind: 'unavailable', title: t('sessionHooks.unsupported') };
        case 'permission_denied': return { kind: 'unavailable', title: t('errors.permissionDenied') };
        case 'session_unavailable': return { kind: 'unavailable', title: t('sessionHooks.notRunning') };
        default: return { kind: 'error', title: t('sessionHooks.readFailed') };
    }
}

export type SessionHooksContentProps = Omit<SessionHooksState, 'pendingHookId'> & Readonly<{
    pendingHookId?: string | null;
    running: boolean;
    /** The offline Machine's name; null while it is online or its presence is not known here. */
    offlineMachine?: string | null;
    homeDir?: string | null;
    onRetry: () => void;
    onToggle: (hook: ManagedSessionHookInventoryRowV1, enabled: boolean) => void | Promise<void>;
}>;

/** The host's list as rows: name, when it runs, where it comes from, and one switch where the host lets it change. */
export function SessionHooksContent(props: SessionHooksContentProps) {
    const { hooks, failure: readFailure } = props;
    const failure = readFailure ? describeReadFailure(readFailure) : null;
    const canRetry = readFailure?.kind === 'action' || readFailure?.diagnostic.retryable === true
        || (hooks !== null && failure?.kind === 'error');
    const switchesDisabled = !props.running || Boolean(props.offlineMachine) || failure?.kind === 'unavailable'
        || props.pendingHookId != null;
    const retry = { action: { label: t('common.retry'), onPress: props.onRetry } };
    // One line says why the list can't be read or changed now; the last-known rows stay under it.
    const state = !props.running ? <SurfaceStateCard testID={`${TEST_ID}-not-running`} size="line" kind="unavailable" title={t('sessionHooks.notRunning')} />
        : props.offlineMachine ? <SurfaceStateCard testID={`${TEST_ID}-offline`} size="line" kind="unavailable"
            title={t('capabilities.session.sheet.offline', { machine: props.offlineMachine })} {...retry} />
            : failure ? <SurfaceStateCard testID={`${TEST_ID}-failure`} size="line" kind={failure.kind} title={failure.title} {...(canRetry ? retry : {})} />
                : null;
    if (!hooks) return state ?? <SkeletonRows testID={`${TEST_ID}-loading`} rows={2} accessibilityLabel={t('sessionHooks.title')} />;
    if (hooks.length === 0) return state ?? <SurfaceStateCard testID={`${TEST_ID}-empty`} size="line" kind="empty" title={t('sessionHooks.empty')} />;
    const restartToApply = hooks.some(hook => hook.restartRequired && sessionHookReadOnlyFact(hook) === null);
    return <>
        {state}
        <WorkSectionDescription>{t('sessionHooks.description')}</WorkSectionDescription>
        {restartToApply ? <WorkSectionDescription testID={`${TEST_ID}-restart`}>{t('sessionHooks.restartToApply')}</WorkSectionDescription> : null}
        {hooks.map((hook, index) => {
            const title = sessionHookTitle(hook);
            // The host's reason replaces the switch; a state it couldn't read shows no On or Off.
            const readOnly = sessionHookReadOnlyFact(hook);
            const facts = joinHappierFacts(hook.event === hook.name || !hook.event ? null : hook.event, scopeLabel(hook.scope), readOnly);
            const source = formatPathRelativeToHome(hook.source, props.homeDir);
            const pending = props.pendingHookId === hook.id;
            return <Item key={hook.id} testID={`${TEST_ID}-row:${hook.id}`}
                title={title}
                subtitle={joinHappierFacts(facts, source)}
                loading={pending}
                showChevron={false}
                showDivider={index < hooks.length - 1}
                {...(readOnly !== null ? { mode: 'info' as const,
                    ...(hook.enabled === null ? {} : { detail: hook.enabled ? t('common.on') : t('common.off') }) } : {
                    rightElement: <Switch testID={`${TEST_ID}-switch:${hook.id}`} accessibilityLabel={joinHappierFacts(title, facts, source)}
                        value={hook.enabled === true} disabled={switchesDisabled}
                        onValueChange={enabled => props.onToggle(hook, enabled)} />,
                })} />;
        })}
    </>;
}

/**
 * Opening the row reads the hooks, and opening it again reads them again: they also change outside Happier. A Session
 * that starts, or a Machine that comes back, while it is open is read then.
 */
function SessionHooksBody(props: SessionHooksContentProps & Readonly<{ ready: boolean }>) {
    const { ready, ...content } = props;
    const readRef = React.useRef(content.onRetry);
    readRef.current = content.onRetry;
    const reachable = ready && content.running && !content.offlineMachine;
    React.useEffect(() => {
        if (reachable) readRef.current();
    }, [reachable]);
    return <SessionHooksContent {...content} />;
}

/**
 * Setup › Hooks: the commands the Agent itself runs at its own events in this Session, beside its Skills. Happier's own
 * reporting hooks stay in Settings › External Sessions. Only the Session's owner sees it.
 */
export const SessionHooksSection = React.memo(function SessionHooksSection(props: Readonly<{ session: Session; serverId: string }>) {
    if (resolveSessionInstructionsAccess(props.session) !== 'readable') return null;
    return <OwnedSessionHooks key={JSON.stringify([props.serverId, props.session.id])} sessionId={props.session.id}
        serverId={props.serverId} running={props.session.active} />;
});

function OwnedSessionHooks(props: Readonly<{ sessionId: string; serverId: string; running: boolean }>) {
    const { ready, read, setEnabled, hooks, failure, pendingHookId } = useSessionHooks(props.sessionId, props.serverId);
    const identity = useSessionMachineDisplayIdentity(props.sessionId, props.serverId);
    const presence = useMachinePresenceSummary(props.serverId, identity.machineId);
    const offlineMachine = presence.reachability === 'unknown' || presence.reachability === 'reachable' ? null
        : presence.sentenceName ?? presence.name ?? t('common.machine');
    const onRetry = React.useCallback(() => fireAndForget(read(), { tag: 'SessionHooksSection.read' }), [read]);
    const enabledCount = hooks?.filter(hook => hook.enabled === true).length ?? 0;
    return <WorkSection testID={TEST_ID} nativeID="hooks" anatomy="page" icon="lightning" title={t('sessionHooks.title')}
        count={enabledCount} summary={hooks ? t('sessionWork.comingUp.enabledCount', { count: enabledCount }) : '—'}
        setupDefaultExpanded={false}>
        <SessionHooksBody ready={ready} running={props.running} offlineMachine={offlineMachine} homeDir={presence.homeDir}
            hooks={hooks} failure={failure} pendingHookId={pendingHookId} onRetry={onRetry} onToggle={setEnabled} />
    </WorkSection>;
}
