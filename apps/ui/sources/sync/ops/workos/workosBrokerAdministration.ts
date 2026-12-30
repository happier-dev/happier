import {
    BrokerEntrySuccessV1Schema,
    BrokerJobSuccessV1Schema,
    HOME_BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_JOBS_PATH_V1,
    HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    sameBrokerOwnerV1,
    type BrokerJobV1,
    type BrokerScopedOwnerV1,
    type BrokerScopedEntryV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import {
    BrokerPermissionEnrollmentSuccessV1Schema,
    BrokerScopedPermissionV1Schema,
    computeBrokerPermissionDigestV1,
    createBrokerPermissionSigningInputV1,
    HOME_BROKER_PERMISSIONS_PATH_V1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    WORKOS_BROKER_ACTIONS,
    WORKOS_BROKER_HOME_PERMISSION_ACTIONS,
    WORKOS_BROKER_KEY_MODE,
    WORKOS_BROKER_PLATFORM_ACCOUNT_ID,
    WORKOS_BROKER_PLUGIN_ID,
    WORKOS_BROKER_SERVICE_ID,
    WORKOS_BROKER_SIGN_IN_MODE,
    WORKOS_BROKER_TEAM_MODE,
    WORKOS_BROKER_TEAM_PERMISSION_ACTIONS,
    WORKOS_PORTAL_ANSWER,
    WorkosBrokerPlatformBindingV1Schema,
    createWorkosPortalOperandContext,
    resolveWorkosAdminPortalReturnUrl,
    type WorkosBrokerConnectionV1,
    type WorkosBrokerPlatformBindingV1,
    type WorkosBrokerSignInLinkV1,
} from '@happier-dev/protocol/teams';
import { z } from 'zod/mini';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import {
    prepareInstalledScopedBrokerEntry,
    sealInstalledBrokerOperand,
    prepareInstalledScopedBrokerPress,
    withInstalledBrokerJobSigningSeed,
    type InstalledBrokerJobAuthority,
} from '@/sync/ops/actions/actionAccountAutomationArming';
import { bindUiBrokerAccount, connectedAccountBrokerFailure } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

const homeOwner = { kind: 'home' } as const;
const workosRef = {
    service: { pluginId: WORKOS_BROKER_PLUGIN_ID, localId: WORKOS_BROKER_SERVICE_ID },
    accountId: WORKOS_BROKER_PLATFORM_ACCOUNT_ID,
};
const portalUrlSchema = z.strictObject({ url: z.url({ protocol: /^https$/ }) });
type BoundBroker = Extract<ReturnType<typeof bindUiBrokerAccount>, { kind: 'bound' }>['broker'];

function captureWorkosAccount(scope: ServerAccountScope, signal?: AbortSignal) {
    const serverId = resolveServerProfileScopeIdForIdentifier(scope.serverId);
    return captureLazyActionAccountContext(serverId, signal, undefined, { ...scope, serverId });
}

async function enrollWorkosEntry(broker: BoundBroker, authority: InstalledBrokerJobAuthority, owner: BrokerScopedOwnerV1,
    authenticationModeId: string, settings: Record<string, JsonValue>, credentialValues: Record<string, string>, replaces?: string,
) {
    const prepared = await prepareInstalledScopedBrokerEntry(authority, {
        ...broker.pin,
        entry: { entryId: randomUUID(), entryVersion: 1, owner, ref: workosRef, authenticationModeId, destination: null, settings,
            ...(replaces ? { replaces } : {}) },
        secret: { credentialValues, configurationValues: {} },
    });
    if (!prepared) return connectedAccountBrokerFailure('broker_signer_unavailable');
    const answer = BrokerEntrySuccessV1Schema.safeParse(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, prepared.enrollment));
    if (!answer.success || answer.data.entryDigest !== prepared.entryDigest) return connectedAccountBrokerFailure('invalid_action_output');
    return prepared;
}

function pressWorkos(broker: BoundBroker, authority: InstalledBrokerJobAuthority,
    input: Readonly<{ actionId: BrokerJobV1['press']['request']['actionId']; operationId: string; entryDigest: string; body: JsonValue }>,
) {
    const { brokerId, proofLifetimeMs } = broker.pin;
    return prepareInstalledScopedBrokerPress(authority, { brokerId, proofLifetimeMs, actionId: input.actionId,
        operationId: input.operationId, entryDigest: input.entryDigest, input: input.body });
}

