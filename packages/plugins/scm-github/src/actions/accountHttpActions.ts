import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionHandler, PluginAccountActionContext, PluginAccountActionHandler, PluginActionDeclaration, PluginActionReadObserver } from '@happier-dev/plugin-sdk/actions';
import { GITHUB_PLUGIN_ID } from '../observations/githubProviderContracts.js';
import { SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID } from '@happier-dev/plugin-sdk/scm/hosting';
import { selectGithubHttpCredentialSource } from '../observations/githubHttpInvocation.js';
import { refuseChosenGithubAccount } from '../observations/githubRefusedSignIn.js';
import type { GithubTriageInvocationContext } from '../triage/invocation.js';
import { GITHUB_ACCOUNT_EXECUTION } from '../triage/readActions.js';
import { githubNativeActionId } from './actionIds.js';

type AccountDeclaration = Extract<PluginActionDeclaration, { execution: { target: 'account' } }>;
type HttpAction = Omit<AccountDeclaration, 'execution'> & Readonly<{
    run: (input: JsonValue, context: GithubTriageInvocationContext) => Promise<JsonValue | void>;
    nativeRun?: ActionHandler;
    observeRead?: PluginActionReadObserver;
}>;

type ActionResults = Readonly<Record<string, JsonValue | void>>;
type HttpActions<Results extends ActionResults> = {
    readonly [Id in keyof Results]: HttpAction & Readonly<{
        run: (input: JsonValue, context: GithubTriageInvocationContext) => Promise<Results[Id]>;
    }>;
};

type NativeActions<Results extends ActionResults> = Readonly<{
    [Id in keyof Results & string as `${Id}-native`]: Omit<HttpAction, 'surfaces' | 'placementBindings' | 'nativeRun' | 'run'> & Readonly<{
        run: ActionHandler<JsonValue, Results[Id]>;
        execution: { target: 'daemon' };
        surfaces: readonly ['plugin'];
        placementBindings: readonly [];
    }>;
}>;

type AccountActions<Id extends string> = Readonly<Record<Id, AccountDeclaration & Readonly<{
    execution: typeof GITHUB_ACCOUNT_EXECUTION;
    run: PluginAccountActionHandler;
    observeRead?: PluginActionReadObserver<JsonValue, PluginAccountActionContext>;
}>>>;

type GithubHttpActionRoles<Results extends ActionResults> = Readonly<{
    account: AccountActions<keyof Results & string>;
    native: NativeActions<Results>;
}>;

/** Each role consumes the same contract and implementation. Pick native before HTTP starts. */
export function defineGithubAccountHttpActions<Results extends ActionResults>(
    definitions: HttpActions<Results>, credentialMode: 'inheritPurpose' | 'explicitSource',
): GithubHttpActionRoles<Results> {
    const accountEntries = Object.entries<HttpAction>(definitions).map(([id, action]) => {
        const { run: execute, observeRead: nativeObserver, nativeRun: _nativeRun, ...declared } = action;
        const declaration = credentialMode === 'inheritPurpose'
            ? { ...declared, hostAccess: [...declared.hostAccess ?? [], SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID] } : declared;
        const nativeTarget = { pluginId: GITHUB_PLUGIN_ID, localId: githubNativeActionId(id) };
        const select = (input: JsonValue, context: PluginAccountActionContext) =>
            selectGithubHttpCredentialSource(declaration, input, context, credentialMode === 'inheritPurpose');
        const run: PluginAccountActionHandler = async (input, context) => {
            let placement: Awaited<ReturnType<typeof select>>;
            try { placement = await select(input, context); }
            catch (error) {
                context.signal.throwIfAborted();
                if (credentialMode !== 'inheritPurpose') throw error;
                return refuseChosenGithubAccount(error, declaration.dangerLevel === 'safe' ? 'unavailable' : 'rejected');
            }
            const { kind, ...selected } = placement;
            return kind === 'native' ? context.services.actions.execute(nativeTarget, input, { signal: context.signal })
                : execute(input, { ...context, ...selected });
        };
        const observeRead: PluginActionReadObserver<JsonValue, PluginAccountActionContext> | undefined = nativeObserver
            && (async (input, invalidate, context) => {
                const { kind, ...selected } = await select(input, context);
                return kind === 'native'
                    ? context.services.actions.observe(nativeTarget, input, () => invalidate(), { signal: context.signal })
                    // On a computer, another chosen account must refresh what is shown. An Account host has no
                    // watch: it already owns the admitted purpose's lifetime.
                    : context.services.connectedAccounts.watch === undefined ? { dispose() {} }
                        : nativeObserver(input, invalidate, { ...context, ...selected });
            });
        return [id, { ...declaration, execution: GITHUB_ACCOUNT_EXECUTION, run, observeRead }];
    });
    const native = Object.fromEntries(Object.entries<HttpAction>(definitions).map(([id, { nativeRun, ...action }]) => [githubNativeActionId(id), {
        ...action, run: nativeRun ?? action.run, execution: { target: 'daemon' } as const, surfaces: ['plugin'] as const, placementBindings: [],
        // An internal step of the Account Action, which already asked the person at the command line (owner 2026-11-15).
        // Nobody could answer a second question there, so the step was refused after Approve. A saved Ask still applies.
        ...(action.confirmation ? { confirmationWhen: { presentUserUi: true, ...action.confirmationWhen, cli: false } } : {}),
    }]));
    // Each projection preserves its original contract and has one entry per declared Action.
    return { account: Object.fromEntries(accountEntries) as AccountActions<keyof Results & string>, native: native as NativeActions<Results> };
}
