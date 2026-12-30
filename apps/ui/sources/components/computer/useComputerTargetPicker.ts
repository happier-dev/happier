import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ComputerAccessV1, ComputerSelectedTargetResponseV1, ComputerTargetV1 } from '@happier-dev/protocol/computer/v1';
import { computerTargetKeyV1 } from '@happier-dev/protocol/computer/v1';

import { createComputerControlClient, type ComputerActionExecute, type ComputerScope, type SharedComputerIdentity } from '@/sync/domains/computer/computerControlClient';
import { needsComputerPermission, resolveComputerRecovery, resolveSuggestedTargetKey, type ComputerTargetEntry, type ComputerTargetPickerState } from '@/sync/domains/computer/targets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type ComputerTargetPickerInput = Readonly<{
    scope: ComputerScope;
    execute: ComputerActionExecute;
    accountLifetime?: ServerAccountScopeLifetime | null;
    currentShare?: SharedComputerIdentity;
    access?: ComputerAccessV1;
    preferredTargetKind?: ComputerTargetV1['kind'];
    requestedTarget?: string | null;
    refusalCode?: string;
    onChosen?: (entry: ComputerTargetEntry, access: ComputerAccessV1) => void;
    onSelected: (selection: ComputerSelectedTargetResponseV1) => void;
    onClose: () => void;
}>;