function requireBoundWorkosBroker(account: LazyActionAccountContext, signal?: AbortSignal,
    platform?: WorkosBrokerPlatformBindingV1,
): BoundBroker {
    const binding = bindUiBrokerAccount(account, signal);
    if (binding.kind !== 'bound' || (platform && (binding.broker.pin.homeId !== platform.homeId
        || binding.broker.pin.brokerId !== platform.brokerId))) {
        return connectedAccountBrokerFailure('workos_platform_unavailable');
    }
    return binding.broker;
}

async function grantWorkosPermission(broker: BoundBroker, authority: InstalledBrokerJobAuthority,
    entry: BrokerScopedEntryV1, entryDigest: string, actions: readonly BrokerJobV1['press']['request']['actionId'][],
) {
    const { homeId, brokerId } = broker.pin;
    const permission = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) => {
        const signingPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        if (signingPublicKey !== entry.ownerSigningPublicKey) return null;
        const scopedPermission = BrokerScopedPermissionV1Schema.parse({
            v: 1, homeId, brokerId, owner: entry.owner, permissionId: randomUUID(), entryDigest,
            signingPublicKey, actions: [...actions],
        });
        const signature = encodeBase64(await signAccountMlDsa65(
            createBrokerPermissionSigningInputV1(scopedPermission), seed, getRandomBytes,
        ), 'base64url');
        return { scopedPermission, signature };
    });
    if (!permission) return connectedAccountBrokerFailure('broker_signer_unavailable');
    const { permissionId } = permission.scopedPermission;
    const permissionDigest = computeBrokerPermissionDigestV1(permission.scopedPermission);
    const granted = BrokerPermissionEnrollmentSuccessV1Schema.safeParse(await broker.post(HOME_BROKER_PERMISSIONS_PATH_V1, permission));
    if (!granted.success || granted.data.permissionId !== permissionId || granted.data.permissionDigest !== permissionDigest) {
        return connectedAccountBrokerFailure('invalid_action_output');
    }
    return { permissionId, permissionDigest };
}

type WorkosPlatformEdit =
    | { kind: 'remove' }
    | { kind: 'save'; clientId: unknown; apiKey: string };

export async function editWorkosBrokerPlatform(input: Readonly<{
    scope: ServerAccountScope;
    readEdit: () => Promise<{ previous?: WorkosBrokerPlatformBindingV1 | null; edit: WorkosPlatformEdit }>;
}>): Promise<boolean> {
    const account = await captureWorkosAccount(input.scope);
    try {
        const custody = bindUiBrokerAccount(account);
        if (custody.kind !== 'bound') {
            if (custody.kind === 'unbound' && custody.matchesInstalledPin) {
                return connectedAccountBrokerFailure('workos_platform_unavailable');
            }
            return false;
        }
        const { broker } = custody;
        const { previous, edit } = await input.readEdit();
        const { homeId, brokerId } = broker.pin;
        if (previous && (previous.homeId !== homeId || previous.brokerId !== brokerId)) {
            return connectedAccountBrokerFailure('workos_platform_unavailable');
        }
        if (edit.kind === 'remove') {
            if (!previous) return false;
            const { entryDigest } = previous;
            const answer = BrokerEntrySuccessV1Schema.safeParse(await broker.post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, {
                v: 1, homeId, brokerId, owner: homeOwner, entryDigest,
            }));
            if (!answer.success || answer.data.entryDigest !== entryDigest) return connectedAccountBrokerFailure('invalid_action_output');
            return true;
        }

        const clientId = typeof edit.clientId === 'string' ? edit.clientId.trim() : '';
        const apiKey = edit.apiKey.trim();
        if (!clientId || !apiKey) return connectedAccountBrokerFailure('workos_platform_unavailable');
        if (previous) {
            const answer = BrokerEntrySuccessV1Schema.safeParse(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, {
                read: { v: 1, homeId, brokerId, owner: homeOwner, entryDigest: previous.entryDigest },
            }));
            if (!answer.success) return connectedAccountBrokerFailure('invalid_action_output');
            await enrollWorkosEntry(broker, await broker.authority(), homeOwner, WORKOS_BROKER_KEY_MODE,
                { clientId }, { apiKey }, answer.data.entryDigest);
        } else {
            await connectWorkosBrokerPlatform(broker, clientId, apiKey);
        }
        return true;
    } finally {
        account.dispose();
    }
}

