import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SettingsDeclarationTargetV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { readBuiltInSettingDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { hasReadScopedAccountSettings } from '@/sync/ops/account/scopedAccountSettings';
import { readBuiltInSettingUiStorage, type SettingRef, type SettingValue } from './settingDeclarations';

export type SettingActionAddress = Pick<SettingRef, 'anchor'> & Readonly<{ key?: string; target?: SettingsDeclarationTargetV1 }>;

/** Exact declared-setting ingress; the mounted Action owner retains admission and approval. */
export function useSettingActionWriter(options: Readonly<{
    serverId?: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    beforeLocalCommit?: () => void;
    executorOptions?: NonNullable<Parameters<typeof useMountedActionExecution>[1]>['executorOptions'];
}> = {}) {
    const { accountLifetime } = options;
    const useForeground = accountLifetime === undefined;
    const foregroundScope = useStorage(state => useForeground ? state.settingsScope : null, useForeground ? { settingsScope: true } : {});
    // The same Account can become available after this control mounts, or reconnect after
    // retiring its previous runtime. Scope identity alone does not identify that lifetime.
    const foregroundLifetime = useActiveServerAccountScopeLifetime(useForeground);
    const scope = useForeground ? foregroundScope : accountLifetime?.scope ?? null;
    const lifetime = useForeground ? foregroundLifetime : accountLifetime;
    const beforeLocalCommit = options.beforeLocalCommit;
    const suppliedExecutorOptions = options.executorOptions;
    const executorOptions = React.useMemo(() => ({ ...suppliedExecutorOptions, beforeLocalSettingCommit: beforeLocalCommit }), [beforeLocalCommit, suppliedExecutorOptions]);
    const mounted = useMountedActionExecution(scope, { accountLifetime, executorOptions });
    const localFrontDoor = React.useMemo(() => createFrontDoorActionExecute(undefined, executorOptions), [executorOptions]);
    const localLifetime = React.useMemo(() => ({ controller: new AbortController() }), [scope]);
    React.useEffect(() => {
        if (localLifetime.controller.signal.aborted) localLifetime.controller = new AbortController();
        const controller = localLifetime.controller;
        return () => controller.abort();
    }, [localLifetime]);
    const serverId = options.serverId;
    const isAccountCurrent = React.useCallback((setting?: SettingActionAddress) => {
        // A device preference needs no Account runtime: the choice that withdrew it must stay reversible.
        if (useForeground && !lifetime && serverId === undefined && !getActiveServerAccountScope()
            && setting
            && readBuiltInSettingDeclarationV1(setting.anchor)?.storage?.scope === 'local') return true;
        if (!useForeground) return Boolean(accountLifetime?.isCurrent());
        return Boolean(scope && lifetime?.isCurrent()
        && areAccountSettingsScopesEqual(scope, lifetime.scope)
        && areAccountSettingsScopesEqual(scope, getStorage().getState().settingsScope)
        && (serverId === undefined || selectActiveServerAccountScopeForServer(scope, serverId)));
    }, [accountLifetime, lifetime, scope, serverId, useForeground]);
    const isCurrent = React.useCallback((setting?: SettingActionAddress) => isAccountCurrent(setting)
        && (!lifetime ? !localLifetime.controller.signal.aborted : mounted.isCurrent()),
    [isAccountCurrent, lifetime, localLifetime, mounted.isCurrent]);
    const write = React.useCallback(async (setting: SettingActionAddress, value: SettingValue,
        operation?: Readonly<{ signal?: AbortSignal; expectedSettingsVersion?: number;
            /** This control's deliberate press already confirms this exact preference value. */
            confirmed?: true;
            invocation?: CurrentUiContextCommandInvocation;
            onApprovalPending?: () => void;
            executorOptions?: NonNullable<Parameters<typeof useMountedActionExecution>[1]>['executorOptions'];
        }>): Promise<ActionExecuteResult> => {
        const revision = operation?.expectedSettingsVersion === undefined ? {}
            : { expectedSettingsVersion: operation.expectedSettingsVersion };
        const accountCurrent = isAccountCurrent(setting);
        // Device preferences remain available before sign-in and while a Home is withdrawn, through the same executor policy.
        if (!lifetime && accountCurrent && !localLifetime.controller.signal.aborted && !operation?.invocation) {
            return await (operation?.confirmed ? localFrontDoor.confirmed : localFrontDoor)('settings.set', { anchor: setting.anchor,
                ...revision,
                ...(setting.key !== undefined ? { key: setting.key } : {}),
                ...(setting.target ? { target: setting.target } : {}), value }, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                signal: operation?.signal,
                ...(scope ? { serverId: scope.serverId } : {}),
            });
        }
        if (!lifetime || !accountCurrent || !mounted.isCurrent()) {
            // A current view can receive input while its credential binding is still being resolved.
            const errorCode = lifetime && accountCurrent && !localLifetime.controller.signal.aborted && !operation?.signal?.aborted
                ? 'setting_not_bound' : 'action_account_scope_changed';
            return { ok: false, errorCode, error: errorCode };
        }
        if (value !== null && typeof value === 'object' && setting.target?.kind !== 'public_profile_draft'
            && !isDemoRuntimeInstalled()) {
            const declared = readBuiltInSettingDeclarationV1(setting.anchor)?.storage;
            if (declared?.scope === 'account' && declared.kind !== 'automationSettings') {
                const binding = readBuiltInSettingUiStorage(setting.anchor);
                const entryMutation = binding?.scope === 'account' && 'kind' in binding && binding.kind === 'owner'
                    ? binding.entryMutation : undefined;
                // Known keyed owners update their target only. Other keyed requests are refused by the Action owner.
                const isEntry = setting.key !== undefined || entryMutation === true
                    || (typeof entryMutation === 'function' && entryMutation(value));
                if (!isEntry) {
                    const state = getStorage().getState();
                    const hasRead = areAccountSettingsScopesEqual(lifetime.scope, state.settingsScope)
                        ? state.settingsVersion !== null : hasReadScopedAccountSettings(lifetime);
                    if (!hasRead) return { ok: false, errorCode: 'setting_not_bound', error: 'setting_not_bound' };
                }
            }
        }
        const input = { anchor: setting.anchor, ...revision, ...(setting.key !== undefined ? { key: setting.key } : {}),
            ...(setting.target ? { target: setting.target } : {}), value };
        const mountedOperation = {
            ...(operation?.confirmed ? { confirmed: true as const } : {}),
            signal: operation?.signal,
            onApprovalPending: operation?.onApprovalPending,
            ...(operation?.executorOptions ? { executorOptions: operation.executorOptions } : {}),
            ...(setting.target?.kind === 'public_profile_draft' || readBuiltInSettingDeclarationV1(setting.anchor)?.storage?.scope === 'local'
                ? { retainInvocation: true as const } : {}),
        };
        return await (operation?.invocation
            ? operation.invocation.execute(mounted, 'settings.set', input, mountedOperation)
            : mounted.execute('settings.set', input, mountedOperation));
    }, [isAccountCurrent, lifetime, localFrontDoor, localLifetime, mounted.isCurrent, mounted.execute, mounted.executeForCaller, mounted.binding, scope]);
    const accountServerId = scope?.serverId;
    return React.useMemo(() => Object.assign(write, { isCurrent, isAccountCurrent, accountServerId,
        ready: mounted.ready, approval: mounted.approval }), [isCurrent, isAccountCurrent, accountServerId, write, mounted.ready, mounted.approval]);
}