/** The picker has one data owner; each intent uses the ordinary Machine's Computer Actions. */
export function useComputerTargetPicker(input: ComputerTargetPickerInput) {
    const { currentShare, execute, onChosen, onClose, onSelected, preferredTargetKind } = input;
    const { serverId, sessionId, machineId } = input.scope;
    const personId = 'source' in input.scope ? input.scope.source.personId : null;
    const accountLifetime = input.accountLifetime;
    const client = React.useMemo(() => createComputerControlClient(sessionId ? { serverId, sessionId, machineId }
        : { serverId, source: { kind: 'machine-person', personId: personId! }, machineId }, execute, accountLifetime),
        [accountLifetime, execute, machineId, personId, serverId, sessionId]);
    const [state, setState] = React.useState<ComputerTargetPickerState>(
        input.refusalCode ? { kind: 'failed', code: input.refusalCode } : { kind: 'loading' });
    const currentTargetKey = currentShare ? computerTargetKeyV1(currentShare.target) : null;
    const initialKey = preferredTargetKind ? null : currentTargetKey;
    const preferredCurrentKey = preferredTargetKind ? currentTargetKey : null;
    const [selectedKey, setSelectedKey] = React.useState(initialKey);
    // Opens on the current share's access, or See it when nothing is shared: widening is an explicit choice.
    const [access, setAccess] = React.useState<ComputerAccessV1>(input.access ?? 'see');
    const [suggestedKey, setSuggestedKey] = React.useState<string | null>(null);
    const [sharing, setSharing] = React.useState(false);
    const [notice, setNotice] = React.useState<Readonly<{ code: string; actionFailure?: ActionExecuteFailure }> | null>(null);
    const [settings, setSettings] = React.useState<Readonly<{
        status: 'idle' | 'opening' | 'opened' | 'failed'; actionFailure?: ActionExecuteFailure;
    }>>({ status: 'idle' });
    const [attempt, setAttempt] = React.useState(0);
    const refusalCode = input.refusalCode;
    const requestedTarget = input.requestedTarget ?? null;
    const currentClient = React.useRef<typeof client | null>(client);
    currentClient.current = client;
    const choiceResolved = React.useRef(false);
    React.useEffect(() => {
        currentClient.current = client;
        choiceResolved.current = false;
        setSelectedKey(initialKey);
        setAccess(input.access ?? 'see');
        setSuggestedKey(null);
        setSharing(false);
        setNotice(null);
        setSettings({ status: 'idle' });
        setState(refusalCode ? { kind: 'failed', code: refusalCode } : { kind: 'loading' });
        return () => { if (currentClient.current === client) currentClient.current = null; };
        // This state belongs to the Machine scope, not later callback or initial-choice props.
    }, [client]);
    React.useEffect(() => accountLifetime?.onRetire(() => {
        if (currentClient.current !== client) return;
        setState({ kind: 'failed', code: 'action_account_scope_changed' });
        setSharing(false);
        setSelectedKey(null);
        setSuggestedKey(null);
    }).dispose, [accountLifetime, client]);
    React.useEffect(() => {
        if (refusalCode) return undefined;
        if (!client.isCurrent()) {
            setState({ kind: 'failed', code: 'action_account_scope_changed' });
            return undefined;
        }
        let current = true;
        setState(previous => previous.kind === 'ready' ? previous : { kind: 'loading' });
        void client.listTargets().then(result => {
            if (!current || !client.isCurrent()) return;
            setState(result.ok ? { kind: 'ready', targets: result.value.targets, grants: result.value.grants, displays: result.value.displays }
                : { kind: 'failed', code: result.code, actionFailure: result.actionFailure });
            if (result.ok) {
                const targets = result.value.targets;
                const candidates = preferredTargetKind ? targets.filter(entry => entry.target.kind === preferredTargetKind) : targets;
                const suggested = resolveSuggestedTargetKey(candidates, requestedTarget);
                setSuggestedKey(suggested);
                const chooseInitial = !choiceResolved.current;
                choiceResolved.current = true;
                const matchingShare = preferredCurrentKey && candidates.some(entry => computerTargetKeyV1(entry.target) === preferredCurrentKey)
                    ? preferredCurrentKey : null;
                const only = candidates.length === 1 ? computerTargetKeyV1(candidates[0]!.target) : null;
                const initialSuggestion = chooseInitial ? matchingShare ?? suggested ?? only : null;
                setSelectedKey(current => {
                    if (current && targets.some(entry => computerTargetKeyV1(entry.target) === current)) return current;
                    // Never replace a source that disappeared with a guessed suggestion.
                    return current ? null : initialSuggestion;
                });
            }
        });
        return () => { current = false; };
    }, [attempt, client, preferredCurrentKey, preferredTargetKind, refusalCode, requestedTarget]);
    const retry = React.useCallback(() => setAttempt(value => value + 1), []);
    const share = React.useCallback((choice?: Readonly<{ key: string; access: ComputerAccessV1 }>) => {
        // The leaf may decide the target and its access at the press (a switcher row, the display consent).
        const shareKey = choice?.key ?? selectedKey;
        const shareAccess = choice?.access ?? access;
        if (currentClient.current !== client || !client.isCurrent() || state.kind !== 'ready' || needsComputerPermission(state.grants, shareAccess)) return;
        const chosen = state.targets.find(entry => computerTargetKeyV1(entry.target) === shareKey);
        if (!chosen) return;
        if (onChosen) { onChosen(chosen, shareAccess); onClose(); return; }
        setSharing(true);
        setNotice(null);
        // The form's Share button answers for its displayed selection. A switcher row still uses Action review.
        void client.selectTarget(chosen.target, shareAccess, choice ? undefined : { confirmed: true }).then(result => {
            if (currentClient.current !== client || !client.isCurrent()) return;
            setSharing(false);
            if (result.ok) { onSelected(result.value); onClose(); return; }
            setNotice({ code: result.code, actionFailure: result.actionFailure });
            if (result.code === 'computer_target_not_available') retry();
        });
    }, [access, client, onChosen, onClose, onSelected, retry, selectedKey, state]);
    const stopSharing = React.useCallback(() => {
        if (currentClient.current !== client || !client.isCurrent() || !currentShare) return;
        void client.stopSharing(currentShare).then(result => {
            if (currentClient.current !== client || !client.isCurrent()) return;
            if (result.ok && result.value.status === 'dispatched') { onClose(); return; }
            setNotice(result.ok ? { code: result.value.status === 'failed' ? result.value.code : 'control_not_drained' }
                : { code: result.code, actionFailure: result.actionFailure });
        });
    }, [client, currentShare, onClose]);
    const requestSettings = React.useCallback((permission: 'capture' | 'input') => {
        if (currentClient.current !== client || !client.isCurrent()) return;
        setSettings({ status: 'opening' });
        void client.openSettings(permission).then(result => {
            if (currentClient.current !== client || !client.isCurrent()) return;
            setSettings(result.ok ? { status: result.value.status === 'dispatched' ? 'opened' : 'failed' }
                : { status: 'failed', actionFailure: result.actionFailure });
        });
    }, [client]);
    const recovery = React.useMemo(() => resolveComputerRecovery(state, access), [access, state]);
    return { state, currentTargetKey, selectedKey, setSelectedKey, access, setAccess, suggestedKey, sharing,
        noticeCode: notice?.code ?? null, noticeFailure: notice?.actionFailure,
        openSettings: settings.status, openSettingsFailure: settings.actionFailure,
        retry, share, stopSharing, requestSettings, recovery };
}