async function connectWorkosBrokerPlatform(broker: BoundBroker, clientId: string, apiKey: string): Promise<WorkosBrokerPlatformBindingV1> {
    const authority = await broker.authority();
    const { homeId, brokerId } = broker.pin;
    const { entryDigest, signedEntry } = await enrollWorkosEntry(broker, authority, homeOwner,
        WORKOS_BROKER_KEY_MODE, { clientId }, { apiKey });
    const { permissionId, permissionDigest } = await grantWorkosPermission(
        broker, authority, signedEntry.entry, entryDigest, WORKOS_BROKER_HOME_PERMISSION_ACTIONS,
    );
    const job = await pressWorkos(broker, authority, { actionId: WORKOS_BROKER_ACTIONS.connectPlatform, operationId: randomUUID(),
        entryDigest, body: { owner: homeOwner, permissionId, permissionDigest } });
    if (!job) return connectedAccountBrokerFailure('broker_signer_unavailable');
    const answer = BrokerJobSuccessV1Schema.safeParse(await broker.post(HOME_BROKER_JOBS_PATH_V1, job));
    const active = answer.success ? WorkosBrokerPlatformBindingV1Schema.safeParse(answer.data.result) : null;
    if (!active?.success || active.data.homeId !== homeId || active.data.brokerId !== brokerId || active.data.clientId !== clientId
        || active.data.entryDigest !== entryDigest || active.data.permissionId !== permissionId || active.data.permissionDigest !== permissionDigest) {
        return connectedAccountBrokerFailure('invalid_action_output');
    }
    return active.data;
}

export type WorkosBrokerPortalAttempt = Readonly<{
    job: BrokerJobV1;
    open: (sealedAnswer: string) => Readonly<{ url: string }> | null;
    close: () => void;
}>;

export async function prepareWorkosBrokerPortal(input: Readonly<{
    scope: ServerAccountScope;
    teamId: string | null;
    connectionId: string;
    directorySourceId?: string;
    intent: 'sso' | 'dsync';
    displayName: string;
    binding: WorkosBrokerConnectionV1;
    signal?: AbortSignal;
}>): Promise<WorkosBrokerPortalAttempt> {
    const { scope, binding, signal } = input;
    const owner = input.teamId === null ? homeOwner : { kind: 'team' as const, teamId: input.teamId };
    if (!sameBrokerOwnerV1(binding.owner, owner)) return connectedAccountBrokerFailure('workos_organization_link_required');
    const account = await captureWorkosAccount(scope, signal);
    let answerKey: Uint8Array | undefined;
    let active = true;
    let retirement: ReturnType<typeof account.accountLifetime.onRetire> | undefined;
    function close() {
        if (!active) return;
        active = false;
        answerKey?.fill(0);
        retirement?.dispose();
        account.dispose();
    }
    retirement = account.accountLifetime.onRetire(close);
    let keepAttempt = false;
    try {
        const { platform, organization } = binding;
        const broker = requireBoundWorkosBroker(account, signal, platform);
        const returnUrl = resolveWorkosAdminPortalReturnUrl({
            webappBaseUrl: binding.webappBaseUrl, homeServerIdentityId: platform.homeId, teamId: input.teamId,
            connectionId: input.connectionId, purpose: 'workos_admin_portal',
            ...(input.intent === 'dsync' ? { directory: { sourceId: input.directorySourceId } } : {}),
        });
        if (!returnUrl) return connectedAccountBrokerFailure('identity_connection_invalid');
        const authority = await broker.authority();
        let entryDigest = binding.entryDigest ?? (owner.kind === 'home' && !organization ? platform.entryDigest : undefined);
        let teamPermission: Awaited<ReturnType<typeof grantWorkosPermission>> | undefined;
        if (!entryDigest) {
            if (organization || owner.kind !== 'team') return connectedAccountBrokerFailure('workos_organization_link_required');
            const { permissionId, permissionDigest, entryDigest: operatorEntryDigest } = platform;
            const enrollment = await enrollWorkosEntry(broker, authority, owner, WORKOS_BROKER_TEAM_MODE,
                { operator: { permissionId, permissionDigest, entryDigest: operatorEntryDigest } }, {});
            entryDigest = enrollment.entryDigest;
            teamPermission = await grantWorkosPermission(
                broker, authority, enrollment.signedEntry.entry, entryDigest, WORKOS_BROKER_TEAM_PERMISSION_ACTIONS,
            );
        }
        const operationId = randomUUID();
        answerKey = getRandomBytes(32);
        const { wrappingKey } = broker.pin;
        const operand = await sealInstalledBrokerOperand(wrappingKey, createWorkosPortalOperandContext(operationId, wrappingKey.keyId),
            { answerKey: encodeBase64(answerKey, 'base64url'), returnUrl });
        if (!operand) return connectedAccountBrokerFailure('workos_platform_unavailable');
        const intent = input.intent;
        const portal = { owner, intent, operand };
        const job = await pressWorkos(broker, authority, {
            operationId, entryDigest,
            actionId: organization ? WORKOS_BROKER_ACTIONS.createOrganizationPortal
                : owner.kind === 'home' ? WORKOS_BROKER_ACTIONS.setupHome : WORKOS_BROKER_ACTIONS.createTeamOrganization,
            body: organization ? { ...portal, ...organization } : { ...portal, name: input.displayName, ...(teamPermission ?? {}) },
        });
        if (!job || !active) return connectedAccountBrokerFailure('broker_signer_unavailable');
        signal?.throwIfAborted();
        keepAttempt = true;
        return {
            job, close,
            open: sealed => {
                if (!active || !answerKey || !account.accountLifetime.isCurrent()) { close(); return null; }
                return openBrokerAnswerV1(answerKey, operationId, WORKOS_PORTAL_ANSWER, sealed, portalUrlSchema);
            },
        };
    } finally {
        if (!keepAttempt) close();
    }
}

