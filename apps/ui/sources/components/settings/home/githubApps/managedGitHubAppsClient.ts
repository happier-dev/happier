import type { z } from 'zod/mini';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { homeDomainActionInputSchemaV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { type ManagedGitHubAppActionIdV1, MANAGED_GITHUB_APP_ACTION_INPUT_SCHEMAS_V1, MANAGED_GITHUB_APP_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/identity/githubApps';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { homeDomainFailureCode, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { connectedAccountBrokerFailure } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { connectGitHubAppBroker } from '@/sync/ops/github/githubBrokerAdministration';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import {
    createHomeActionApprovalContinuation,
    type ActionApprovalContinuation,
} from '@/components/approvals/actionApprovalContinuation';

type InputMap = Readonly<{
    [TActionId in ManagedGitHubAppActionIdV1]: z.input<
        (typeof MANAGED_GITHUB_APP_ACTION_INPUT_SCHEMAS_V1)[TActionId]
    >;
}>;

type OutputMap = Readonly<{
    [TActionId in ManagedGitHubAppActionIdV1]: z.output<
        (typeof MANAGED_GITHUB_APP_ACTION_OUTPUT_SCHEMAS_V1)[TActionId]
    >;
}>;

type ManagedGitHubAppActionOutput = OutputMap[ManagedGitHubAppActionIdV1];

function parseManagedGitHubAppActionOutput(
    actionId: ManagedGitHubAppActionIdV1,
    value: unknown,
): ManagedGitHubAppActionOutput | null {
    const parsed = MANAGED_GITHUB_APP_ACTION_OUTPUT_SCHEMAS_V1[actionId].safeParse(value);
    return parsed.success ? parsed.data : null;
}

type ManagedGitHubAppsExecuteOptions<TValue> = Readonly<{
    signal?: AbortSignal;
    onApprovalSucceeded?: (value: TValue) => void | Promise<void>;
    onApprovalFailed?: (code: string) => void;
}>;

/** The App as the person saw it beside the key fields. New keys go to this address, never to one the Home names later. */
type ShownGitHubApp = Readonly<{ githubHost: string; githubAppId: string }>;
type ManagedGitHubAppUpdateOptions = ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.update']>
    & Readonly<{ shownApp?: ShownGitHubApp }>;

type ManagedGitHubAppsExecuteImplementationOptions = Readonly<{
    shownApp?: ShownGitHubApp;
    signal?: AbortSignal;
    onApprovalSucceeded?: unknown;
    onApprovalFailed?: unknown;
}>;

function isManagedGitHubAppApprovalSucceededCallback(
    value: unknown,
): value is (output: ManagedGitHubAppActionOutput) => void | Promise<void> {
    return typeof value === 'function';
}

function isManagedGitHubAppApprovalFailedCallback(
    value: unknown,
): value is (code: string) => void {
    return typeof value === 'function';
}

export type ManagedGitHubAppsActionResult<TValue> =
    | Readonly<{ kind: 'succeeded'; value: TValue }>
    | Readonly<{ kind: 'approval_pending'; artifactId: string; approval: ActionApprovalContinuation }>
    | Readonly<{ kind: 'failed'; failure: Readonly<{ code: string; retryable: boolean; withdrawsObservation?: true }> }>;

export type ManagedGitHubAppsClient = Readonly<{
    execute: {
        (actionId: 'identity.githubApps.list', input: InputMap['identity.githubApps.list'], options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.list']>): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.list']>>;
        (actionId: 'identity.githubApps.create', input: InputMap['identity.githubApps.create'], options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.create']>): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.create']>>;
        (actionId: 'identity.githubApps.manifestSetup.start', input: InputMap['identity.githubApps.manifestSetup.start'], options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.manifestSetup.start']>): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.manifestSetup.start']>>;
        (actionId: 'identity.githubApps.update', input: InputMap['identity.githubApps.update'], options?: ManagedGitHubAppUpdateOptions): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.update']>>;
        (actionId: 'identity.githubApps.verifyInstallation', input: InputMap['identity.githubApps.verifyInstallation'], options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.verifyInstallation']>): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.verifyInstallation']>>;
        (actionId: 'identity.githubApps.remove', input: InputMap['identity.githubApps.remove'], options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.remove']>): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.remove']>>;
    };
}>;

/** The refusal code of a call to the private credential service; anything else keeps throwing. */
export function readGitHubAppBrokerFailure(error: unknown): Readonly<{ code: string; retryable: boolean }> {
    const failure = parseActionExecuteFailure(error);
    if (!failure) throw error;
    const refusal = homeDomainFailureFromActionFailure(failure);
    return { code: homeDomainFailureCode(refusal), retryable: refusal.retryable };
}

export function createManagedGitHubAppsClient(scope: ServerAccountScope): ManagedGitHubAppsClient {
    const executeManagedAction = scopedHomeActionExecutor(scope);
    /** A Home with a private credential service receives a permission to use the App, never its keys. */
    async function keepKeysInCredentialService(
        actionId: ManagedGitHubAppActionIdV1, input: unknown,
        { signal, shownApp }: ManagedGitHubAppsExecuteImplementationOptions = {},
    ): Promise<unknown> {
        if (actionId === 'identity.githubApps.create') {
            const app = MANAGED_GITHUB_APP_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
            const { secrets } = app;
            if ('broker' in secrets) return input;
            const broker = await connectGitHubAppBroker({ scope, signal, read: async () => ({ app, secrets }) });
            return broker ? { ...app, secrets: { broker } } : input;
        }
        if (actionId !== 'identity.githubApps.update') return input;
        const update = MANAGED_GITHUB_APP_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const { owner, registrationId, patch } = update;
        const { secrets } = patch;
        if (!secrets || 'broker' in secrets) return input;
        const broker = await connectGitHubAppBroker({ scope, signal, read: async () => {
            if (!shownApp) return connectedAccountBrokerFailure('github_app_not_configured');
            const listed = await execute('identity.githubApps.list', { owner }, { signal });
            const app = listed.kind === 'succeeded' ? listed.value.registrations.find(row => row.id === registrationId) : undefined;
            if (!app) return connectedAccountBrokerFailure(listed.kind === 'failed' ? listed.failure.code : 'github_app_not_found');
            if (app.broker && (shownApp.githubHost !== app.githubHost || shownApp.githubAppId !== app.githubAppId)) {
                return connectedAccountBrokerFailure('revision_conflict');
            }
            const { privateKey, clientSecret, webhookSecret } = secrets;
            // The service keeps the App as one entry, so a new key comes with every secret this App already had.
            if (!privateKey || (app.secretHealth.clientSecretConfigured && !clientSecret)
                || (app.secretHealth.webhookSecretConfigured && !webhookSecret)) {
                return connectedAccountBrokerFailure('github_app_not_configured');
            }
            return {
                registrationId,
                ...(app.broker ? { previous: app.broker } : {}),
                app: { owner, ...shownApp,
                    githubClientId: patch.githubClientId ?? app.githubClientId, githubAppSlug: patch.githubAppSlug ?? app.githubAppSlug },
                secrets: { privateKey, ...(clientSecret ? { clientSecret } : {}), ...(webhookSecret ? { webhookSecret } : {}) },
            };
        } });
        return broker ? { ...update, patch: { ...patch, secrets: { broker } } } : input;
    }
    function execute(
        actionId: 'identity.githubApps.list',
        input: InputMap['identity.githubApps.list'],
        options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.list']>,
    ): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.list']>>;
    function execute(
        actionId: 'identity.githubApps.create',
        input: InputMap['identity.githubApps.create'],
        options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.create']>,
    ): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.create']>>;
    function execute(
        actionId: 'identity.githubApps.manifestSetup.start',
        input: InputMap['identity.githubApps.manifestSetup.start'],
        options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.manifestSetup.start']>,
    ): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.manifestSetup.start']>>;
    function execute(
        actionId: 'identity.githubApps.update',
        input: InputMap['identity.githubApps.update'],
        options?: ManagedGitHubAppUpdateOptions,
    ): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.update']>>;
    function execute(
        actionId: 'identity.githubApps.verifyInstallation',
        input: InputMap['identity.githubApps.verifyInstallation'],
        options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.verifyInstallation']>,
    ): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.verifyInstallation']>>;
    function execute(
        actionId: 'identity.githubApps.remove',
        input: InputMap['identity.githubApps.remove'],
        options?: ManagedGitHubAppsExecuteOptions<OutputMap['identity.githubApps.remove']>,
    ): Promise<ManagedGitHubAppsActionResult<OutputMap['identity.githubApps.remove']>>;
    async function execute(
        actionId: ManagedGitHubAppActionIdV1,
        input: InputMap[ManagedGitHubAppActionIdV1],
        options?: ManagedGitHubAppsExecuteImplementationOptions,
    ): Promise<ManagedGitHubAppsActionResult<ManagedGitHubAppActionOutput>> {
        const onApprovalSucceeded = isManagedGitHubAppApprovalSucceededCallback(options?.onApprovalSucceeded)
            ? options.onApprovalSucceeded
            : undefined;
        const onApprovalFailed = isManagedGitHubAppApprovalFailedCallback(options?.onApprovalFailed)
            ? options.onApprovalFailed
            : undefined;
        const parsedInput = homeDomainActionInputSchemaV1(actionId).safeParse(input);
        if (!parsedInput.success) {
            return { kind: 'failed', failure: { code: 'invalid_parameters', retryable: false } };
        }
        let actionInput: unknown;
        try {
            actionInput = await keepKeysInCredentialService(actionId, parsedInput.data, options);
        } catch (error) {
            return { kind: 'failed', failure: readGitHubAppBrokerFailure(error) };
        }
        const actionResult = await executeManagedAction(actionId, actionInput, {
            surface: 'ui',
            authority: 'present_user',
            serverId: scope.serverId,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
        const outcome = classifyHomeActionOutcome(actionResult);
        if (outcome.kind === 'failed') {
            return {
                kind: 'failed',
                failure: {
                    code: homeDomainFailureCode(outcome.failure),
                    retryable: outcome.failure.retryable,
                    ...(isAuthoritativeScopedSnapshotRefusalKind(outcome.failure.kind) ? { withdrawsObservation: true as const } : {}),
                },
            };
        }
        if (outcome.kind === 'approval_pending') {
            if (getActionSpec(actionId).sideEffectClass === 'read') {
                return { kind: 'failed', failure: { code: 'invalid_action_output', retryable: false } };
            }
            return {
                ...outcome,
                approval: createHomeActionApprovalContinuation<ManagedGitHubAppActionOutput, ManagedGitHubAppActionIdV1>({
                    artifactId: outcome.artifactId,
                    actionId,
                    scope,
                    expectedInput: actionInput,
                    onSucceeded: async (value) => await onApprovalSucceeded?.(value),
                    onFailed: (code) => onApprovalFailed?.(code),
                }),
            };
        }
        const parsedOutput = parseManagedGitHubAppActionOutput(actionId, outcome.result);
        if (parsedOutput === null) {
            return { kind: 'failed', failure: { code: 'invalid_action_output', retryable: false } };
        }
        return { kind: 'succeeded', value: parsedOutput };
    }
    return Object.freeze({
        execute,
    });
}
