import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionHandler, PluginAccountActionContext, PluginAccountActionHandler, PluginActionDeclaration, PluginActionReadObserver } from '@happier-dev/plugin-sdk/actions';
import { GITHUB_PLUGIN_ID } from '../observations/githubProviderContracts.js';
import { selectGithubHttpCredentialSource } from '../observations/githubHttpInvocation.js';
import type { GithubTriageInvocationContext } from '../triage/invocation.js';
import { GITHUB_ACCOUNT_EXECUTION } from '../triage/readActions.js';
import { githubNativeActionId } from './actionIds.js';

type AccountDeclaration = Extract<PluginActionDeclaration, { execution: { target: 'account' } }>;
type HttpAction = Omit<AccountDeclaration, 'execution'> & Readonly<{
    run: (input: JsonValue, context: GithubTriageInvocationContext) => Promise<JsonValue | void>;
    nativeRun?: ActionHandler;
    observeRead?: PluginActionReadObserver;
}>;

type NativeActions<T> = Readonly<{
    [Id in keyof T & string as `${Id}-native`]: Omit<T[Id], 'surfaces' | 'placementBindings' | 'nativeRun' | 'run'> & Readonly<{
        run: ActionHandler;
        execution: { target: 'daemon' };
        surfaces: readonly ['plugin'];
        placementBindings: readonly [];
    }>;
}>;

type AccountActions<T> = Readonly<{
    [Id in keyof T]: Omit<T[Id], 'run' | 'nativeRun' | 'observeRead'> & Readonly<{
        execution: typeof GITHUB_ACCOUNT_EXECUTION;
        run: PluginAccountActionHandler;
        observeRead?: PluginActionReadObserver<JsonValue, PluginAccountActionContext>;
    }>;
}>;

/** Each role consumes the same contract and implementation. Pick native before HTTP starts. */
export function defineGithubAccountHttpActions<T extends Readonly<Record<string, HttpAction>>>(
    definitions: T, credentialMode: 'inheritPurpose' | 'explicitSource',
) {
    const accountEntries = Object.entries<HttpAction>(definitions).map(([id, action]) => {
        const { run: execute, observeRead: nativeObserver, nativeRun: _nativeRun, ...declaration } = action;
        const nativeTarget = { pluginId: GITHUB_PLUGIN_ID, localId: githubNativeActionId(id) };
        const select = (input: JsonValue, context: PluginAccountActionContext) =>
            selectGithubHttpCredentialSource(declaration, input, context, credentialMode === 'inheritPurpose');
        const run: PluginAccountActionHandler = async (input, context) => {
            const placement = await select(input, context);
            return placement.kind === 'native' ? context.services.actions.execute(nativeTarget, input, { signal: context.signal })
                : execute(input, { ...context, githubSelectedAccount: placement.githubSelectedAccount });
        };
        const observeRead: PluginActionReadObserver<JsonValue, PluginAccountActionContext> | undefined = nativeObserver
            && (async (input, invalidate, context) => {
                const placement = await select(input, context);
                return placement.kind === 'native'
                    ? context.services.actions.observe(nativeTarget, input, () => invalidate(), { signal: context.signal })
                    // The Account host already owns the admitted purpose lifetime.
                    : { dispose() {} };
            });
        return [id, { ...declaration, execution: GITHUB_ACCOUNT_EXECUTION, run, observeRead }];
    });
    const native = Object.fromEntries(Object.entries<HttpAction>(definitions).map(([id, { nativeRun, ...action }]) => [githubNativeActionId(id), {
        ...action, run: nativeRun ?? action.run, execution: { target: 'daemon' } as const, surfaces: ['plugin'] as const, placementBindings: [],
    }]));
    // Each projection preserves its original contract and has one entry per declared Action.
    return { account: Object.fromEntries(accountEntries) as AccountActions<T>, native: native as NativeActions<T> };
}