export type WorkosBrokerLinkSelection =
    | Readonly<{ action: 'bindConnection' | 'deleteConnection'; connectionId: string }>
    | Readonly<{ action: 'bindDirectory'; directoryId: string }>;

export async function prepareWorkosBrokerLinkPress(input: Readonly<{
    scope: ServerAccountScope;
    teamId: string | null;
    binding: WorkosBrokerConnectionV1;
    selection: WorkosBrokerLinkSelection;
    signal?: AbortSignal;
}>): Promise<BrokerJobV1> {
    const { scope, teamId, binding, selection, signal } = input;
    const { owner, organization, entryDigest, platform } = binding;
    const routeOwner = teamId === null ? homeOwner : { kind: 'team' as const, teamId };
    // The Home may offer a Team this exact directory from its shared organization.
    const sharedHomeDirectory = selection.action === 'bindDirectory' && teamId !== null && owner.kind === 'home';
    if (!organization || !entryDigest || (!sameBrokerOwnerV1(owner, routeOwner) && !sharedHomeDirectory)) {
        return connectedAccountBrokerFailure('workos_organization_link_required');
    }
    const account = await captureWorkosAccount(scope, signal);
    try {
        const broker = requireBoundWorkosBroker(account, signal, platform);
        const authority = await broker.authority();
        const operationId = randomUUID();
        let signIn: WorkosBrokerSignInLinkV1 | undefined;
        if (selection.action === 'bindConnection') {
            const returnUrl = binding.signInReturnUrl;
            if (!returnUrl) return connectedAccountBrokerFailure('workos_platform_unavailable');
            const { permissionId, permissionDigest, entryDigest: operatorEntryDigest } = platform;
            const signInBinding = { ...organization, bindOperationId: operationId, operatorEntryDigest,
                connectionId: selection.connectionId };
            const enrollment = await enrollWorkosEntry(broker, authority, owner, WORKOS_BROKER_SIGN_IN_MODE, {
                signIn: { [WORKOS_BROKER_ACTIONS.signIn]: { binding: signInBinding, returnUrl } },
                operator: { permissionId, permissionDigest, entryDigest: operatorEntryDigest },
            }, {});
            const permission = await grantWorkosPermission(broker, authority, enrollment.signedEntry.entry,
                enrollment.entryDigest, [WORKOS_BROKER_ACTIONS.signIn]);
            signIn = { ...permission, entryDigest: enrollment.entryDigest, binding: signInBinding };
        }
        const { action, ...target } = selection;
        const job = await pressWorkos(broker, authority, {
            actionId: WORKOS_BROKER_ACTIONS[action], operationId, entryDigest,
            body: { owner, ...organization, ...target, ...(signIn ? { signIn } : {}) },
        });
        if (!job) return connectedAccountBrokerFailure('broker_signer_unavailable');
        return job;
    } finally {
        account.dispose();
    }
}
