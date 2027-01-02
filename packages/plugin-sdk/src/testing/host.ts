/** @moduleRealm daemon */
import { arePluginMachineMaterializationRefsEqual, PluginMachineExecutionOriginV1Schema, PluginMachineMaterializationExecutionOriginV1Schema, PluginMachineExecutionRoutingV1Schema, getPluginMachineExecutionRouting, arePluginMachineExecutionRoutingsEqual, type PluginMachineExecutionRoutingV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { createPluginActionInvocation, pluginActionDeclarationIsReadOnlyForInput, readPluginActionFailureAuthorPayload, type PluginActionInvocationHandlerInput } from '@happier-dev/protocol/plugins/actions/invocation';
import { MessageActionAvailableSnapshotV1Schema } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { PluginMachineMaterializationRefV1Schema } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import { PluginContributionPointProtocolV1Schema, rehydratePluginContributionPointSemanticsV1 } from '@happier-dev/protocol/plugins/contributions/targeted';
import type {
    PluginMachineExecutionOriginV1,
    PluginMachineMaterializationRefV1,
    RehydratedPluginContributionPointOperationV1,
} from '@happier-dev/protocol';
import { derivePluginContributionRegistrationRights } from '@happier-dev/protocol/plugins/contributions/catalog';
import { formatPluginManifestIngestionDiagnostics } from '@happier-dev/protocol/plugins/manifest/ingest';

import type {
    ActionHandler,
    PluginAccountActionHandler,
    AdmittedTargetedOperationExecutionHandle,
    ActionsService,
    ActionExecutionOptions,
    ContributedActionExecutionWithOriginOptions,
    ContributedActionExecutionWithOriginResult,
} from '../actions/service.js';
import type { PluginCleanup } from '../activation.js';
import { readPluginActionInputParser, readPluginActionResultParser, readPluginActionReadObserver } from '@happier-dev/cli-common/plugins/registration/actionInputParser';
import type { PluginActionReadInvalidation } from '../actions/contracts.js';
import { DEFINE_PLUGIN_FAMILY_POLICY_V2 } from '../definePlugin.js';
import type { Disposable } from '../lifecycle.js';
import { createActionObservationScope } from './actionObservation.js';
import { PluginError } from '../errors.js';
import {
    parsePluginManifest,
    type ParsedPluginManifest,
} from '../manifest.js';
import type {
    JsonValue,
    PluginContributionLocalId,
    PluginContributionRef,
} from '../identity.js';
import type {
    PluginInvocationCaller,
    PluginInvocationSurface,
} from '../invocation.js';
import { arePluginMachineExecutionOriginsEqual } from '../executionOrigin.js';
import type { PresentationService } from '../interactions.js';
import type { PluginCancellationOptions } from '../lifecycle.js';
import { createPluginAccountActionSettingsService } from '@happier-dev/cli-common/plugins/registration/accountActionSettings';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import { invalidAdmittedTargetedOperationHandle } from '@happier-dev/cli-common/plugins/registration';
import { createPluginRegistrationScope } from '../registration/scope.js';
import type { PluginRuntimeRegistration } from '../registration/valueByFamily.js';
import type { PluginServiceId, PluginServices } from '../services/index.js';
import type {
    TargetedContributionPointRef,
    TargetedContributionSnapshot,
} from '../services/targetedContributions.js';
import type { PluginTargetedContributionSourceCustodyV1 } from '../targetedContributionAuthoring.js';
import type {
    PluginTestServicesFixture,
    PluginTestkit,
    PluginTestkitAdmittedTargetedOperation,
    PluginTestkitAdmittedTargetedOperationRequest,
    PluginTestkitInvokeActionOptions,
    PluginTestkitOptions,
    PluginTestkitRegistration,
    PluginTestkitRegistrationByFamily,
    PluginTestkitTargetedContributionFixtureEntry,
} from './types.js';

type PluginActionCaller = Extract<PluginInvocationCaller, Readonly<{ kind: 'plugin' }>>;
type TestkitActionTargetInvocation = Readonly<{
    requestId?: string;
    localId: PluginContributionLocalId;
    input: unknown;
    caller: PluginActionCaller;
    /** Host-private request from ActionsService.executeWithExecutionOrigin only. */
    captureExecutionOrigin?: true;
    /** Equality-only precondition from ActionsService.executeWithExecutionOrigin only. */
    expectedExecutionOrigin?: PluginMachineExecutionOriginV1;
    expectedExecutionRouting?: PluginMachineExecutionRoutingV1;
    /** Exact-generation expectation from one host-issued admitted handle. */
    admittedTargetedOperation?: Readonly<{
        contributorOccurrenceId: string;
    }>;
    signal: AbortSignal;
}>;

type TestkitActionTargetInvocationResult = Readonly<{
    value: JsonValue | null;
    /** Present only for the host-private execution-origin request. */
    executionOrigin?: PluginMachineExecutionOriginV1;
}>;

type TestkitActionTarget = Readonly<{
    pluginId: string;
    occurrenceId: string;
    sourceCustody: PluginTargetedContributionSourceCustodyV1;
    manifest: ParsedPluginManifest;
    isCurrent(): boolean;
    subscribeCurrentness(listener: () => void): () => void;
    isAdmittedActionAvailable(localId: PluginContributionLocalId): boolean;
    invokeFromPlugin(
        invocation: TestkitActionTargetInvocation,
    ): Promise<TestkitActionTargetInvocationResult>;
}>;

type TestkitActionServiceSource = Readonly<{
    requestId?: string;
    localId: PluginContributionLocalId;
    qualifiedId: string;
    surface: PluginInvocationSurface;
    caller?: PluginInvocationCaller;
    sessionId?: string;
    signal: AbortSignal;
}>;

type TestkitRegisteredActionInvocation = Readonly<Pick<PluginTestkitInvokeActionOptions,
    'requesterAccount' | 'requesterSessionId' | 'requesterTurnId' | 'chosenMachine' | 'agentCaller' | 'authority'> & {
    requestId?: string;
    localId: PluginContributionLocalId;
    input: unknown;
    surface: PluginInvocationSurface;
    signal?: AbortSignal;
    caller?: PluginTestkitInvokeActionOptions['caller'];
    retainResultAfterCallerCancellation?: true;
    sessionId?: string;
    messageAction?: PluginTestkitInvokeActionOptions['messageAction'];
    accountScope?: PluginTestkitInvokeActionOptions['accountScope'];
    sessionTargetsV1?: PluginTestkitInvokeActionOptions['sessionTargetsV1'];
    services?: PluginTestServicesFixture;
    presentation?: PresentationService;
    contributedTarget?: true;
    observation?: Readonly<{
        invalidate: PluginActionReadInvalidation;
        signal: AbortSignal;
        subscribed(subscription: Disposable): void;
    }>;
}>;

const actionTargetsByTestkit = new WeakMap<PluginTestkit, TestkitActionTarget>();
type TestkitAdmittedTargetedOperationBinding = Readonly<{
    action: PluginContributionRef;
    contributorOccurrenceId: string;
    targetPluginId: string;
    targetOccurrenceId: string;
    /**
     * The exact target-owned parser pair for this operation role. Production
     * carries the same pair on its opaque handle binding and parses around the
     * incumbent Action invocation, so a testkit handle that dropped it would
     * pass an author's test where production rejects.
     */
    targetProtocol: RehydratedPluginContributionPointOperationV1;
}>;
const admittedTargetedOperationBindings = new WeakMap<
    object,
    TestkitAdmittedTargetedOperationBinding
>();

type TestkitFixtureProtocol = ParsedPluginManifest['contributes']['pluginContributionPoints'][number]['protocols'][number];

type TestkitFixturePoint = ParsedPluginManifest['contributes']['pluginContributionPoints'][number];

type TestkitFixtureContributionDeclaration = Readonly<{
    id: string;
    target: Readonly<{
        pluginId: string;
        pointId: string;
    }>;
    protocol: Readonly<{
        id: string;
        version: number;
    }>;
    operations: Readonly<Record<string, string>>;
}>;

type TestkitFixtureAdmittedContribution = Readonly<{
    contributor: Readonly<{
        pluginId: string;
        contributionId: string;
        occurrenceId: string;
        sourceCustody: PluginTargetedContributionSourceCustodyV1;
    }>;
    operations: Readonly<Record<string, AdmittedTargetedOperationExecutionHandle>>;
}>;

/** Testkit's synthetic daemon identity; authors cannot supply or replace it. */
const TESTKIT_SERVER_IDENTITY_ID = 'srv_plugin_testkit';
let syntheticPluginGenerationSequence = 0;

function readExpectedExecutionRouting(value: unknown): PluginMachineExecutionRoutingV1 | undefined {
    if (value === undefined) return undefined;
    const parsed = PluginMachineExecutionRoutingV1Schema.safeParse(value);
    if (!parsed.success) {
        throw createPluginActionHandlerNotStartedError({
            code: 'plugin_action_execution_origin_invalid',
            message: 'Expected target execution routing is invalid',
        });
    }
    return Object.freeze(parsed.data);
}

function readExpectedExecutionOrigin(expectedExecutionOrigin: unknown): PluginMachineExecutionOriginV1 | undefined {
    if (expectedExecutionOrigin === undefined) return undefined;
    const parsed = PluginMachineExecutionOriginV1Schema.safeParse(expectedExecutionOrigin);
    if (!parsed.success) {
        throw new PluginError({
            code: 'plugin_action_execution_origin_invalid',
            message: 'Expected target execution origin is invalid',
        });
    }
    return Object.freeze({
        serverIdentityId: parsed.data.serverIdentityId,
        ...('materializationRef' in parsed.data
            ? { materializationRef: Object.freeze({ ...parsed.data.materializationRef }) }
            : { sourceRef: Object.freeze({ ...parsed.data.sourceRef, sourceCustody: Object.freeze({ ...parsed.data.sourceRef.sourceCustody }) }) }),
    });
}

function unavailableBoundaryError(code: string, message: string): PluginError {
    return new PluginError({ code, message });
}

function createUnavailablePresentation(): PresentationService {
    const fail = async (): Promise<never> => {
        throw unavailableBoundaryError(
            'plugin_presentation_unavailable',
            'Plugin presentation is unavailable; pass an explicit presentation fixture',
        );
    };
    return Object.freeze({
        present: fail,
        notify: fail,
        status: Object.freeze({ set: fail }),
        widget: Object.freeze({ set: fail }),
        composer: Object.freeze({ replace: fail }),
    });
}

function fixtureHasService(
    fixture: PluginTestServicesFixture,
    serviceId: Exclude<keyof PluginServices, 'availability'>,
): boolean {
    return Object.prototype.hasOwnProperty.call(fixture, serviceId)
        && fixture[serviceId] !== undefined;
}

function createUnavailableService<K extends Exclude<keyof PluginServices, 'availability'>>(
    serviceId: K,
): PluginServices[K] {
    const unavailable = new Proxy(Object.freeze({}), {
        get(_target, property) {
            if (serviceId === 'machineProvisioners' && property === 'materializeNativeCredentialHeaders') {
                return async () => ({ ok: false as const, code: 'native_credential_binding_unavailable' as const });
            }
            if (serviceId === 'actions' && property === 'observe') {
                return async () => {
                    throw unavailableBoundaryError('plugin_action_read_observation_unavailable',
                        'Use the composed Action owner harness for dependency observation');
                };
            }
            throw unavailableBoundaryError(
                'plugin_test_service_unavailable',
                `Plugin test service '${serviceId}' is unavailable; pass an explicit services fixture`,
            );
        },
    });
    // The proxy is the daemon-independent genuine-boundary fixture for one omitted service.
    return unavailable as PluginServices[K];
}

function fixtureService<K extends Exclude<keyof PluginServices, 'availability'>>(
    fixture: PluginTestServicesFixture,
    serviceId: K,
): PluginServices[K] {
    return fixture[serviceId] ?? createUnavailableService(serviceId);
}

function createActionTargetIndex(
    testkits: readonly PluginTestkit[] | undefined,
) {
    const targets = new Map<string, TestkitActionTarget>();
    for (const testkit of testkits ?? []) {
        const target = actionTargetsByTestkit.get(testkit);
        if (!target) {
            throw new TypeError('Plugin Action targets must be created by createPluginTestkit');
        }
        if (targets.has(target.pluginId)) {
            throw new TypeError(`Plugin Action target '${target.pluginId}' was configured more than once`);
        }
        targets.set(target.pluginId, target);
    }
    return targets;
}

function combineTestkitActionTargets(
    actionTargets: readonly PluginTestkit[] | undefined,
    fixtureContributors: readonly PluginTestkit[] | undefined,
): readonly PluginTestkit[] {
    const combined = [...(actionTargets ?? [])];
    const seen = new Set(combined);
    for (const target of fixtureContributors ?? []) {
        if (seen.has(target)) continue;
        seen.add(target);
        combined.push(target);
    }
    return combined;
}

function fixturePointsForManifest(
    manifest: ParsedPluginManifest,
): readonly TestkitFixturePoint[] {
    return manifest.contributes.pluginContributionPoints;
}

function fixtureContributionDeclarationsForManifest(
    manifest: ParsedPluginManifest,
): readonly TestkitFixtureContributionDeclaration[] {
    return manifest.contributes.targetedPluginContributions;
}

function sameFixtureProtocol(
    left: Readonly<{ id: string; version: number }>,
    right: Readonly<{ id: string; version: number }>,
): boolean {
    return left.id === right.id && left.version === right.version;
}

function createSyntheticPluginMaterialization(
    pluginId: string,
): PluginMachineMaterializationRefV1 {
    return Object.freeze(PluginMachineMaterializationRefV1Schema.parse({
        pluginId,
        machineId: 'plugin-testkit-machine',
        materializationId: `plugin-testkit-${pluginId}`,
    }));
}

function createSyntheticPluginImmutableGenerationId(pluginId: string): string {
    syntheticPluginGenerationSequence += 1;
    return `plugin-testkit-generation-${pluginId}-${syntheticPluginGenerationSequence}`;
}

/**
 * The target's own operation parsers run around the contributor invocation,
 * exactly as the daemon Action executor runs them in production. A testkit
 * that skipped them would let an author's contribution pass a test and then be
 * rejected by the real target, so the codes and the not-started classification
 * match the production owner.
 */
function parseAdmittedTargetedOperationInput(
    targetProtocol: RehydratedPluginContributionPointOperationV1,
    input: JsonValue,
): JsonValue {
    if (targetProtocol.input.kind === 'contributorDefined') return input;
    try {
        const parsed = targetProtocol.input.schema.safeParse(input);
        if (parsed.success) return parsed.data;
    } catch {
        // A throwing target parser rejects before the contributor Action runs.
    }
    throw createPluginActionHandlerNotStartedError({
        code: 'plugin_targeted_operation_input_invalid',
        message: 'Targeted operation input does not match the target protocol',
    });
}

function parseAdmittedTargetedOperationResult(
    targetProtocol: RehydratedPluginContributionPointOperationV1,
    result: JsonValue | null,
): JsonValue {
    try {
        const parsed = targetProtocol.resultSchema.safeParse(result);
        if (parsed.success) return parsed.data;
    } catch {
        // A throwing target parser cannot disclose a contributor result.
    }
    throw new PluginError({
        code: 'plugin_targeted_operation_result_invalid',
        message: 'Targeted operation result does not match the target protocol',
    });
}

function readAdmittedTargetedOperationBinding(
    operation: unknown,
): TestkitAdmittedTargetedOperationBinding | null {
    if (operation === null || typeof operation !== 'object') return null;
    return admittedTargetedOperationBindings.get(operation) ?? null;
}

function composeActionSignal(
    invocationSignal: AbortSignal,
    callerSignal: AbortSignal | undefined,
): AbortSignal {
    if (!callerSignal || callerSignal === invocationSignal) return invocationSignal;
    return AbortSignal.any([invocationSignal, callerSignal]);
}

function readPluginContributionRef(value: unknown): PluginContributionRef | null {
    if (!value || typeof value !== 'object') return null;
    const candidate = value as Readonly<Record<string, unknown>>;
    if (typeof candidate.pluginId !== 'string' || typeof candidate.localId !== 'string') {
        return null;
    }
    return Object.freeze({ pluginId: candidate.pluginId, localId: candidate.localId });
}

function createPluginServices(
    fixture: PluginTestServicesFixture = {},
    actionService?: ActionsService,
): PluginServices {
    return Object.freeze({
        ...(fixture.machineConnectorSecrets ? { machineConnectorSecrets: fixture.machineConnectorSecrets } : {}),
        ...(fixture.deploymentDatabases ? { deploymentDatabases: fixture.deploymentDatabases } : {}),
        ...(fixture.databaseEngines ? { databaseEngines: fixture.databaseEngines } : {}),
        ...(fixture.localInference ? { localInference: fixture.localInference } : {}),
        ...(fixture.worktreeEnvironment ? { worktreeEnvironment: fixture.worktreeEnvironment } : {}),
        ...(fixture.growthPlacement ? { growthPlacement: fixture.growthPlacement } : {}),
        ...(fixture.homeMedia ? { homeMedia: fixture.homeMedia } : {}),
        availability(serviceId: PluginServiceId) {
            return (serviceId === 'actions' && actionService !== undefined)
                || fixtureHasService(fixture, serviceId)
                ? Object.freeze({ status: 'available' as const })
                : Object.freeze({
                    status: 'unavailable' as const,
                    code: 'plugin_test_service_unavailable',
                });
        },
        logger: fixtureService(fixture, 'logger'),
        storage: fixtureService(fixture, 'storage'),
        settings: fixtureService(fixture, 'settings'),
        secrets: fixtureService(fixture, 'secrets'),
        events: fixtureService(fixture, 'events'),
        http: fixtureService(fixture, 'http'),
        healthChecks: fixtureService(fixture, 'healthChecks'),
        fs: fixtureService(fixture, 'fs'),
        exec: fixtureService(fixture, 'exec'),
        providers: fixtureService(fixture, 'providers'),
        managedServices: fixtureService(fixture, 'managedServices'),
        machineProvisioners: fixtureService(fixture, 'machineProvisioners'),
        deploymentSource: fixtureService(fixture, 'deploymentSource'),
        deploymentExecEnv: fixtureService(fixture, 'deploymentExecEnv'),
        deploymentTelemetry: fixtureService(fixture, 'deploymentTelemetry'),
        sessions: fixtureService(fixture, 'sessions'),
        resources: fixtureService(fixture, 'resources'),
        mcp: fixtureService(fixture, 'mcp'),
        notifications: fixtureService(fixture, 'notifications'),
        connectedAccounts: fixtureService(fixture, 'connectedAccounts'),
        actions: actionService ?? fixtureService(fixture, 'actions'),
        targetedContributions: fixtureService(fixture, 'targetedContributions'),
        interactions: fixtureService(fixture, 'interactions'),
        composerContent: fixtureService(fixture, 'composerContent'),
        backgroundServices: fixtureService(fixture, 'backgroundServices'),
    });
}

function isPublicTestkitRegistrationFamily(
    family: PluginRuntimeRegistration['family'],
): family is keyof PluginTestkitRegistrationByFamily {
    const policy = DEFINE_PLUGIN_FAMILY_POLICY_V2[family];
    return !('hostPrivate' in policy && policy.hostPrivate);
}

function registrationValue<F extends keyof PluginTestkitRegistrationByFamily>(
    registrations: readonly PluginRuntimeRegistration<'daemon' | 'account'>[],
    family: F,
    localId: PluginContributionLocalId,
): PluginTestkitRegistrationByFamily[F] | undefined {
    const registration = registrations.find((entry) => (
        entry.family === family && entry.localId === localId
    ));
    if (registration === undefined) {
        return undefined;
    }
    return registration?.value as PluginTestkitRegistrationByFamily[F] | undefined;
}

export async function createPluginTestkit(
    options: PluginTestkitOptions,
): Promise<PluginTestkit> {
    const manifestResult = parsePluginManifest(options.manifest);
    if (!manifestResult.ok) {
        throw new TypeError(`Plugin test manifest is invalid: ${formatPluginManifestIngestionDiagnostics(manifestResult.diagnostics)}`);
    }
    if (!options.module || typeof options.module.activate !== 'function') {
        throw new TypeError('Plugin test module must export activate(api)');
    }

    const manifest = manifestResult.manifest;
    const fixtureOperationSemantics = new Map<
        TestkitFixtureProtocol,
        ReadonlyMap<string, RehydratedPluginContributionPointOperationV1>
    >();
    const rights = derivePluginContributionRegistrationRights(
        manifest.contributes as Readonly<Record<string, unknown>>,
    );
    const registrationScope = createPluginRegistrationScope({
        pluginId: manifest.id,
        target: { realm: 'daemon' },
        rights: rights.filter(right => right.target.realm === 'daemon'),
    });
    const accountTargets = [...new Map(rights.flatMap(right => right.target.realm === 'account'
        ? [[JSON.stringify([right.target.artifactId, right.target.exportName]), {
            artifactId: right.target.artifactId, exportName: right.target.exportName,
        }] as const] : [])).values()];
    const accountRegistrationScopes = options.module.activateAccount ? accountTargets.map(account => ({
        account,
        scope: createPluginRegistrationScope({ pluginId: manifest.id, target: { realm: 'account', ...account },
            rights: rights
                .filter(right => right.target.realm === 'account'
                    && right.target.artifactId === account.artifactId && right.target.exportName === account.exportName) }),
    })) : [];
    async function disposeRegistrationScopes(): Promise<void> {
        await Promise.all([registrationScope.dispose(), ...accountRegistrationScopes.map(({ scope }) => scope.dispose())]);
    }
    const invocationLifetime = new AbortController();
    const actionObservations = createActionObservationScope();
    const defaultServicesFixture = options.services ?? {};
    const defaultPresentation = options.presentation ?? createUnavailablePresentation();
    const fixtureContributorTestkits = options.targetedContributionContributors ?? [];
    if (fixtureContributorTestkits.length > 0
        && options.services?.targetedContributions !== undefined) {
        throw new TypeError(
            'Plugin testkit structural targeted-contribution fixtures cannot be combined with a targetedContributions service fixture',
        );
    }
    let state: 'staging' | 'active' | 'disposed' | 'failed' = 'staging';
    const currentnessListeners = new Set<() => void>();
    let disposalPromise: Promise<void> | null = null;
    let pluginCleanup: PluginCleanup | null = null;
    let registrations: readonly PluginRuntimeRegistration<'daemon' | 'account'>[] = Object.freeze([]);
    const actionDefinitions = new Map(
        manifest.contributes.actions.map((definition) => [definition.id, definition] as const),
    );
    let actionInvocations = new Map<string, ReturnType<typeof createPluginActionInvocation>>();
    const actionTargets = createActionTargetIndex(combineTestkitActionTargets(
        options.actionTargets,
        fixtureContributorTestkits,
    ));
    const contributesToSelf = fixtureContributionDeclarationsForManifest(manifest)
        .some(declaration => declaration.target.pluginId === manifest.id);
    if (contributesToSelf && actionTargets.has(manifest.id)) {
        throw new TypeError(`Plugin Action target '${manifest.id}' was configured more than once`);
    }
    const fixtureContributorTargets = fixtureContributorTestkits.map((testkit) => {
        const target = actionTargetsByTestkit.get(testkit);
        if (!target) {
            throw new TypeError('Targeted contribution fixture contributors must be created by createPluginTestkit');
        }
        return target;
    });
    const syntheticMaterialization = createSyntheticPluginMaterialization(manifest.id);
    const syntheticImmutableGenerationId = createSyntheticPluginImmutableGenerationId(manifest.id);
    const syntheticOccurrenceId = `test-occurrence:${syntheticImmutableGenerationId}`;
    const syntheticSourceCustody = Object.freeze({
        kind: 'development' as const,
        registeredRootId: `plugin-testkit:${manifest.id}`,
    });
    const syntheticAccountSourceCustody = Object.freeze({
        kind: 'account_release' as const, pluginId: manifest.id, version: manifest.version,
        archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
    });
    const defaultServices = actionTargets.size === 0 && fixtureContributorTargets.length === 0
        ? createPluginServices(defaultServicesFixture)
        : undefined;

    /**
     * The synthetic host owns the current materialization just as the daemon
     * runtime registry does. Action input never provides this identity.
     */
    function resolveCurrentPluginMaterializationRef(): PluginMachineMaterializationRefV1 | null {
        if (state !== 'active' || invocationLifetime.signal.aborted) return null;
        let materialization: PluginMachineMaterializationRefV1 | null;
        try {
            materialization = options.resolveCurrentPluginMaterializationRef === undefined
                ? syntheticMaterialization
                : options.resolveCurrentPluginMaterializationRef();
        } catch {
            return null;
        }
        const parsed = PluginMachineMaterializationRefV1Schema.safeParse(materialization);
        if (!parsed.success || parsed.data.pluginId !== manifest.id) return null;
        return Object.freeze(parsed.data);
    }

    /**
     * The synthetic host composes its fixed server identity with the same
     * target currentness/materialization resolver used for Action dispatch.
     * Neither Action input nor public testkit options can supply this origin.
     */
    function resolveCurrentPluginExecutionOrigin() {
        const materializationRef = resolveCurrentPluginMaterializationRef();
        if (!materializationRef) return null;
        const origin = PluginMachineMaterializationExecutionOriginV1Schema.safeParse({
            serverIdentityId: TESTKIT_SERVER_IDENTITY_ID,
            materializationRef,
        });
        if (!origin.success) return null;
        return Object.freeze({
            serverIdentityId: origin.data.serverIdentityId,
            materializationRef: Object.freeze({ ...origin.data.materializationRef }),
        });
    }

    try {
        const activationResult: unknown = await options.module.activate(registrationScope.api);
        if (activationResult !== undefined && typeof activationResult !== 'function') {
            throw new TypeError(`Plugin '${manifest.id}' test activate export must return void or one cleanup function`);
        }
        pluginCleanup = typeof activationResult === 'function'
            ? activationResult as PluginCleanup
            : null;
        for (const { account, scope } of accountRegistrationScopes) {
            const accountActivationResult: unknown = await options.module.activateAccount?.(scope.api, account);
            if (accountActivationResult !== undefined && typeof accountActivationResult !== 'function') {
                throw new TypeError(`Plugin '${manifest.id}' test Account activate export must return void or one cleanup function`);
            }
            if (typeof accountActivationResult === 'function') {
                const daemonCleanup = pluginCleanup;
                pluginCleanup = async () => {
                    try { await accountActivationResult(); } finally { await daemonCleanup?.(); }
                };
            }
        }
        registrations = Object.freeze([...registrationScope.commit(), ...accountRegistrationScopes.flatMap(({ scope }) => scope.commit())]);
        actionInvocations = new Map(
            registrations.flatMap((registration) => {
                if (registration.family !== 'actions') return [];
                const definition = actionDefinitions.get(registration.localId);
                if (!definition) return [];
                const inputParser = readPluginActionInputParser(registration.value);
                const resultParser = readPluginActionResultParser(registration.value);
                return [[registration.localId, createPluginActionInvocation({
                    pluginId: manifest.id,
                    localId: registration.localId,
                    declaration: definition,
                    ...(definition.inputSchema === undefined ? {} : { inputSchema: definition.inputSchema }),
                    ...(inputParser === undefined ? {} : { inputParser }),
                    ...(definition.resultSchema === undefined ? {} : { resultSchema: definition.resultSchema }),
                    ...(resultParser === undefined ? {} : { resultParser }),
                    occurrenceSignal: invocationLifetime.signal,
                    isCurrent: () => state === 'active',
                })] as const];
            }),
        );
        state = 'active';
    } catch (error) {
        state = 'failed';
        const cleanupErrors: unknown[] = [];
        try {
            await disposeRegistrationScopes();
        } catch (cleanupError) {
            cleanupErrors.push(cleanupError);
        }
        if (pluginCleanup) {
            try {
                await pluginCleanup();
            } catch (cleanupError) {
                cleanupErrors.push(cleanupError);
            }
            pluginCleanup = null;
        }
        if (cleanupErrors.length > 0) {
            throw new AggregateError(
                [error, ...cleanupErrors],
                `Plugin '${manifest.id}' test activation cleanup failed`,
            );
        }
        throw error;
    }

    async function dispose(): Promise<void> {
        if (disposalPromise) return disposalPromise;
        state = 'disposed';
        invocationLifetime.abort(new PluginError({
            code: 'plugin_action_generation_retired',
            message: `Plugin '${manifest.id}' test invocation lifetime was disposed`,
        }));
        for (const listener of currentnessListeners) {
            try {
                listener();
            } catch {
                // A fixture observer cannot break testkit retirement.
            }
        }
        currentnessListeners.clear();
        disposalPromise = (async () => {
            const errors: unknown[] = [];
            try { await actionObservations.dispose(); }
            catch (error) { errors.push(error); }
            try {
                await disposeRegistrationScopes();
            } catch (error) {
                errors.push(error);
            }
            const cleanup = pluginCleanup;
            pluginCleanup = null;
            try {
                await cleanup?.();
            } catch (error) {
                errors.push(error);
            }
            if (errors.length === 1) throw errors[0];
            if (errors.length > 1) {
                throw new AggregateError(errors, `Plugin '${manifest.id}' test cleanup failed`);
            }
        })();
        return disposalPromise;
    }

    function throwIfActionInvocationInactive(signal: AbortSignal): void {
        if (state !== 'active' || invocationLifetime.signal.aborted) {
            throw new PluginError({
                code: 'plugin_action_generation_retired',
                message: `Plugin '${manifest.id}' test action generation is no longer current`,
            });
        }
        if (signal.aborted) {
            throw new PluginError({
                code: 'plugin_action_aborted',
                message: 'Plugin action invocation was aborted',
            });
        }
    }

    function resolvePluginActionCaller(
        source: TestkitActionServiceSource,
    ): PluginActionCaller | null {
        const isAccount = actionDefinitions.get(source.localId)?.execution.target === 'account';
        const executionOrigin = isAccount ? null : resolveCurrentPluginExecutionOrigin();
        if (!isAccount && !executionOrigin) return null;
        const originSurface = source.surface === 'plugin'
            && source.caller?.kind === 'plugin'
            ? source.caller.originSurface
            : source.surface === 'plugin'
                ? undefined
                : source.surface;
        return Object.freeze({
            kind: 'plugin' as const,
            pluginId: manifest.id,
            contribution: Object.freeze({ id: source.localId, qualifiedId: source.qualifiedId }),
            occurrenceId: syntheticOccurrenceId,
            sourceCustody: isAccount ? syntheticAccountSourceCustody : syntheticSourceCustody,
            ...(executionOrigin === null ? {} : { materialization: executionOrigin.materializationRef, executionOrigin }),
            ...(originSurface === undefined ? {} : { originSurface }),
        });
    }

    function hasCurrentContributedActionCaller(
        source: TestkitActionServiceSource,
        caller: PluginActionCaller,
    ): boolean {
        const currentCaller = resolvePluginActionCaller(source);
        if (currentCaller === null) return false;

        const currentMaterialization = currentCaller.materialization;
        const callerMaterialization = caller.materialization;
        return currentCaller.occurrenceId === caller.occurrenceId
            && (actionDefinitions.get(source.localId)?.execution.target === 'account'
                ? currentMaterialization === undefined && callerMaterialization === undefined
                : currentMaterialization !== undefined
            && callerMaterialization !== undefined
            && arePluginMachineMaterializationRefsEqual(currentMaterialization, callerMaterialization));
    }

    function throwIfContributedActionCallerInactive(
        source: TestkitActionServiceSource,
        signal: AbortSignal,
        caller: PluginActionCaller,
    ): void {
        throwIfActionInvocationInactive(signal);
        if (!hasCurrentContributedActionCaller(source, caller)) {
            throw new PluginError({
                code: 'plugin_action_caller_unavailable',
                message: 'Plugin contributed Action caller materialization is no longer current',
            });
        }
    }

    function fixtureStaleGeneration(): PluginError {
        return new PluginError({
            code: 'plugin_generation_stale',
            message: `Plugin '${manifest.id}' test targeted-contribution fixture generation is no longer current`,
        });
    }

    function fixturePointMismatch(): PluginError {
        return new PluginError({
            code: 'plugin_targeted_contributions_target_mismatch',
            message: `Targeted contribution point does not belong to plugin '${manifest.id}'`,
        });
    }

    function fixtureUnavailable(): PluginError {
        return new PluginError({
            code: 'plugin_targeted_contributions_unavailable',
            message: `Plugin '${manifest.id}' test targeted-contribution fixture is unavailable`,
        });
    }

    function fixtureAborted(): PluginError {
        return new PluginError({
            code: 'plugin_targeted_contributions_aborted',
            message: 'Plugin test targeted-contribution fixture observation was aborted',
        });
    }

    function assertFixtureCurrent(signal?: AbortSignal): void {
        if (state !== 'active' || invocationLifetime.signal.aborted) {
            throw fixtureStaleGeneration();
        }
        if (signal?.aborted) throw fixtureAborted();
    }

    function readFixturePoint(
        point: TargetedContributionPointRef<unknown>,
    ): Readonly<{
        declaration: TestkitFixturePoint;
        protocol: TestkitFixtureProtocol;
    }> {
        assertFixtureCurrent();
        if (point.targetPluginId !== manifest.id) throw fixturePointMismatch();
        const declaration = fixturePointsForManifest(manifest).find((candidate) => (
            candidate.id === point.id
        ));
        const protocol = declaration?.protocols.find((candidate) => (
            sameFixtureProtocol(candidate, point.protocol)
        ));
        if (!declaration || !protocol) throw fixtureUnavailable();
        return Object.freeze({ declaration, protocol });
    }

    /**
     * Rehydrates the target's parser pairs from the parsed cold manifest
     * through the same Protocol owner used by CLI admission. Point refs stay
     * structural, so independently copied refs cannot carry hidden semantics.
     */
    function readFixtureOperationSemantics(
        protocol: TestkitFixtureProtocol,
    ): ReadonlyMap<string, RehydratedPluginContributionPointOperationV1> {
        const admitted = fixtureOperationSemantics.get(protocol);
        if (admitted) return admitted;
        const admittedProtocol = PluginContributionPointProtocolV1Schema.safeParse(protocol);
        if (!admittedProtocol.success) throw fixtureUnavailable();
        const semantics = rehydratePluginContributionPointSemanticsV1(admittedProtocol.data);
        if (!semantics) throw fixtureUnavailable();
        // The parsed manifest is immutable for this testkit occurrence, just
        // like a production admission. Retain its executable parser pairs,
        // not snapshots or handles: each read still checks currentness below.
        const operations = new Map(semantics.operations.map((operation) => [operation.role, operation]));
        fixtureOperationSemantics.set(protocol, operations);
        return operations;
    }

    function createFixtureOperationHandle(
        point: TargetedContributionPointRef<unknown>,
        declaration: TestkitFixtureContributionDeclaration,
        contributor: TestkitActionTarget,
        role: string,
        actionLocalId: PluginContributionLocalId,
        targetProtocol: RehydratedPluginContributionPointOperationV1,
    ): AdmittedTargetedOperationExecutionHandle {
        const identity = Object.freeze({
            target: Object.freeze({ pluginId: manifest.id }),
            point: Object.freeze({
                pointId: point.id,
                protocol: Object.freeze({
                    id: point.protocol.id,
                    version: point.protocol.version,
                }),
            }),
            contributor: Object.freeze({
                pluginId: contributor.pluginId,
                contributionId: declaration.id,
                occurrenceId: contributor.occurrenceId,
                sourceCustody: contributor.sourceCustody,
            }),
            role,
        });
        const handle = Object.freeze({ identity }) as unknown as AdmittedTargetedOperationExecutionHandle;
        admittedTargetedOperationBindings.set(handle, Object.freeze({
            action: Object.freeze({
                pluginId: contributor.pluginId,
                localId: actionLocalId,
            }),
            contributorOccurrenceId: contributor.occurrenceId,
            targetPluginId: manifest.id,
            targetOccurrenceId: syntheticOccurrenceId,
            targetProtocol,
        }));
        return handle;
    }

    /**
     * This deliberately stops at parsed structural declarations and active
     * testkit Action registrations. The CLI registry remains the only owner
     * of cold candidate admission, diagnostics, descriptor/surface semantics,
     * and catalog ordering.
     */
    function readTargetedContributionFixture(
        point: TargetedContributionPointRef<unknown>,
        signal?: AbortSignal,
    ): TargetedContributionSnapshot<PluginTestkitTargetedContributionFixtureEntry> {
        assertFixtureCurrent(signal);
        const targetPoint = readFixturePoint(point);
        const operationSemantics = readFixtureOperationSemantics(targetPoint.protocol);
        const contributions: PluginTestkitTargetedContributionFixtureEntry[] = [];

        for (const contributor of fixtureContributorTargets) {
            if (!contributor.isCurrent()) continue;
            const declarationsForPoint = fixtureContributionDeclarationsForManifest(contributor.manifest)
                .filter((candidate) => (
                    candidate.target.pluginId === manifest.id
                    && candidate.target.pointId === point.id
                ));
            if (targetPoint.declaration.maxContributionsPerContributor !== undefined
                && declarationsForPoint.length > targetPoint.declaration.maxContributionsPerContributor) {
                continue;
            }

            for (const declaration of declarationsForPoint) {
                if (!sameFixtureProtocol(declaration.protocol, point.protocol)) continue;
                const roles = Object.entries(declaration.operations);
                if (Object.entries(targetPoint.protocol.operations).some(([role, operation]) => (
                    operation.required && declaration.operations[role] === undefined
                ))) {
                    continue;
                }

                const actionBindings: Array<readonly [string, PluginContributionLocalId]> = [];
                let actionUnavailable = false;
                for (const [role, localId] of roles) {
                    const actionLocalId = localId as PluginContributionLocalId;
                    if (!contributor.isAdmittedActionAvailable(actionLocalId)) {
                        actionUnavailable = true;
                        break;
                    }
                    // Match cold production admission: an additive role from
                    // a newer contributor must still reference an admitted
                    // same-contributor Action, but an older target omits that
                    // role from its projected operation snapshot.
                    if (targetPoint.protocol.operations[role] === undefined) continue;
                    actionBindings.push([role, actionLocalId]);
                }
                if (actionUnavailable) continue;

                const operations = Object.freeze(Object.fromEntries(actionBindings.map(([role, actionLocalId]) => {
                    const targetProtocol = operationSemantics.get(role);
                    if (!targetProtocol) throw fixtureUnavailable();
                    return [
                        role,
                        createFixtureOperationHandle(
                            point,
                            declaration,
                            contributor,
                            role,
                            actionLocalId,
                            targetProtocol,
                        ),
                    ];
                })));
                contributions.push(Object.freeze({
                    contributor: Object.freeze({
                        pluginId: contributor.pluginId,
                        contributionId: declaration.id,
                        occurrenceId: contributor.occurrenceId,
                        sourceCustody: contributor.sourceCustody,
                    }),
                    protocol: Object.freeze({
                        id: declaration.protocol.id,
                        version: declaration.protocol.version,
                    }),
                    operations,
                }));
            }
        }

        assertFixtureCurrent(signal);
        return Object.freeze({
            occurrenceId: syntheticOccurrenceId,
            sourceCustody: syntheticSourceCustody,
            contributions: Object.freeze(contributions),
        });
    }

    /**
     * Fixture issuance deliberately selects a handle the structural fixture
     * already admitted. It never accepts a caller-provided Action or
     * generation, and it validates the private binding before returning the
     * original opaque object.
     */
    function issueAdmittedTargetedOperation<
        TContribution,
        TRole extends string,
    >(
        request: PluginTestkitAdmittedTargetedOperationRequest<TContribution, TRole>,
    ): PluginTestkitAdmittedTargetedOperation<TContribution, TRole> {
        const contributor = actionTargetsByTestkit.get(request.contributor.testkit);
        if (!contributor || !fixtureContributorTargets.includes(contributor)) {
            throw fixtureUnavailable();
        }
        const snapshot = readTargetedContributionFixture(request.point);
        const admitted = snapshot.contributions
            .map(readFixtureAdmittedContribution)
            .find((candidate) => candidate !== null
                && candidate.contributor.pluginId === contributor.pluginId
                && candidate.contributor.contributionId === request.contributor.contributionId
                && candidate.contributor.occurrenceId === contributor.occurrenceId);
        const operation = admitted?.operations[request.role];
        const binding = readAdmittedTargetedOperationBinding(operation);
        if (!operation || !binding
            || operation.identity.target.pluginId !== manifest.id
            || operation.identity.point.pointId !== request.point.id
            || !sameFixtureProtocol(operation.identity.point.protocol, request.point.protocol)
            || operation.identity.contributor.pluginId !== contributor.pluginId
            || operation.identity.contributor.contributionId !== request.contributor.contributionId
            || operation.identity.contributor.occurrenceId !== contributor.occurrenceId
            || operation.identity.role !== request.role
            || binding.contributorOccurrenceId !== contributor.occurrenceId
            || binding.targetPluginId !== manifest.id
            || binding.targetOccurrenceId !== syntheticOccurrenceId) {
            throw fixtureUnavailable();
        }
        return operation as PluginTestkitAdmittedTargetedOperation<TContribution, TRole>;
    }

    function readFixtureAdmittedContribution(
        value: unknown,
    ): TestkitFixtureAdmittedContribution | null {
        if (value === null || typeof value !== 'object') return null;
        const candidate = value as Readonly<Record<string, unknown>>;
        const contributor = candidate.contributor;
        const operations = candidate.operations;
        if (contributor === null || typeof contributor !== 'object'
            || operations === null || typeof operations !== 'object'
            || Array.isArray(operations)) {
            return null;
        }
        const contributorRecord = contributor as Readonly<Record<string, unknown>>;
        if (typeof contributorRecord.pluginId !== 'string'
            || typeof contributorRecord.contributionId !== 'string'
            || typeof contributorRecord.occurrenceId !== 'string') {
            return null;
        }
        return value as TestkitFixtureAdmittedContribution;
    }

    function createInvocationServices(
        invocationServices: PluginTestServicesFixture | undefined,
        source: TestkitActionServiceSource,
    ): PluginServices {
        const fixture = invocationServices === undefined
            ? defaultServicesFixture
            : { ...defaultServicesFixture, ...invocationServices };
        const actions = actionTargets.size === 0
            ? undefined
            : createTestkitActionsService(fixture, source);
        if (actions === undefined) {
            return invocationServices === undefined && defaultServices !== undefined
                ? defaultServices
                : createPluginServices(fixture);
        }
        return createPluginServices(fixture, actions);
    }

    function createTestkitActionsService(
        fixture: PluginTestServicesFixture,
        source: TestkitActionServiceSource,
    ): ActionsService {
        const fixtureActions = fixtureService(fixture, 'actions') as ActionsService;
        const executeContributed = async (
            action: PluginContributionRef,
            input: JsonValue,
            signal: AbortSignal,
            captureExecutionOrigin: boolean,
            expectedExecutionOrigin?: PluginMachineExecutionOriginV1,
            admittedTargetedOperation?: Readonly<{
                contributorOccurrenceId: string;
            }>,
            expectedExecutionRouting?: PluginMachineExecutionRoutingV1,
        ): Promise<TestkitActionTargetInvocationResult> => {
            const caller = resolvePluginActionCaller(source);
            if (!caller) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_caller_unavailable',
                    message: 'Plugin contributed Action calls require current host-stamped caller provenance',
                });
            }
            const target = actionTargets.get(action.pluginId);
            if (!target) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_unavailable',
                    message: `Plugin contributed Action target '${action.pluginId}' is unavailable`,
                });
            }
            // Like the host, the caller is admitted once before dispatch; a
            // settled effect is reported as it happened.
            throwIfContributedActionCallerInactive(source, signal, caller);
            return await target.invokeFromPlugin({
                ...(source.requestId === undefined ? {} : { requestId: source.requestId }),
                localId: action.localId,
                input,
                caller,
                ...(captureExecutionOrigin ? { captureExecutionOrigin: true as const } : {}),
                ...(expectedExecutionOrigin === undefined ? {} : { expectedExecutionOrigin }),
                ...(expectedExecutionRouting === undefined ? {} : { expectedExecutionRouting }),
                ...(admittedTargetedOperation === undefined
                    ? {}
                    : { admittedTargetedOperation }),
                signal,
            });
        };
        const requireCurrentAdmittedTargetedOperationBinding = (
            operation: unknown,
        ): TestkitAdmittedTargetedOperationBinding => {
            const binding = readAdmittedTargetedOperationBinding(operation);
            if (!binding || binding.targetPluginId !== manifest.id) {
                throw invalidAdmittedTargetedOperationHandle();
            }
            if (binding.targetOccurrenceId !== syntheticOccurrenceId) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_generation_retired',
                    message: 'Admitted targeted operation target generation is no longer current',
                });
            }
            return binding;
        };
        const execute = async (
            actionOrRef: string | PluginContributionRef,
            input: unknown,
            options?: ActionExecutionOptions,
        ): Promise<unknown> => {
            const signal = composeActionSignal(source.signal, options?.signal);
            throwIfActionInvocationInactive(signal);
            if (typeof actionOrRef === 'string') {
                return await fixtureActions.execute(actionOrRef as never, input as never, { ...options, signal });
            }

            const action = readPluginContributionRef(actionOrRef);
            if (!action) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_unavailable',
                    message: 'Plugin contributed Action target is invalid',
                });
            }
            const result = await executeContributed(action, input as JsonValue, signal, false);
            return result.value;
        };
        const executeWithExecutionOrigin = async (
            action: PluginContributionRef,
            input: JsonValue,
            options?: ContributedActionExecutionWithOriginOptions,
        ): Promise<ContributedActionExecutionWithOriginResult> => {
            const signal = composeActionSignal(source.signal, options?.signal);
            throwIfActionInvocationInactive(signal);
            const result = await executeContributed(
                action,
                input,
                signal,
                true,
                readExpectedExecutionOrigin(options?.expectedExecutionOrigin),
                undefined,
                readExpectedExecutionRouting(options?.expectedExecutionRouting),
            );
            if (!result.executionOrigin) {
                throw new PluginError({
                    code: 'plugin_action_execution_origin_unavailable',
                    message: 'Current target execution origin is unavailable',
                });
            }
            return Object.freeze({
                result: result.value ?? null,
                executionOrigin: result.executionOrigin,
            });
        };
        const executeAdmittedTargetedOperation = async <
            TInput extends JsonValue,
            TResult extends JsonValue | void,
        >(
            operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>,
            input: NoInfer<TInput>,
            options?: PluginCancellationOptions,
        ): Promise<TResult> => {
            const binding = requireCurrentAdmittedTargetedOperationBinding(operation);
            const signal = composeActionSignal(source.signal, options?.signal);
            throwIfActionInvocationInactive(signal);
            const result = await executeContributed(
                binding.action,
                parseAdmittedTargetedOperationInput(binding.targetProtocol, input),
                signal,
                false,
                undefined,
                Object.freeze({
                    contributorOccurrenceId: binding.contributorOccurrenceId,
                }),
            );
            return parseAdmittedTargetedOperationResult(
                binding.targetProtocol,
                result.value,
            ) as TResult;
        };
        const executeAdmittedTargetedOperationWithExecutionOrigin = async <
            TInput extends JsonValue,
            TResult extends JsonValue | void,
        >(
            operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>,
            input: NoInfer<TInput>,
            options?: ContributedActionExecutionWithOriginOptions,
        ): Promise<Readonly<{
            result: TResult;
            executionOrigin: PluginMachineExecutionOriginV1;
        }>> => {
            const binding = requireCurrentAdmittedTargetedOperationBinding(operation);
            const signal = composeActionSignal(source.signal, options?.signal);
            throwIfActionInvocationInactive(signal);
            const result = await executeContributed(
                binding.action,
                parseAdmittedTargetedOperationInput(binding.targetProtocol, input),
                signal,
                true,
                readExpectedExecutionOrigin(options?.expectedExecutionOrigin),
                Object.freeze({
                    contributorOccurrenceId: binding.contributorOccurrenceId,
                }),
                readExpectedExecutionRouting(options?.expectedExecutionRouting),
            );
            if (!result.executionOrigin) {
                throw new PluginError({
                    code: 'plugin_action_execution_origin_unavailable',
                    message: 'Current target execution origin is unavailable',
                });
            }
            return Object.freeze({
                result: parseAdmittedTargetedOperationResult(
                    binding.targetProtocol,
                    result.value,
                ) as TResult,
                executionOrigin: result.executionOrigin,
            });
        };
        return Object.freeze({
            async getCurrentExecutionRouting(options?: PluginCancellationOptions): Promise<PluginMachineExecutionRoutingV1 | null> {
                const signal = composeActionSignal(source.signal, options?.signal);
                if (signal.aborted || state !== 'active') return null;
                const caller = resolvePluginActionCaller(source);
                return caller?.executionOrigin === undefined ? null : Object.freeze(getPluginMachineExecutionRouting(caller.executionOrigin));
            },
            execute,
            async observe() {
                throw new PluginError({ code: 'plugin_action_read_observation_unavailable', message: 'Use the composed Action owner harness for dependency observation' });
            },
            executeAdmittedTargetedOperation,
            async observeAdmittedTargetedOperation() {
                throw new PluginError({ code: 'plugin_action_read_observation_unavailable', message: 'Use the composed Resource owner harness for dependency observation' });
            },
            executeWithExecutionOrigin,
            executeAdmittedTargetedOperationWithExecutionOrigin,
        }) as ActionsService;
    }

    async function invokeRegisteredAction(
        invocationOptions: TestkitRegisteredActionInvocation,
    ): Promise<JsonValue | null> {
        const preHandlerFailure = (input: Readonly<{
            code: string;
            message: string;
        }>): PluginError => invocationOptions.contributedTarget === true
            ? createPluginActionHandlerNotStartedError(input)
            : new PluginError(input);
        if (state !== 'active') {
            throw preHandlerFailure({
                code: invocationOptions.contributedTarget === true
                    ? 'plugin_action_generation_retired'
                    : 'plugin_testkit_disposed',
                message: `Plugin '${manifest.id}' testkit is ${state}`,
            });
        }
        const definition = actionDefinitions.get(invocationOptions.localId);
        if (invocationOptions.contributedTarget === true
            && !definition?.surfaces.includes('plugin')) {
            throw preHandlerFailure({
                code: 'plugin_action_unavailable',
                message: `Plugin Action '${manifest.id}/actions/${invocationOptions.localId}' is not available to plugin callers`,
            });
        }
        const handler = registrationValue(
            registrations,
            'actions',
            invocationOptions.localId,
        ) as ActionHandler | undefined;
        const invocation = actionInvocations.get(invocationOptions.localId);
        if (!handler || !invocation) {
            throw preHandlerFailure({
                code: 'plugin_action_undeclared_id',
                message: `Plugin '${manifest.id}' has no registered action '${invocationOptions.localId}'`,
            });
        }
        const messageAction = invocationOptions.messageAction === undefined
            ? undefined
            : Object.freeze(MessageActionAvailableSnapshotV1Schema.parse(invocationOptions.messageAction));
        const invokeHandler = async ({ input, qualifiedId, signal: invocationSignal }: PluginActionInvocationHandlerInput) => {
                // Installation uses canonical invocation admission; the observer
                // keeps a signal linked for its whole subscription lifetime.
                const observation = invocationOptions.observation;
                const signal = observation?.signal ?? invocationSignal;
                async function executeOrObserve<TContext>(actionHandler: (input: JsonValue, context: TContext) => JsonValue | void | Promise<JsonValue | void>, context: TContext) {
                    if (!observation) return await actionHandler(input, context);
                    const observer = readPluginActionReadObserver(actionHandler);
                    if (!definition || !pluginActionDeclarationIsReadOnlyForInput(definition, input) || !observer) {
                        throw new PluginError({ code: 'plugin_action_read_observation_unavailable', message: 'This Action does not declare an observable read' });
                    }
                    const subscription = await observer(input, observation.invalidate, context);
                    observation.subscribed(actionObservations.track(subscription, signal, observation.invalidate));
                    return null;
                }
                const invocationServices = createInvocationServices(invocationOptions.services, {
                    ...(invocationOptions.requestId === undefined ? {} : { requestId: invocationOptions.requestId }),
                    localId: invocationOptions.localId, qualifiedId, surface: invocationOptions.surface,
                    ...(invocationOptions.caller === undefined ? {} : { caller: invocationOptions.caller }),
                    ...(invocationOptions.sessionId === undefined ? {} : { sessionId: invocationOptions.sessionId }),
                    signal,
                });
                const commonContext = {
                    plugin: Object.freeze({ id: manifest.id, version: manifest.version }),
                    contribution: Object.freeze({ id: invocationOptions.localId, qualifiedId }),
                    surface: invocationOptions.surface,
                    invokedAtMs: Date.now(),
                    ...(invocationOptions.requestId === undefined ? {} : { requestId: invocationOptions.requestId }),
                    ...(invocationOptions.caller === undefined ? {} : { caller: invocationOptions.caller }),
                    signal,
                };
                if (definition?.execution.target === 'account') {
                    // The test host supplies only the portable public capability
                    // set. Machine services cannot accidentally make this test pass.
                    const accountHandler = handler as unknown as PluginAccountActionHandler;
                    const designBuilds = invocationOptions.services?.designBuilds ?? defaultServicesFixture.designBuilds;
                    const decideCanvasEditProposal = invocationOptions.services?.decideCanvasEditProposal ?? defaultServicesFixture.decideCanvasEditProposal;
                    return await executeOrObserve(accountHandler, Object.freeze({ ...commonContext,
                        ...(invocationOptions.agentCaller === undefined ? {} : { agentCaller: invocationOptions.agentCaller }),
                        ...(invocationOptions.authority === undefined ? {} : { authority: invocationOptions.authority }),
                        ...(invocationOptions.accountScope ? { accountScope: invocationOptions.accountScope } : {}),
                        ...(invocationOptions.sessionTargetsV1 ? { sessionTargetsV1: invocationOptions.sessionTargetsV1 } : {}),
                        services: Object.freeze({
                        http: invocationServices.http,
                        ...(designBuilds ? { designBuilds } : {}),
                            ...(decideCanvasEditProposal ? { decideCanvasEditProposal } : {}),
                        ...(invocationServices.growthPlacement ? { growthPlacement: invocationServices.growthPlacement } : {}),
                        ...(invocationServices.homeMedia ? { homeMedia: invocationServices.homeMedia } : {}),
                        secrets: invocationServices.secrets,
                        connectedAccounts: invocationServices.connectedAccounts,
                        machineProvisioners: invocationServices.machineProvisioners,
                        storage: Object.freeze({ get account() {
                            const account = invocationServices.storage.account;
                            if (!account) throw unavailableBoundaryError('plugin_test_service_unavailable', 'Account storage fixture is unavailable');
                            return account;
                        } }),
                        actions: Object.freeze({
                            get execute() { return invocationServices.actions.execute.bind(invocationServices.actions); },
                            get observe() { return invocationServices.actions.observe.bind(invocationServices.actions); },
                            get executeAdmittedTargetedOperation() { return invocationServices.actions.executeAdmittedTargetedOperation.bind(invocationServices.actions); },
                            get observeAdmittedTargetedOperation() { return invocationServices.actions.observeAdmittedTargetedOperation.bind(invocationServices.actions); },
                        }),
                        targetedContributions: invocationServices.targetedContributions,
                        settings: createPluginAccountActionSettingsService(invocationServices.settings),
                    }) }));
                }
                const context = Object.freeze({
                    ...commonContext,
                    invocationId: globalThis.crypto.randomUUID(),
                    ...(invocationOptions.requesterAccount ? { requesterAccount: Object.freeze({ ...invocationOptions.requesterAccount }) } : {}),
                    ...(invocationOptions.requesterSessionId === undefined ? {} : { requesterSessionId: invocationOptions.requesterSessionId }),
                    ...(invocationOptions.requesterTurnId === undefined ? {} : { requesterTurnId: invocationOptions.requesterTurnId }),
                    ...(invocationOptions.chosenMachine ? { chosenMachine: Object.freeze({ ...invocationOptions.chosenMachine }) } : {}),
                    ...(invocationOptions.agentCaller === undefined ? {} : { agentCaller: invocationOptions.agentCaller }),
                    ...(invocationOptions.authority ? { authority: invocationOptions.authority } : {}),
                    ...(invocationOptions.sessionId === undefined
                        ? {}
                        : { session: Object.freeze({ id: invocationOptions.sessionId }) }),
                    ...(messageAction === undefined ? {} : { messageAction }),
                    services: invocationServices,
                    ui: invocationOptions.presentation ?? defaultPresentation,
                });
                return await executeOrObserve(handler, context);
        };
        const prepared = invocation.prepare(invocationOptions.input, {
            ...(invocationOptions.signal ? { signal: invocationOptions.signal } : {}),
        });
        const dispatch = { handler: invokeHandler, ...(invocationOptions.signal ? { signal: invocationOptions.signal } : {}),
            ...(invocationOptions.retainResultAfterCallerCancellation ? { retainResultAfterCallerCancellation: true as const } : {}) };

        const result = prepared.kind === 'settled' ? prepared.result
            : invocationOptions.observation
                ? await prepared.observe(dispatch)
                : await prepared.invoke(dispatch);
        if (result.status === 'executed') return result.value;
        // The canonical projection carries the target's own `retryable` signal
        // and published payload, so an author's test observes the same failure
        // contract a real plugin-to-plugin call delivers.
        const errorData = {
            code: result.code,
            message: result.message,
            ...(result.status !== 'failed' || result.retryable === undefined
                ? {}
                : { retryable: result.retryable }),
            ...(result.status === 'failed'
                ? readPluginActionFailureAuthorPayload(result.data)
                : {}),
        };
        const hostProvedNotStarted = result.status === 'unavailable'
            && result.actionHandlerInvocation === 'notStarted';
        throw hostProvedNotStarted
            ? createPluginActionHandlerNotStartedError(errorData)
            : new PluginError(errorData);
    }

    const actionTarget = Object.freeze({
        pluginId: manifest.id,
        occurrenceId: syntheticOccurrenceId,
        sourceCustody: syntheticSourceCustody,
        manifest,
        isCurrent(): boolean {
            return state === 'active' && !invocationLifetime.signal.aborted;
        },
        subscribeCurrentness(listener: () => void): () => void {
            currentnessListeners.add(listener);
            return () => {
                currentnessListeners.delete(listener);
            };
        },
        isAdmittedActionAvailable(localId: PluginContributionLocalId): boolean {
            return state === 'active'
                && !invocationLifetime.signal.aborted
                && actionDefinitions.get(localId)?.surfaces.includes('plugin') === true
                && actionInvocations.has(localId);
        },
        async invokeFromPlugin(
            targetInvocation: TestkitActionTargetInvocation,
        ): Promise<TestkitActionTargetInvocationResult> {
            if (targetInvocation.admittedTargetedOperation !== undefined
                && (state !== 'active'
                    || invocationLifetime.signal.aborted
                    || targetInvocation.admittedTargetedOperation.contributorOccurrenceId
                        !== syntheticOccurrenceId)) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_generation_retired',
                    message: 'The admitted contributor generation is no longer current',
                });
            }
            const materialization = PluginMachineMaterializationRefV1Schema.safeParse(
                targetInvocation.caller.materialization,
            );
            const accountCaller = targetInvocation.caller.sourceCustody.kind === 'account_release'
                || targetInvocation.caller.sourceCustody.kind === 'bundled_first_party';
            if ((targetInvocation.caller.materialization === undefined && !accountCaller)
                || (targetInvocation.caller.materialization !== undefined && (!materialization.success
                    || materialization.data.pluginId !== targetInvocation.caller.pluginId))) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_caller_unavailable',
                    message: 'Plugin contributed Action calls require current host-stamped caller provenance',
                });
            }
            const requiresExecutionOrigin = targetInvocation.captureExecutionOrigin === true
                || targetInvocation.expectedExecutionOrigin !== undefined
                || targetInvocation.expectedExecutionRouting !== undefined;
            const beforeExecutionOrigin = requiresExecutionOrigin
                && actionDefinitions.get(targetInvocation.localId)?.execution.target === 'daemon'
                ? resolveCurrentPluginExecutionOrigin()
                : null;
            if (requiresExecutionOrigin && !beforeExecutionOrigin) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_execution_origin_unavailable',
                    message: 'Current target execution origin is unavailable',
                });
            }
            if (actionDefinitions.get(targetInvocation.localId)?.execution.target === 'daemon'
                && resolveCurrentPluginMaterializationRef() === null) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_machine_required',
                    message: 'This source Action requires an execution Machine',
                });
            }
            if (beforeExecutionOrigin !== null
                && ((targetInvocation.expectedExecutionOrigin !== undefined
                    && !arePluginMachineExecutionOriginsEqual(targetInvocation.expectedExecutionOrigin, beforeExecutionOrigin))
                    || (targetInvocation.expectedExecutionRouting !== undefined
                        && !arePluginMachineExecutionRoutingsEqual(
                            targetInvocation.expectedExecutionRouting,
                            getPluginMachineExecutionRouting(beforeExecutionOrigin),
                        )))) {
                throw createPluginActionHandlerNotStartedError({
                    code: 'plugin_action_execution_origin_mismatch',
                    message: 'Expected target execution origin does not match the current target',
                });
            }
            const value = await invokeRegisteredAction({
                ...(targetInvocation.requestId === undefined ? {} : { requestId: targetInvocation.requestId }),
                localId: targetInvocation.localId,
                input: targetInvocation.input,
                surface: 'plugin',
                signal: targetInvocation.signal,
                caller: targetInvocation.caller,
                contributedTarget: true,
            });
            // Like the host, origin is decided at admission; the settled effect
            // reports that admitted origin.
            if (!beforeExecutionOrigin) return Object.freeze({ value });
            return Object.freeze({ value, executionOrigin: beforeExecutionOrigin });
        },
    } satisfies TestkitActionTarget);

    const testkit: PluginTestkit = Object.freeze({
        registrations(): readonly PluginTestkitRegistration[] {
            return Object.freeze(registrations.flatMap(({ family, localId }) => (
                isPublicTestkitRegistrationFamily(family) ? [Object.freeze({ family, localId })] : []
            )));
        },
        registration<F extends keyof PluginTestkitRegistrationByFamily>(
            family: F,
            localId: PluginContributionLocalId,
        ): PluginTestkitRegistrationByFamily[F] | undefined {
            return registrationValue(registrations, family, localId);
        },
        async invokeAction(
            localId: PluginContributionLocalId,
            actionInput: JsonValue,
            invocationOptions: PluginTestkitInvokeActionOptions = {},
        ) {
            return await invokeRegisteredAction({
                ...invocationOptions,
                localId,
                input: actionInput,
                surface: invocationOptions.surface ?? 'cli',
            });
        },
        async observeAction(
            localId: PluginContributionLocalId,
            input: JsonValue,
            invalidate: PluginActionReadInvalidation,
            invocationOptions: PluginTestkitInvokeActionOptions = {},
        ): Promise<Disposable> {
            let subscription: Disposable | undefined;
            const signal = composeActionSignal(invocationLifetime.signal, invocationOptions.signal);
            await invokeRegisteredAction({
                ...invocationOptions,
                localId,
                input,
                surface: invocationOptions.surface ?? 'cli',
                signal,
                observation: { invalidate, signal, subscribed(value) { subscription = value; } },
            });
            if (!subscription) throw new PluginError({ code: 'plugin_action_read_observation_unavailable', message: 'Action observation was not installed' });
            return subscription;
        },
        readTargetedContributionFixture,
        issueAdmittedTargetedOperation,
        dispose,
    });
    actionTargetsByTestkit.set(testkit, actionTarget);
    if (contributesToSelf) {
        actionTargets.set(manifest.id, actionTarget);
        fixtureContributorTargets.push(actionTarget);
    }
    return testkit;
}
