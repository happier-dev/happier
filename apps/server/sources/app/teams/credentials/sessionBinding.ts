import { SessionTeamCredentialBindingIntentsV1Schema, SessionTeamCredentialProviderModelSelectionV1Schema, encodeSessionTeamCredentialSlotKeyV1, readTeamDirectModelReasoningV1, type AssignedProviderModelCredentialBinding, type SessionTeamCredentialBindingIntentListV1, type SessionTeamCredentialSlotV1, type SessionTeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
    readManagedNativeCredentialTargetInTx,
    readManagedNativeCredentialTargetsInTx,
} from '@/app/machines/managed/credentialDeliveryAdmission';
import {
    ManagedMachineError,
    requireCurrentManagedMachineRowInTx,
    type StoredManagedMachine,
} from '@/app/machines/managed/managedRows';
import { isManagedMachineObservedAsleep } from '@/app/machines/managed/managedMachineProjection';
import { StoredSessionTeamCredentialNativeSelectionV1Schema, readSessionTeamCredentialNativeSelectionInTx, readSessionTeamCredentialNativeDeliveryRow,
    readSessionTeamCredentialNativeDeliveryInTx, readSessionTeamCredentialNativeSelectionsForManagedMachineInTx,
    readSessionTeamCredentialNativeSelectionsForManagedMachinesInTx,
    type StoredSessionTeamCredentialNativeSelectionV1,
    type SessionTeamCredentialNativeSelectionBinding, type SessionTeamCredentialNativeDeliveryBinding } from './nativeDeliveryRead';
import type { ManagedControllerCurrentnessV1, ManagedCredentialInstallInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { admitTeamCredentialSourceModelRowsV1 } from '@happier-dev/protocol/rpc/providers';
import { projectProviderBindingAuthorizationTicketReferenceV1 } from '@happier-dev/protocol/providers/grants/v1';
import { readTeamCredentialSessionUseRequirementV1, TeamCredentialRequestPolicyV1Schema, type TeamCredentialRequestPolicyV1, type PlannedSessionTeamCredentialContextV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { ProjectSourcesReadInputV1 } from '@happier-dev/protocol/projects/sources/projectSourceRefV1';
import { readProjectSourceCustodyInTx, resolveProjectSourceAccessInTx } from '@/app/projects/sources/projectSourceService';
import { readTeamCredentialApplicationProtocolForRequestKindV1, readTeamCredentialRequestProtocolKindForApplicationV1 } from '@happier-dev/protocol/rpc/providers';
import { isTeamCredentialModelAllowed, projectMemberReasoningEffort, projectTeamCredentialProviderModels } from './providerModelProjection';
import { type SessionTeamCredentialBindingRejectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { TEAM_CREDENTIAL_ROUTES_V1, type TeamCredentialRouteV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { readTeamConnectedAccountSessionGrantEnvelopeV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { computeTeamCredentialSourceMemberKeyV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { type TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import type { RequiredSessionTeamCredentialV1, SessionTeamCredentialBindingConsequenceV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import type { Tx } from "@/storage/inTx";
import type { Prisma } from "@prisma/client";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { assertSessionTeamReadableGrantInTx, SESSION_ACCESS_SESSION_BATCH_SIZE } from "@/app/session/access/sessionAccess";
import { putSessionAccessGrantInTx, sessionAccessGrantMutationCursorLockOptions } from "@/app/session/access/sessionAccessGrantService";
import { acquireSessionAccessTransitionCursorLocksInTx } from "@/app/session/access/sessionAccessTransitionEffects";
import {
    qualifySessionTeamAuthenticationInTx,
    qualifySessionTeamAuthenticationsInTx,
    type SessionAccessAuthentication,
} from "@/app/session/access/sessionAccessAuthentication";
import type { TeamAuthenticationQualificationV1 } from "@/app/auth/entry/qualifyTeamAuthentication";
import { resolveTeamCredentialBrokerMachineForSaveInTx } from "./brokerMachineEligibility";
import {
    readTeamCredentialBrokerPlacement,
    resolveTeamCredentialBrokerPlacementFingerprint,
    admitTeamCredentialBrokerMachineForResourceInTx,
    admitTeamCredentialBrokerPoolForBrokeredUseInTx,
    type TeamCredentialBrokerPlacementSelection,
} from "./brokerPlacementResolver";
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { fetchRepeatKey } from '@/storage/queue/repeatKey';
import { resolveTeamMembershipContextsInTx } from "../memberships/effectiveMembership";
import { readTeamCredentialDeliveryConfiguration } from "./resourceDeliveryRead";
import {
    resolveTeamCredentialEntitlementForResourceInTx,
    resolveTeamCredentialEntitlementsForResourcesInTx,
    TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
    type TeamCredentialEntitlementDecision,
} from "./resourceAccess";
import { filterTeamCredentialDirectPoolMembers } from "./sourceResolution";
import {
    resolveTeamCredentialResourceSourceInTx,
    resolveTeamCredentialResourceSourcesInTx,
    type TeamCredentialResourceSourceResolution,
} from "./resourceSourceResolver";
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { publishNativeCredentialPolicyChangesInTx } from './nativePolicyChanges';
import { projectTeamCredentialResourceDisplayNameForRecipient } from './privateLabels';

export type SessionTeamCredentialBindingRejection =
    SessionTeamCredentialBindingRejectionV1;

export type SessionTeamCredentialBindingWriteResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; reason: SessionTeamCredentialBindingRejection }>;

import { projectTeamCredentialBrokerAccountSource } from "./sourceResolution";

function key(slot: SessionTeamCredentialSlotV1): Uint8Array {
    return encodeSessionTeamCredentialSlotKeyV1(slot);
}

function persistedSlotKind(slot: SessionTeamCredentialSlotV1, deliveryMode: TeamCredentialRouteV1): string {
    return `${slot.kind}:${deliveryMode}`;
}

const SESSION_CREDENTIAL_OWNER_SELECT = { id: true, accountId: true, primaryTeamId: true } as const;

type SessionCredentialOwnerRow = Readonly<{ id: string; accountId: string; primaryTeamId: string | null }>;

function admitSessionBindingOwner(accountId: string, session: SessionCredentialOwnerRow | null) {
    if (!session) return { ok: false, reason: 'session_missing' } as const;
    if (session.accountId !== accountId) return { ok: false, reason: 'session_owner_mismatch' } as const;
    return { ok: true, primaryTeamId: session.primaryTeamId } as const;
}

async function admitSessionBindingOwnerInTx(
    tx: Tx,
    input: Readonly<{ sessionId: string; accountId: string }>,
    observedSession?: SessionCredentialOwnerRow,
) {
    const session = observedSession?.id === input.sessionId ? observedSession : await tx.session.findUnique({
        where: { id: input.sessionId }, select: SESSION_CREDENTIAL_OWNER_SELECT,
    });
    return admitSessionBindingOwner(input.accountId, session);
}

function existingSessionCredentialPolicy(
    tx: Tx,
    sessionId: string,
    primaryTeamId: string | null,
    allowsAccountShare = true,
): SessionTeamCredentialPolicyContext {
    const visibilityByTeamId = new Map<string, boolean>();
    return {
        primaryTeamId,
        allowsAccountShare,
        isVisibleToTeam: async (teamId) => {
            const cached = visibilityByTeamId.get(teamId);
            if (cached !== undefined) return cached;
            const visible = (await assertSessionTeamReadableGrantInTx({ tx, sessionId, teamId })).ok;
            visibilityByTeamId.set(teamId, visible);
            return visible;
        },
    };
}

type PreloadedSessionTeamCredentialValidation = Readonly<{
    resources: Map<string, SessionCredentialResourceRow>;
    entitlements: Map<string, TeamCredentialEntitlementDecision>;
    qualificationsByTeamId: ReadonlyMap<string, TeamAuthenticationQualificationV1>;
    sourcesByResourceId: Map<string, TeamCredentialResourceSourceResolution>;
}>;

/**
 * Sequentially resolves resource sources for a batch inside one Prisma tx
 * without issuing concurrent queries on the same transaction connection.
 */
async function resolveResourceSourcesSequentiallyInTx(
    tx: Tx,
    resources: readonly SessionCredentialResourceRow[],
): Promise<Map<string, TeamCredentialResourceSourceResolution>> {
    const byResourceId = new Map<string, TeamCredentialResourceSourceResolution>();
    const accountItems: Array<{ resourceId: string; custodianAccountId: string; source: TeamCredentialSourceBindingV1 }> = [];
    const poolItems: Array<{ resourceId: string; custodianAccountId: string; source: TeamCredentialSourceBindingV1 }> = [];
    const providerItems: Array<{ resourceId: string; custodianAccountId: string; source: TeamCredentialSourceBindingV1 }> = [];
    for (const resource of resources) {
        const parsed = readTeamCredentialSourceBinding(resource.sourceBindingJson);
        if (!parsed.success) continue;
        if (parsed.data.kind === "connected_account") {
            accountItems.push({ resourceId: resource.id, custodianAccountId: resource.custodianAccountId, source: parsed.data });
        } else if (parsed.data.kind === "connected_pool") {
            poolItems.push({ resourceId: resource.id, custodianAccountId: resource.custodianAccountId, source: parsed.data });
        } else {
            providerItems.push({ resourceId: resource.id, custodianAccountId: resource.custodianAccountId, source: parsed.data });
        }
    }
    for (const group of [providerItems, accountItems, poolItems]) {
        if (group.length === 0) continue;
        const resolved = await resolveTeamCredentialResourceSourcesInTx(
            tx,
            group.map(({ custodianAccountId, source }) => ({ custodianAccountId, source })),
        );
        group.forEach((item, idx) => {
            byResourceId.set(item.resourceId, resolved[idx]!);
        });
    }
    return byResourceId;
}

async function preloadSessionTeamCredentialValidationInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        resourceIds: readonly string[];
        authentication: SessionAccessAuthentication;
    }>,
): Promise<PreloadedSessionTeamCredentialValidation> {
    const resources = new Map<string, SessionCredentialResourceRow>();
    for (const chunk of portableQueryChunks({ values: input.resourceIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.teamCredentialResource.findMany({
            where: { id: { in: [...chunk] } },
            select: sessionCredentialResourceSelect(),
        });
        for (const row of rows) resources.set(row.id, row);
    }
    const loadedList = input.resourceIds
        .map((id) => resources.get(id))
        .filter((row): row is SessionCredentialResourceRow => row !== undefined);
    const entitlements = new Map<string, TeamCredentialEntitlementDecision>();
    let qualificationsByTeamId: ReadonlyMap<string, TeamAuthenticationQualificationV1> = new Map();
    let sourcesByResourceId = new Map<string, TeamCredentialResourceSourceResolution>();
    if (loadedList.length > 0) {
        const resolvedEntitlements = await resolveTeamCredentialEntitlementsForResourcesInTx(
            tx,
            loadedList.map((resource) => ({ resource, accountId: input.accountId })),
        );
        const entitledResources: SessionCredentialResourceRow[] = [];
        loadedList.forEach((resource, idx) => {
            const decision = resolvedEntitlements[idx]!;
            entitlements.set(resource.id, decision);
            if (decision.ok) entitledResources.push(resource);
        });
        if (entitledResources.length > 0) {
            const uniqueTeams = new Map<string, { id: string; authenticationPolicy: unknown }>();
            for (const resource of entitledResources) {
                if (resource.teamId !== null && resource.team && !uniqueTeams.has(resource.teamId)) {
                    uniqueTeams.set(resource.teamId, {
                        id: resource.teamId,
                        authenticationPolicy: resource.team.authenticationPolicy,
                    });
                }
            }
            qualificationsByTeamId = await qualifySessionTeamAuthenticationsInTx(tx, {
                accountId: input.accountId,
                teams: [...uniqueTeams.values()],
                authentication: input.authentication,
            });
            sourcesByResourceId = await resolveResourceSourcesSequentiallyInTx(tx, entitledResources);
        }
    }
    return { resources, entitlements, qualificationsByTeamId, sourcesByResourceId };
}

/** Persist accepted Session selection intent in the same transaction as its owner. */
export async function writeSessionTeamCredentialBindingsInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        intents: unknown;
        authentication: SessionAccessAuthentication | undefined;
        /** Verified ordinary Session birth context, never copied from Session input. */
        creationAuthorization?: ExternalActionExecutionAuthorizationBindingV1;
        teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
        sealedDirectModelGrant?: string;
        /** A verified Workflow step publication accepts the resource's current revision. */
        useCurrentWorkflowModelRevision?: boolean;
        /** Agent cutover owns the complete target witness set, including an empty set. */
        replaceExisting?: boolean;
    }>,
): Promise<SessionTeamCredentialBindingWriteResult> {
    const parsed = SessionTeamCredentialBindingIntentsV1Schema.safeParse(input.intents);
    if (!parsed.success || !input.sessionId) return { ok: false, reason: "invalid_input" };
    return writeParsedSessionTeamCredentialBindingsInTx(tx, {
        sessionId: input.sessionId,
        accountId: input.accountId,
        intents: parsed.data,
        authentication: input.authentication,
        creationAuthorization: input.creationAuthorization,
        teamVisibilityGrantConsent: input.teamVisibilityGrantConsent,
        sealedDirectModelGrant: input.sealedDirectModelGrant,
        replaceExisting: input.replaceExisting,
        useCurrentWorkflowModelRevision: input.useCurrentWorkflowModelRevision,
    });
}

export async function writeParsedSessionTeamCredentialBindingsInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        intents: SessionTeamCredentialBindingIntentListV1;
        authentication: SessionAccessAuthentication | undefined;
        creationAuthorization?: ExternalActionExecutionAuthorizationBindingV1;
        teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
        sealedDirectModelGrant?: string;
        replaceExisting?: boolean;
        useCurrentWorkflowModelRevision?: boolean;
    }>,
): Promise<SessionTeamCredentialBindingWriteResult> {
    // Giving up shared models stays possible with the feature off: only a write that chooses one needs it.
    if (input.intents.some((intent) => intent.resourceId !== null)
        && !await isServerFeatureEnabledForHome("teams.credentialResources", { tx })) {
        return { ok: false, reason: "feature_disabled" };
    }
    const session = await admitSessionBindingOwnerInTx(tx, input);
    if (!session.ok) return session;
    const policy = existingSessionCredentialPolicy(tx, input.sessionId, session.primaryTeamId);
    const existingNative = await readSessionTeamCredentialNativeSelectionInTx(tx, { sessionId: input.sessionId });
    const replacement = input.intents.find(intent => intent.slot.kind === 'provider_model');
    const reuseNative = existingNative.ok && replacement !== undefined && replacement.resourceId !== null
        && replacement.deliveryMode === 'vendor-native' && replacement.resourceId === existingNative.binding.resourceId
        && replacement.expectedResourceRevision === existingNative.binding.resourceRevision
        && isDeepStrictEqual(replacement.providerModelSelection, existingNative.binding.providerModelSelection)
        && (!replacement.nativeDelivery || isDeepStrictEqual(replacement.nativeDelivery, existingNative.binding.safeFacet));
    const nativeSelections = new Map<string, StoredSessionTeamCredentialNativeSelectionV1>();
    // Validate the complete batch before mutating any row. Callers may use a
    // successful transaction for other Session state, so a rejected binding
    // batch must never leave a partially-applied witness behind.
    if (input.teamVisibilityGrantConsent) {
        const firstIntent = input.intents[0];
        if (firstIntent?.resourceId == null) {
            return { ok: false, reason: "invalid_input" };
        }
        if (firstIntent.teamId !== undefined && firstIntent.teamId !== input.teamVisibilityGrantConsent.teamId) {
            return { ok: false, reason: "invalid_input" };
        }
    }
    const nonConsentResourceIds = input.authentication
        ? [...new Set(input.intents.flatMap((intent, index) =>
            intent.resourceId !== null && !(index === 0 && input.teamVisibilityGrantConsent)
                ? [intent.resourceId]
                : []))]
        : [];
    const preloaded = nonConsentResourceIds.length >= 2 && input.authentication
        ? await preloadSessionTeamCredentialValidationInTx(tx, {
            accountId: input.accountId,
            resourceIds: nonConsentResourceIds,
            authentication: input.authentication,
        })
        : undefined;
    const validatedResourceRouteByKey = new Map<
        string,
        Awaited<ReturnType<typeof validateAdmittedSessionTeamCredentialResourceInTx>>
    >();
    const retainedDirect = replacement?.resourceId != null && replacement.deliveryMode === 'direct'
        && !replacement.providerModelSelection?.application
        ? await tx.sessionTeamCredentialBinding.findFirst({
            where: { sessionId: input.sessionId, slotKind: persistedSlotKind(replacement.slot, 'direct'),
                slotKey: Buffer.from(key(replacement.slot)), resourceId: replacement.resourceId,
                resourceRevision: replacement.expectedResourceRevision },
            select: { nativeDeliveryJson: true },
        }) : null;
    let directSelection: SessionTeamCredentialProviderModelSelectionV1 | undefined;
    let acceptedWorkflowModelRevision: number | undefined;
    for (const [index, intent] of input.intents.entries()) {
        if (intent.resourceId === null) continue;
        if (!input.authentication) return { ok: false, reason: "authentication_required" };
        const bindingInput = {
            sessionId: input.sessionId,
            accountId: input.accountId,
            resourceId: intent.resourceId,
            expectedResourceRevision: input.useCurrentWorkflowModelRevision ? undefined : intent.expectedResourceRevision,
            deliveryMode: intent.deliveryMode,
            authentication: input.authentication,
        };
        const consent = index === 0 ? input.teamVisibilityGrantConsent : undefined;
        let resolved: Awaited<ReturnType<typeof validateAdmittedSessionTeamCredentialResourceInTx>>;
        if (consent) {
            resolved = await resolveRequiredTeamVisibilityInTx(tx, { ...bindingInput,
                consentTeamId: consent.teamId, requiredTeamCredential: intent }, session.primaryTeamId);
        } else {
            const validationKey = `${intent.resourceId}\u0000${intent.expectedResourceRevision}\u0000${intent.deliveryMode}`;
            const cached = validatedResourceRouteByKey.get(validationKey);
            if (cached !== undefined) {
                resolved = cached;
            } else {
                if (preloaded) {
                    const resource = preloaded.resources.get(intent.resourceId);
                    resolved = resource
                        ? await validateLoadedSessionTeamCredentialResourceInTx(
                            tx,
                            { ...bindingInput, policy },
                            resource,
                            preloaded.entitlements.get(intent.resourceId)!,
                            {
                                qualification: resource.teamId === null ? undefined : preloaded.qualificationsByTeamId.get(resource.teamId),
                                source: preloaded.sourcesByResourceId.get(resource.id),
                            },
                        )
                        : { ok: false, reason: "access_removed" };
                } else {
                    resolved = await validateAdmittedSessionTeamCredentialResourceInTx(tx, { ...bindingInput, policy });
                }
                validatedResourceRouteByKey.set(validationKey, resolved);
            }
        }
        const nextModel = intent.providerModelSelection;
        const previous = intent === replacement && retainedDirect?.nativeDeliveryJson
            ? SessionTeamCredentialProviderModelSelectionV1Schema.parse(JSON.parse(retainedDirect.nativeDeliveryJson)) : undefined;
        if (intent === replacement && intent.deliveryMode === 'direct' && resolved.ok
            && resolved.resource.requestPolicyJson !== null && !nextModel && !previous) {
            return { ok: false, reason: 'invalid_input' };
        }
        const retainedApplication = previous?.agentTargetKey === nextModel?.agentTargetKey ? previous?.application : undefined;
        const admitted = validateResolvedSessionTeamCredentialBindingIntent(resolved, nextModel && retainedApplication
            ? { ...intent, providerModelSelection: { ...nextModel, application: retainedApplication,
                executionMachineId: previous?.executionMachineId } } : intent);
        if (!admitted.ok) return admitted;
        if (input.useCurrentWorkflowModelRevision && resolved.ok) acceptedWorkflowModelRevision = resolved.resource.revision;
        if (input.sealedDirectModelGrant !== undefined && resolved.ok
            && !matchesAdmittedDirectGrantSource(resolved, input.sealedDirectModelGrant)) {
            return { ok: false, reason: 'source_replaced_or_missing' };
        }
        if (admitted.directSelection !== undefined) directSelection = admitted.directSelection;
        if (intent.deliveryMode === 'vendor-native') {
            if (!resolved.ok || intent.slot.kind !== 'provider_model') return { ok: false, reason: 'invalid_input' };
            const selection = StoredSessionTeamCredentialNativeSelectionV1Schema.shape.providerSelection.safeParse(intent.providerModelSelection);
            if (!selection.success || (!reuseNative && intent.nativeDelivery)) return { ok: false, reason: 'invalid_input' };
            const target = await readManagedNativeCredentialTargetInTx(tx, { accountId: input.accountId,
                executionMachineId: selection.data.executionMachineId, resourceCustodianAccountId: resolved.custodianAccountId });
            if (!target || (reuseNative && existingNative.ok && (target.machine.id !== existingNative.binding.managedId
                || target.machine.controllerInstallationId !== existingNative.binding.safeFacet.controllerInstallationId
                || target.guest.installationId !== existingNative.binding.safeFacet.guestInstallationId))) {
                return { ok: false, reason: 'invalid_input' };
            }
            if (!reuseNative) {
                const birth = input.creationAuthorization;
                if (birth && (birth.actionId !== 'session.spawn_new' || birth.accountId !== input.accountId
                    || birth.serverIdentityId !== target.machine.homeId || birth.machineId !== target.guest.machineId
                    || birth.installationId !== target.guest.installationId || birth.target.kind !== 'machine'
                    || birth.target.machineId !== target.guest.machineId)) return { ok: false, reason: 'invalid_input' };
                const placeholder = `happier_native_${randomBytes(32).toString('base64url')}`;
                nativeSelections.set(intent.resourceId, { providerSelection: selection.data, placeholder,
                    ...(birth ? { creationAuthorization: { serverIdentityId: birth.serverIdentityId,
                        requestId: birth.requestId, requestEnvelopeDigest: birth.requestEnvelopeDigest,
                        machineId: birth.machineId, installationId: birth.installationId } } : {}),
                    safeFacet: { managedId: target.machine.id, controllerInstallationId: target.controller.installationId,
                        guestInstallationId: target.guest.installationId, bindingKey: randomUUID(),
                        placeholderRef: createHash('sha256').update(placeholder).digest('base64url'),
                        ...selection.data.nativeSource } });
            }
        }
    }
    if (input.teamVisibilityGrantConsent) {
        if (!input.authentication) return { ok: false, reason: "authentication_required" };
        const grant = await putSessionAccessGrantInTx(tx, {
            actorAccountId: input.accountId, sessionId: input.sessionId,
            subject: { kind: "team", teamId: input.teamVisibilityGrantConsent.teamId },
            grant: { accessLevel: "edit", canApprovePermissions: false },
            authentication: input.authentication,
        });
        if (!grant.ok) return { ok: false, reason: "access_removed" };
    }
    if (!reuseNative && (input.replaceExisting || replacement)) {
        await publishNativeCredentialPolicyChangesInTx(tx, { sessionIds: [input.sessionId] });
    }
    if (input.replaceExisting) {
        await tx.sessionTeamCredentialBinding.deleteMany({ where: { sessionId: input.sessionId,
            ...(reuseNative ? { slotKind: { not: 'provider_model:vendor-native' } } : {}) } });
    }
    type NetSlotEffect =
        | Readonly<{ kind: 'delete'; slotKey: Uint8Array<ArrayBuffer> }>
        | Readonly<{
            kind: 'set';
            slotKind: string;
            slotKey: Uint8Array<ArrayBuffer>;
            resourceId: string;
            resourceRevision: number;
            nativeManagedId: string | null;
            nativeDeliveryJson: string | null;
        }>;
    const slotEffects = new Map<string, NetSlotEffect>();
    for (const intent of input.intents) {
        const slotKey: Uint8Array<ArrayBuffer> = Uint8Array.from(key(intent.slot));
        const hexKey = Buffer.from(slotKey).toString('hex');
        if (intent.resourceId === null) {
            slotEffects.set(hexKey, { kind: 'delete', slotKey });
        } else {
            if (intent.deliveryMode === 'vendor-native' && reuseNative) continue;
            const native = intent.deliveryMode === 'vendor-native' ? nativeSelections.get(intent.resourceId) : undefined;
            slotEffects.set(hexKey, {
                kind: 'set',
                slotKind: persistedSlotKind(intent.slot, intent.deliveryMode),
                slotKey,
                resourceId: intent.resourceId,
                resourceRevision: acceptedWorkflowModelRevision ?? intent.expectedResourceRevision,
                nativeManagedId: native?.safeFacet.managedId ?? null,
                // The slot kind identifies the payload. Direct retains Home's complete selection in the existing row.
                nativeDeliveryJson: native ? JSON.stringify(native) : intent.deliveryMode !== 'vendor-native' && intent.providerModelSelection
                    ? JSON.stringify(directSelection ?? { agentTargetKey: intent.providerModelSelection.agentTargetKey,
                        modelId: intent.providerModelSelection.modelId })
                    : intent === replacement ? retainedDirect?.nativeDeliveryJson ?? null : null,
            });
        }
    }
    if (input.replaceExisting) {
        if (reuseNative && slotEffects.size > 0) {
            const touchedSlotKeys = [...slotEffects.values()].map((effect) => effect.slotKey);
            for (const chunk of portableQueryChunks({ values: touchedSlotKeys, bindingsPerValue: 1, fixedBindings: 3 })) {
                await tx.sessionTeamCredentialBinding.deleteMany({
                    where: {
                        sessionId: input.sessionId,
                        slotKind: 'provider_model:vendor-native',
                        slotKey: { in: [...chunk] },
                    },
                });
            }
        }
        const toCreate = [...slotEffects.values()]
            .filter((effect): effect is Extract<NetSlotEffect, { kind: 'set' }> => effect.kind === 'set')
            .map((effect) => ({
                sessionId: input.sessionId,
                slotKind: effect.slotKind,
                slotKey: effect.slotKey,
                resourceId: effect.resourceId,
                resourceRevision: effect.resourceRevision,
                nativeManagedId: effect.nativeManagedId,
                nativeDeliveryJson: effect.nativeDeliveryJson,
            }));
        for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 7 })) {
            await tx.sessionTeamCredentialBinding.createMany({ data: [...chunk] });
        }
    } else if (slotEffects.size > 0) {
        const deleteSlotKeys: Uint8Array<ArrayBuffer>[] = [];
        const setEffects: Array<readonly [string, Extract<NetSlotEffect, { kind: 'set' }>]> = [];
        for (const [hexKey, effect] of slotEffects) {
            if (effect.kind === 'delete') deleteSlotKeys.push(effect.slotKey);
            else setEffects.push([hexKey, effect]);
        }
        for (const chunk of portableQueryChunks({ values: deleteSlotKeys, bindingsPerValue: 1, fixedBindings: 2 })) {
            await tx.sessionTeamCredentialBinding.deleteMany({
                where: { sessionId: input.sessionId, slotKey: { in: [...chunk] } },
            });
        }
        if (setEffects.length > 0) {
            const existingByHexKey = new Map<string, Array<{
                slotKind: string;
                slotKey: Uint8Array<ArrayBuffer>;
                resourceId: string;
                resourceRevision: number;
                nativeManagedId: string | null;
                nativeDeliveryJson: string | null;
            }>>();
            for (const chunk of portableQueryChunks({
                values: setEffects.map(([, effect]) => effect.slotKey),
                bindingsPerValue: 1,
                fixedBindings: 2,
            })) {
                const existingRows = await tx.sessionTeamCredentialBinding.findMany({
                    where: { sessionId: input.sessionId, slotKey: { in: [...chunk] } },
                    select: {
                        slotKind: true,
                        slotKey: true,
                        resourceId: true,
                        resourceRevision: true,
                        nativeManagedId: true,
                        nativeDeliveryJson: true,
                    },
                });
                for (const row of existingRows) {
                    const slotKeyBytes: Uint8Array<ArrayBuffer> = Uint8Array.from(row.slotKey);
                    const hexKey = Buffer.from(slotKeyBytes).toString('hex');
                    const list = existingByHexKey.get(hexKey);
                    const normalized = { ...row, slotKey: slotKeyBytes };
                    if (list) list.push(normalized);
                    else existingByHexKey.set(hexKey, [normalized]);
                }
            }
            const mismatchedDeletes: Array<{ slotKind: string; slotKey: Uint8Array<ArrayBuffer> }> = [];
            const toCreate: Array<{
                sessionId: string;
                slotKind: string;
                slotKey: Uint8Array<ArrayBuffer>;
                resourceId: string;
                resourceRevision: number;
                nativeManagedId: string | null;
                nativeDeliveryJson: string | null;
            }> = [];
            const toUpdate: Array<Extract<NetSlotEffect, { kind: 'set' }>> = [];
            for (const [hexKey, effect] of setEffects) {
                const existingList = existingByHexKey.get(hexKey) ?? [];
                let matchedRow: (typeof existingList)[number] | undefined;
                for (const existing of existingList) {
                    if (existing.slotKind === effect.slotKind) matchedRow = existing;
                    else mismatchedDeletes.push({ slotKind: existing.slotKind, slotKey: existing.slotKey });
                }
                if (!matchedRow) {
                    toCreate.push({
                        sessionId: input.sessionId,
                        slotKind: effect.slotKind,
                        slotKey: effect.slotKey,
                        resourceId: effect.resourceId,
                        resourceRevision: effect.resourceRevision,
                        nativeManagedId: effect.nativeManagedId,
                        nativeDeliveryJson: effect.nativeDeliveryJson,
                    });
                } else if (
                    matchedRow.resourceId !== effect.resourceId
                    || matchedRow.resourceRevision !== effect.resourceRevision
                    || matchedRow.nativeManagedId !== effect.nativeManagedId
                    || matchedRow.nativeDeliveryJson !== effect.nativeDeliveryJson
                ) {
                    toUpdate.push(effect);
                }
            }
            for (const chunk of portableQueryChunks({ values: mismatchedDeletes, bindingsPerValue: 2, fixedBindings: 2 })) {
                await tx.sessionTeamCredentialBinding.deleteMany({
                    where: { sessionId: input.sessionId, OR: [...chunk] },
                });
            }
            for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 7 })) {
                await tx.sessionTeamCredentialBinding.createMany({ data: [...chunk] });
            }
            const rawTx = tx as Partial<Pick<Tx, "$executeRaw">>;
            if (toUpdate.length > 1 && typeof rawTx.$executeRaw === "function") {
                const { sql, identifier } = storageSql();
                const table = identifier("SessionTeamCredentialBinding");
                const sessionIdCol = identifier("sessionId");
                const slotKindCol = identifier("slotKind");
                const slotKeyCol = identifier("slotKey");
                const resourceIdCol = identifier("resourceId");
                const resourceRevisionCol = identifier("resourceRevision");
                const nativeManagedIdCol = identifier("nativeManagedId");
                const nativeDeliveryJsonCol = identifier("nativeDeliveryJson");
                const updatedAtCol = identifier("updatedAt");
                const now = new Date();
                // Up to 4 CASE columns (3 binds/row each) + 2 WHERE binds/row = 14 binds/row; 2 fixed binds.
                for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 14, fixedBindings: 2 })) {
                    const resourceIdCases = sql.join(
                        chunk.map(effect => sql.sql`WHEN (${slotKindCol} = ${effect.slotKind} AND ${slotKeyCol} = ${effect.slotKey}) THEN ${effect.resourceId}`),
                        " ",
                    );
                    const resourceRevisionCases = sql.join(
                        chunk.map(effect => sql.sql`WHEN (${slotKindCol} = ${effect.slotKind} AND ${slotKeyCol} = ${effect.slotKey}) THEN ${effect.resourceRevision}`),
                        " ",
                    );
                    const hasNativeManagedId = chunk.some(effect => effect.nativeManagedId !== null);
                    const nativeManagedIdExpr = hasNativeManagedId
                        ? sql.sql`CASE ${sql.join(
                            chunk.map(effect => sql.sql`WHEN (${slotKindCol} = ${effect.slotKind} AND ${slotKeyCol} = ${effect.slotKey}) THEN ${effect.nativeManagedId}`),
                            " ",
                        )} ELSE ${nativeManagedIdCol} END`
                        : sql.sql`NULL`;
                    const hasNativeDeliveryJson = chunk.some(effect => effect.nativeDeliveryJson !== null);
                    const nativeDeliveryJsonExpr = hasNativeDeliveryJson
                        ? sql.sql`CASE ${sql.join(
                            chunk.map(effect => sql.sql`WHEN (${slotKindCol} = ${effect.slotKind} AND ${slotKeyCol} = ${effect.slotKey}) THEN ${effect.nativeDeliveryJson}`),
                            " ",
                        )} ELSE ${nativeDeliveryJsonCol} END`
                        : sql.sql`NULL`;
                    const predicates = sql.join(
                        chunk.map(effect => sql.sql`(${slotKindCol} = ${effect.slotKind} AND ${slotKeyCol} = ${effect.slotKey})`),
                        " OR ",
                    );
                    await rawTx.$executeRaw(sql.sql`
                        UPDATE ${table}
                        SET ${resourceIdCol} = CASE ${resourceIdCases} ELSE ${resourceIdCol} END,
                            ${resourceRevisionCol} = CASE ${resourceRevisionCases} ELSE ${resourceRevisionCol} END,
                            ${nativeManagedIdCol} = ${nativeManagedIdExpr},
                            ${nativeDeliveryJsonCol} = ${nativeDeliveryJsonExpr},
                            ${updatedAtCol} = ${now}
                        WHERE ${sessionIdCol} = ${input.sessionId} AND (${predicates})
                    `);
                }
            } else {
                for (const effect of toUpdate) {
                    await tx.sessionTeamCredentialBinding.update({
                        where: {
                            sessionId_slotKind_slotKey: {
                                sessionId: input.sessionId,
                                slotKind: effect.slotKind,
                                slotKey: effect.slotKey,
                            },
                        },
                        data: {
                            resourceId: effect.resourceId,
                            resourceRevision: effect.resourceRevision,
                            nativeManagedId: effect.nativeManagedId,
                            nativeDeliveryJson: effect.nativeDeliveryJson,
                        },
                        select: { sessionId: true },
                    });
                }
            }
        }
    }
    return { ok: true };
}

export async function readSessionTeamCredentialBindingInTx(
    tx: Tx,
    input: Readonly<{ sessionId: string; slot: SessionTeamCredentialSlotV1; deliveryMode: TeamCredentialRouteV1 }>,
): Promise<Readonly<{ resourceId: string; resourceRevision: number; deliveryMode: TeamCredentialRouteV1 } | null>> {
    const row = await tx.sessionTeamCredentialBinding.findUnique({
        where: { sessionId_slotKind_slotKey: {
            sessionId: input.sessionId, slotKind: persistedSlotKind(input.slot, input.deliveryMode), slotKey: Buffer.from(key(input.slot)),
        } },
        select: { resourceId: true, resourceRevision: true },
    });
    return row ? { ...row, deliveryMode: input.deliveryMode } : null;
}

/** Every delivery route's binding of one slot, in one read (one row per route at most). */
export async function readSessionTeamCredentialBindingsForSlotInTx(
    tx: Tx,
    input: Readonly<{ sessionId: string; slot: SessionTeamCredentialSlotV1; deliveryModes: readonly TeamCredentialRouteV1[] }>,
): Promise<ReadonlyArray<Readonly<{ resourceId: string; resourceRevision: number; deliveryMode: TeamCredentialRouteV1 }>>> {
    const modeBySlotKind = new Map(input.deliveryModes.map(deliveryMode => [persistedSlotKind(input.slot, deliveryMode), deliveryMode]));
    const rows = await tx.sessionTeamCredentialBinding.findMany({
        where: { sessionId: input.sessionId, slotKind: { in: [...modeBySlotKind.keys()] }, slotKey: Buffer.from(key(input.slot)) },
        select: { slotKind: true, resourceId: true, resourceRevision: true },
    });
    return input.deliveryModes.flatMap(deliveryMode => rows
        .filter(row => modeBySlotKind.get(row.slotKind) === deliveryMode)
        .map(row => ({ resourceId: row.resourceId, resourceRevision: row.resourceRevision, deliveryMode })));
}

export async function readSessionProviderModelTeamCredentialBindingsInTx(tx: Tx, sessionId: string) {
    return readSessionTeamCredentialBindingsForSlotInTx(tx, {
        sessionId,
        slot: { kind: "provider_model" },
        deliveryModes: TEAM_CREDENTIAL_ROUTES_V1,
    });
}

/** Only authenticated source-custodian RPC evidence can turn pending into prepared. */
export async function stampSessionTeamCredentialNativeDeliveryInTx(tx: Tx, input: Readonly<{
    sessionId: string; accountId: string; response: unknown; authentication: SessionAccessAuthentication;
}>): Promise<import('./nativeDeliveryRead').SessionTeamCredentialNativeDeliveryRead> {
    const read = await readSessionTeamCredentialNativeSelectionInTx(tx, input);
    if (!read.ok) return read;
    const accepted = read.binding;
    if (accepted.accountId !== input.accountId) return { ok: false, code: 'resource_changed' };
    const current = await validateExistingSessionTeamCredentialResourceInTx(tx, { sessionId: input.sessionId,
        accountId: input.accountId, resourceId: accepted.resourceId, expectedResourceRevision: accepted.resourceRevision,
        deliveryMode: 'vendor-native', authentication: input.authentication });
    if (!current.ok || current.sourceBinding.kind !== 'provider_connection') return { ok: false, code: 'resource_changed' };
    const target = await readManagedNativeCredentialTargetInTx(tx, { accountId: input.accountId,
        executionMachineId: accepted.providerModelSelection.executionMachineId,
        resourceCustodianAccountId: current.custodianAccountId });
    if (!target || target.machine.id !== accepted.managedId
        || target.machine.controllerInstallationId !== accepted.safeFacet.controllerInstallationId
        || target.guest.installationId !== accepted.safeFacet.guestInstallationId) return { ok: false, code: 'resource_changed' };
    const sourceBinding = current.sourceBinding;
    const admitted = admitTeamCredentialSourceModelRowsV1(input.response);
    if (admitted.status !== 'success') return { ok: false, code: 'resource_changed' };
    const selected = admitted.rows.filter(({ group, row }) => group.connectionId === sourceBinding.connectionId
        && group.sourceAuthority?.connectionSecurityFingerprint === sourceBinding.connectionSecurityFingerprint
        && row.ref.modelId === accepted.providerModelSelection.modelId
        && isDeepStrictEqual(row.application, accepted.providerModelSelection.application));
    if (selected.length !== 1) return { ok: false, code: 'resource_changed' };
    const observed = selected[0]!;
    const source = observed.row.nativeSource;
    if (!source) return { ok: false, code: 'resource_unavailable' };
    const ticket = source.authorizationTicket;
    if (observed.sourceRevision !== accepted.safeFacet.sourceRevision
        || source.providerTicket !== accepted.safeFacet.providerTicket
        || source.providerTicket !== projectProviderBindingAuthorizationTicketReferenceV1(ticket)
        || ticket.machineId !== target.machine.controllerMachineId
        || ticket.connectionId !== sourceBinding.connectionId
        || ticket.connectionRevision !== observed.group.connectionRevision
        || ticket.connectionSecurityFingerprint !== sourceBinding.connectionSecurityFingerprint) return { ok: false, code: 'resource_changed' };
    const resource = await tx.teamCredentialResource.findUnique({ where: { id: accepted.resourceId },
        select: { teamId: true, requestPolicyJson: true } });
    if (!resource || resource.teamId === null) return { ok: false, code: 'resource_changed' };
    let allowedModelIds: readonly string[] | null = null;
    if (resource.requestPolicyJson !== null) {
        let decoded: unknown;
        try { decoded = JSON.parse(resource.requestPolicyJson); } catch { return { ok: false, code: 'resource_changed' }; }
        const policy = TeamCredentialRequestPolicyV1Schema.safeParse(decoded);
        if (!policy.success) return { ok: false, code: 'resource_changed' };
        allowedModelIds = policy.data.allowedModelIds;
    }
    const projection = projectTeamCredentialProviderModels({ response: input.response, resourceId: accepted.resourceId,
        resourceRevision: accepted.resourceRevision, teamId: resource.teamId, agentTargetKey: accepted.providerModelSelection.agentTargetKey,
        application: accepted.providerModelSelection.application, allowedModelIds, source: sourceBinding, deliveryMode: 'vendor-native' });
    const model = projection.models.find(row => row.selection.modelId === accepted.providerModelSelection.modelId
        && row.sourceRevision === accepted.safeFacet.sourceRevision && row.nativeSource?.providerTicket === accepted.safeFacet.providerTicket);
    if (!model || model.availability !== 'available'
        || (read.stored.source && !isDeepStrictEqual(read.stored.source, source))) return { ok: false, code: 'resource_changed' };
    const stored = StoredSessionTeamCredentialNativeSelectionV1Schema.safeParse({ ...read.stored, source, model });
    if (!stored.success) return { ok: false, code: 'resource_changed' };
    const changed = await tx.sessionTeamCredentialBinding.updateMany({ where: { sessionId: input.sessionId,
        slotKind: 'provider_model:vendor-native', resourceId: accepted.resourceId, resourceRevision: accepted.resourceRevision,
        nativeManagedId: accepted.managedId, nativeDeliveryJson: read.storedJson }, data: { nativeDeliveryJson: JSON.stringify(stored.data) } });
    if (changed.count !== 1) return { ok: false, code: 'resource_changed' };
    return readSessionTeamCredentialNativeDeliveryInTx(tx, input);
}

type NativeDeliveryMutationInput = Readonly<{
    sessionId: string; accountId: string; bindingKey: string; expectedResourceRevision: number;
    expectedSourceRevision: string; expectedProviderTicket: string; operation: 'install' | 'release';
    requestId: string; authentication: SessionAccessAuthentication;
}>;
type NativeDeliveryMutationRefusal = Readonly<{ ok: false; code: 'resource_unavailable' | 'resource_changed' | 'action_outcome_unknown' }>;

async function readNativeDeliveryMutationInTx(tx: Tx, input: NativeDeliveryMutationInput, managedId?: string) {
    if (!input.requestId) return { ok: false, code: 'resource_changed' } as const;
    const initial = await readSessionTeamCredentialNativeSelectionInTx(tx, input);
    if (!initial.ok) return initial;
    if (initial.binding.accountId !== input.accountId) return { ok: false, code: 'resource_changed' } as const;
    if (managedId !== undefined && initial.binding.managedId !== managedId) return { ok: false, code: 'resource_changed' } as const;
    // Whole-policy native apply uncertainty belongs to this exact managed
    // vendor resource, not to a Team credential shared across other Machines.
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    if (provider !== 'sqlite') await tx.$queryRawUnsafe(provider === 'mysql'
        ? 'SELECT `id` FROM `ManagedMachine` WHERE `id` = ? FOR UPDATE'
        : 'SELECT "id" FROM "ManagedMachine" WHERE "id" = $1 FOR UPDATE', initial.binding.managedId);
    const read = await readSessionTeamCredentialNativeSelectionInTx(tx, input);
    if (!read.ok) return read;
    const accepted = read.binding;
    if (accepted.managedId !== initial.binding.managedId || accepted.accountId !== input.accountId || accepted.safeFacet.bindingKey !== input.bindingKey
        || accepted.resourceRevision !== input.expectedResourceRevision
        || accepted.safeFacet.sourceRevision !== input.expectedSourceRevision
        || accepted.safeFacet.providerTicket !== input.expectedProviderTicket) return { ok: false, code: 'resource_changed' } as const;
    const target = await readManagedNativeCredentialTargetInTx(tx, { accountId: input.accountId,
        executionMachineId: accepted.providerModelSelection.executionMachineId,
        resourceCustodianAccountId: accepted.custodianAccountId });
    if (!target || target.machine.id !== accepted.managedId
        || target.machine.controllerInstallationId !== accepted.safeFacet.controllerInstallationId
        || target.guest.installationId !== accepted.safeFacet.guestInstallationId) return { ok: false, code: 'resource_changed' } as const;
    return { ...read, target };
}

/** Whole-policy installation waits for its incumbent outcome. Exact retries
 * retain their claim; installed-rule release can recover a settled unknown. */
export function hasCompetingSessionTeamCredentialNativeDelivery(
    bindings: readonly SessionTeamCredentialNativeSelectionBinding[],
    operation: NativeDeliveryMutationInput['operation'],
    continuation?: Pick<NativeDeliveryMutationInput, 'sessionId' | 'requestId' | 'operation'>,
): boolean {
    return bindings.some(binding => operation === 'install' && binding.installation === 'unknown'
        || binding.submission !== undefined && (!continuation
            || binding.sessionId !== continuation.sessionId
            || binding.submission.requestId !== continuation.requestId
            || binding.submission.operation !== continuation.operation));
}

type NativeDeliveryClaimScope = Readonly<{ correlation: ManagedControllerCurrentnessV1; custodianAccountId: string }>;
type NativeDeliverySubmitRefusal = NativeDeliveryMutationRefusal | Readonly<{ ok: false; code: 'credential_unavailable' }>;
type NativeDeliverySubmit = Readonly<{ ok: true; submitted: boolean }>;
type ManagedNativeDeliverySubmit = Readonly<{ ok: true; machine: StoredManagedMachine }> & (
    Readonly<{ submitted: false }> | Readonly<{ submitted: true; census: NativeDeliveryCensus }>
);

/** The Home route consumes the target and desired policy from the same durable pre-I/O claim. */
export function submitSessionTeamCredentialNativeDeliveryInTx(tx: Tx, input: NativeDeliveryMutationInput,
    scope: NativeDeliveryClaimScope): Promise<ManagedNativeDeliverySubmit | NativeDeliverySubmitRefusal>;
export function submitSessionTeamCredentialNativeDeliveryInTx(tx: Tx, input: NativeDeliveryMutationInput):
    Promise<NativeDeliverySubmit | NativeDeliverySubmitRefusal>;
export async function submitSessionTeamCredentialNativeDeliveryInTx(tx: Tx, input: NativeDeliveryMutationInput,
    scope?: NativeDeliveryClaimScope): Promise<ManagedNativeDeliverySubmit | NativeDeliverySubmit | NativeDeliverySubmitRefusal> {
    const read = await readNativeDeliveryMutationInTx(tx, input, scope?.correlation.managedId);
    if (!read.ok) return read;
    const { machine } = read.target;
    if (scope) {
        if (machine.homeId !== scope.correlation.homeId || machine.custodianAccountId !== scope.custodianAccountId) {
            throw new ManagedMachineError('permission_denied');
        }
        await requireCurrentManagedMachineRowInTx(tx, machine, scope.correlation, { requestAuthority: 'intent', allowInactiveCurrentIntent: true });
    }
    const accepted = read.binding;
    if (!accepted.delivery) return { ok: false, code: 'resource_unavailable' };
    if (accepted.submission?.requestId === input.requestId && accepted.submission.operation === input.operation) {
        return scope ? { ok: true, submitted: false, machine } : { ok: true, submitted: false };
    }
    const census = await readSessionTeamCredentialNativeSelectionsForManagedMachineInTx(tx, { managedId: accepted.managedId });
    if (!census.ok || hasCompetingSessionTeamCredentialNativeDelivery(census.bindings, input.operation)) {
        return { ok: false, code: 'resource_changed' };
    }
    const submission = { requestId: input.requestId, operation: input.operation };
    const qualified = await validateSessionTeamCredentialNativeCensusInTx(tx, {
        accountId: input.accountId, request: { ...input, managedId: accepted.managedId },
        censusBindings: census.bindings.map(row => row.sessionId === accepted.sessionId ? { ...row, submission } : row),
        authentication: input.authentication,
    }, read.target);
    const policy = qualified.ok ? projectQualifiedNativeDeliveryCensus(qualified) : qualified;
    if (!policy.ok) return { ok: false, code: scope ? 'credential_unavailable' : policy.code };
    const result = await tx.sessionTeamCredentialBinding.updateMany({ where: { sessionId: input.sessionId,
        slotKind: 'provider_model:vendor-native', resourceId: accepted.resourceId, resourceRevision: accepted.resourceRevision,
        nativeManagedId: accepted.managedId, nativeDeliveryJson: read.storedJson }, data: { nativeDeliveryJson: JSON.stringify({
            ...read.stored, submission,
        }) } });
    if (result.count !== 1) return { ok: false, code: 'resource_changed' };
    return scope ? { ok: true, submitted: true, machine, census: policy } : { ok: true, submitted: true };
}

/** Only the exact submitted ordinary Action may settle its awaited outcome. */
export async function completeSessionTeamCredentialNativeDeliveryInTx(tx: Tx, input: NativeDeliveryMutationInput & Readonly<{
    outcome: 'confirmed' | 'unknown' | 'refused';
    appliedPolicy?: Readonly<{ ownedBindingKeys: readonly string[]; desiredBindingKeys: readonly string[] }>;
}>): Promise<Readonly<{ ok: true }> | NativeDeliveryMutationRefusal> {
    const read = await readNativeDeliveryMutationInTx(tx, input);
    if (!read.ok) return read;
    const accepted = read.binding;
    if (accepted.submission?.requestId !== input.requestId || accepted.submission.operation !== input.operation) {
        return { ok: false, code: 'resource_changed' };
    }
    const where = { sessionId: input.sessionId, slotKind: 'provider_model:vendor-native', resourceId: accepted.resourceId,
        resourceRevision: accepted.resourceRevision, nativeManagedId: accepted.managedId, nativeDeliveryJson: read.storedJson };
    const { submission: _submission, ...settled } = read.stored;
    const retainUnknown = async (): Promise<NativeDeliveryMutationRefusal> => {
        const result = await tx.sessionTeamCredentialBinding.updateMany({ where, data: { nativeDeliveryJson: JSON.stringify({
            ...settled, installation: 'unknown',
        }) } });
        return { ok: false, code: result.count === 1 ? 'action_outcome_unknown' : 'resource_changed' };
    };
    let appliedPeers: Extract<Awaited<ReturnType<typeof readSessionTeamCredentialNativeSelectionsForManagedMachineInTx>>, { ok: true }>['selections'] = [];
    let desired = new Set<string>();
    if (input.outcome === 'confirmed') {
        const census = await readSessionTeamCredentialNativeSelectionsForManagedMachineInTx(tx, { managedId: accepted.managedId });
        if (!census.ok) return census;
        // The signed controller reports the complete policy it actually
        // applied. That outcome settles earlier unknowns and abandoned claims.
        const policy = input.appliedPolicy;
        if (!policy) return retainUnknown();
        const owned = new Set(policy.ownedBindingKeys);
        desired = new Set(policy.desiredBindingKeys);
        const currentOwned = census.bindings.filter(row => row.installation !== 'prepared'
            || row.submission || row.safeFacet.bindingKey === accepted.safeFacet.bindingKey);
        if (owned.size !== policy.ownedBindingKeys.length || desired.size !== policy.desiredBindingKeys.length
            || currentOwned.length !== owned.size || !owned.has(accepted.safeFacet.bindingKey)
            || desired.has(accepted.safeFacet.bindingKey) !== (input.operation === 'install')
            || [...desired].some(key => !owned.has(key))
            || currentOwned.some(row => !owned.has(row.safeFacet.bindingKey) || row.accountId !== accepted.accountId
                || row.custodianAccountId !== accepted.custodianAccountId
                || desired.has(row.safeFacet.bindingKey)
                    && (row.providerModelSelection.executionMachineId !== accepted.providerModelSelection.executionMachineId
                        || row.safeFacet.controllerInstallationId !== accepted.safeFacet.controllerInstallationId
                        || row.safeFacet.guestInstallationId !== accepted.safeFacet.guestInstallationId))) return retainUnknown();
        appliedPeers = census.selections.filter(row => row.binding.safeFacet.bindingKey !== accepted.safeFacet.bindingKey
            && owned.has(row.binding.safeFacet.bindingKey));
    }
    if (input.operation === 'install' && input.outcome === 'confirmed') {
        if (!accepted.delivery) return { ok: false, code: 'resource_unavailable' };
    }
    const rawTx = tx as Partial<Pick<Tx, "$executeRaw">>;
    if (appliedPeers.length > 1 && typeof rawTx.$executeRaw === "function") {
        const peerUpdates = appliedPeers.map((peer) => {
            const { installation: _installation, submission: _submission, ...prepared } = peer.stored;
            return {
                sessionId: peer.binding.sessionId,
                resourceId: peer.binding.resourceId,
                resourceRevision: peer.binding.resourceRevision,
                nativeManagedId: peer.binding.managedId,
                expectedDeliveryJson: peer.storedJson,
                nextDeliveryJson: JSON.stringify(desired.has(peer.binding.safeFacet.bindingKey)
                    ? { ...prepared, installation: 'confirmed' } : prepared),
            };
        });
        const { sql, identifier } = storageSql();
        const table = identifier("SessionTeamCredentialBinding");
        const sessionIdCol = identifier("sessionId");
        const slotKindCol = identifier("slotKind");
        const resourceIdCol = identifier("resourceId");
        const resourceRevisionCol = identifier("resourceRevision");
        const nativeManagedIdCol = identifier("nativeManagedId");
        const nativeDeliveryJsonCol = identifier("nativeDeliveryJson");
        const updatedAtCol = identifier("updatedAt");
        const now = new Date();
        // 5 CASE WHEN+THEN binds + 5 WHERE CAS binds = 10 binds/row; 2 fixed binds (slotKind, updatedAt).
        for (const chunk of portableQueryChunks({ values: peerUpdates, bindingsPerValue: 10, fixedBindings: 2 })) {
            const cases = sql.join(
                chunk.map(peer => sql.sql`WHEN (${sessionIdCol} = ${peer.sessionId} AND ${resourceIdCol} = ${peer.resourceId} AND ${resourceRevisionCol} = ${peer.resourceRevision} AND ${nativeManagedIdCol} = ${peer.nativeManagedId}) THEN ${peer.nextDeliveryJson}`),
                " ",
            );
            const predicates = sql.join(
                chunk.map(peer => sql.sql`(${sessionIdCol} = ${peer.sessionId} AND ${resourceIdCol} = ${peer.resourceId} AND ${resourceRevisionCol} = ${peer.resourceRevision} AND ${nativeManagedIdCol} = ${peer.nativeManagedId} AND ${nativeDeliveryJsonCol} = ${peer.expectedDeliveryJson})`),
                " OR ",
            );
            const affected = Number(await rawTx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${nativeDeliveryJsonCol} = CASE ${cases} ELSE ${nativeDeliveryJsonCol} END,
                    ${updatedAtCol} = ${now}
                WHERE ${slotKindCol} = ${'provider_model:vendor-native'} AND (${predicates})
            `));
            if (affected !== chunk.length) return retainUnknown();
        }
    } else {
        for (const peer of appliedPeers) {
            const { installation: _installation, submission: _submission, ...prepared } = peer.stored;
            const changed = await tx.sessionTeamCredentialBinding.updateMany({ where: {
                sessionId: peer.binding.sessionId, slotKind: 'provider_model:vendor-native',
                resourceId: peer.binding.resourceId, resourceRevision: peer.binding.resourceRevision,
                nativeManagedId: peer.binding.managedId, nativeDeliveryJson: peer.storedJson,
            }, data: { nativeDeliveryJson: JSON.stringify(desired.has(peer.binding.safeFacet.bindingKey)
                ? { ...prepared, installation: 'confirmed' } : prepared) } });
            if (changed.count !== 1) return retainUnknown();
        }
    }
    const result = input.operation === 'release' && input.outcome === 'confirmed'
        ? await tx.sessionTeamCredentialBinding.deleteMany({ where })
        : await tx.sessionTeamCredentialBinding.updateMany({ where, data: { nativeDeliveryJson: JSON.stringify(input.outcome === 'refused'
            ? settled : { ...settled, installation: input.outcome === 'confirmed' ? 'confirmed' : 'unknown' }) } });
    return result.count === 1 ? { ok: true } : { ok: false, code: 'resource_changed' };
}

type NativeCensusRequest = Pick<ManagedCredentialInstallInputV1, 'managedId'> & (
    Pick<ManagedCredentialInstallInputV1, 'sessionId' | 'bindingKey' | 'operation'>
    | Readonly<{ sessionId?: never; bindingKey?: never; operation?: never }>);
type QualifiedNativeSelectionCensus = Readonly<{ ok: true;
    desiredBindings: readonly SessionTeamCredentialNativeSelectionBinding[];
    ownedBindings: readonly SessionTeamCredentialNativeSelectionBinding[];
}> | Readonly<{ ok: false; code: 'resource_changed' }>;

type ResolvedManagedNativeCredentialTarget = Readonly<{
    machine: StoredManagedMachine;
    guest: Readonly<{ machineId: string; installationId: string }>;
}>;

type NativeCensusValidationEntry = Readonly<{
    request: NativeCensusRequest;
    censusBindings: readonly SessionTeamCredentialNativeSelectionBinding[];
    managedMachine?: StoredManagedMachine;
    lockedTarget?: ResolvedManagedNativeCredentialTarget;
}>;

type ManagedNativeTargetLookupItem = Readonly<{
    index: number;
    anchor: SessionTeamCredentialNativeSelectionBinding;
    managed: StoredManagedMachine | null;
}>;

/**
 * Canonical batch validator for native credential delivery censuses across 1..M
 * managed machines inside one interactive Prisma transaction. All database reads
 * run sequentially (`maxConcurrentTxOps === 1`) and stay O(1) in machine count.
 */
async function validateSessionTeamCredentialNativeCensusesInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        entries: readonly NativeCensusValidationEntry[];
        authentication: SessionAccessAuthentication;
    }>,
): Promise<QualifiedNativeSelectionCensus[]> {
    const results: Array<QualifiedNativeSelectionCensus | undefined> = new Array(input.entries.length);
    if (input.entries.length === 0) return [];

    type ActiveEntry = Readonly<{
        index: number;
        entry: NativeCensusValidationEntry;
        rows: readonly SessionTeamCredentialNativeSelectionBinding[];
        rowFree: boolean;
        target: SessionTeamCredentialNativeSelectionBinding | undefined;
        ownedBindings: readonly SessionTeamCredentialNativeSelectionBinding[];
    }>;
    const activeEntries: ActiveEntry[] = [];
    const missingManagedIds = new Set<string>();

    for (let index = 0; index < input.entries.length; index += 1) {
        const entry = input.entries[index]!;
        const rows = entry.censusBindings;
        const rowFree = entry.request.sessionId === undefined;
        if (rows.some(row => (rowFree ? row.custodianAccountId : row.accountId) !== input.accountId
            || row.managedId !== entry.request.managedId)) {
            results[index] = { ok: false, code: 'resource_changed' };
            continue;
        }
        const target = rowFree
            ? undefined
            : rows.find(row => row.sessionId === entry.request.sessionId && row.safeFacet.bindingKey === entry.request.bindingKey);
        if (!rowFree && (!target || entry.request.operation === 'release' && target.installation === 'prepared')) {
            results[index] = { ok: false, code: 'resource_changed' };
            continue;
        }
        const ownedBindings = rows.filter(row => row.installation !== 'prepared' || row.submission
            || row === target && entry.request.operation !== 'release');
        if (!ownedBindings.length) {
            results[index] = { ok: true, desiredBindings: [], ownedBindings };
            continue;
        }
        activeEntries.push({ index, entry, rows, rowFree, target, ownedBindings });
        const hasPreloadedRow = entry.managedMachine !== undefined && entry.managedMachine.id === entry.request.managedId;
        if (!entry.lockedTarget && !hasPreloadedRow) {
            missingManagedIds.add(entry.request.managedId);
        }
    }
    if (activeEntries.length === 0) return results as QualifiedNativeSelectionCensus[];

    const managedById = new Map<string, StoredManagedMachine>();
    if (missingManagedIds.size > 0) {
        for (const chunk of portableQueryChunks({ values: [...missingManagedIds], bindingsPerValue: 1, fixedBindings: 1 })) {
            const loaded = await tx.managedMachine.findMany({
                where: { id: chunk.length === 1 ? chunk[0]! : { in: [...chunk] } },
            });
            for (const row of loaded) managedById.set(row.id, row);
        }
    }

    type AnchoredEntry = ActiveEntry & Readonly<{
        anchor: SessionTeamCredentialNativeSelectionBinding;
        managed: StoredManagedMachine | null;
    }>;
    const anchoredEntries: AnchoredEntry[] = [];
    const targetLookups: ManagedNativeTargetLookupItem[] = [];
    for (const item of activeEntries) {
        const preloaded = item.entry.managedMachine && item.entry.managedMachine.id === item.entry.request.managedId
            ? item.entry.managedMachine
            : undefined;
        const managed = preloaded ?? managedById.get(item.entry.request.managedId) ?? null;
        // A retained Session is ownership evidence, not the current enrolment.
        const anchor = item.target ?? item.rows.find(row => row.providerModelSelection.executionMachineId === managed?.enrolledMachineId);
        if (!anchor) {
            results[item.index] = { ok: true, desiredBindings: [], ownedBindings: item.ownedBindings };
            continue;
        }
        anchoredEntries.push({ ...item, anchor, managed });
        if (!item.entry.lockedTarget) {
            targetLookups.push({ index: item.index, anchor, managed });
        }
    }
    if (anchoredEntries.length === 0) return results as QualifiedNativeSelectionCensus[];

    const resolvedTargets = new Map<number, ResolvedManagedNativeCredentialTarget>();
    if (targetLookups.length > 0) {
        const resolved = await readManagedNativeCredentialTargetsInTx(
            tx,
            targetLookups.map(item => ({
                accountId: item.anchor.accountId,
                executionMachineId: item.anchor.providerModelSelection.executionMachineId,
                resourceCustodianAccountId: item.anchor.custodianAccountId,
                managed: item.managed,
                managedId: item.anchor.managedId,
            })),
        );
        for (let lookupIndex = 0; lookupIndex < targetLookups.length; lookupIndex += 1) {
            const target = resolved.get(lookupIndex);
            if (target) resolvedTargets.set(targetLookups[lookupIndex]!.index, target);
        }
    }

    type CandidateEntry = AnchoredEntry & Readonly<{
        candidates: readonly SessionTeamCredentialNativeSelectionBinding[];
    }>;
    const candidateEntries: CandidateEntry[] = [];
    for (const item of anchoredEntries) {
        const currentTarget = item.entry.lockedTarget ?? resolvedTargets.get(item.index) ?? null;
        if (!currentTarget || currentTarget.machine.id !== item.anchor.managedId
            || !item.rowFree && (currentTarget.machine.controllerInstallationId !== item.anchor.safeFacet.controllerInstallationId
                || currentTarget.guest.installationId !== item.anchor.safeFacet.guestInstallationId)) {
            results[item.index] = item.rowFree
                ? { ok: true, desiredBindings: [], ownedBindings: item.ownedBindings }
                : { ok: false, code: 'resource_changed' };
            continue;
        }
        const candidates = item.ownedBindings.filter(row => row.providerModelSelection.executionMachineId === currentTarget.guest.machineId
            && row.safeFacet.controllerInstallationId === currentTarget.machine.controllerInstallationId
            && row.safeFacet.guestInstallationId === currentTarget.guest.installationId
            && row.custodianAccountId === currentTarget.machine.custodianAccountId
            && !(item.entry.request.operation === 'release' && row === item.target));
        // A computer that is off uses no key, so none is kept at its provider; its next start is a change that reads this again.
        if (candidates.length === 0 || item.rowFree && isManagedMachineObservedAsleep(currentTarget.machine)) {
            results[item.index] = { ok: true, desiredBindings: [], ownedBindings: item.ownedBindings };
            continue;
        }
        candidateEntries.push({ ...item, candidates });
    }
    if (candidateEntries.length === 0) return results as QualifiedNativeSelectionCensus[];

    if (!await isServerFeatureEnabledForHome("teams.credentialResources", { tx })) {
        for (const item of candidateEntries) {
            results[item.index] = item.target && item.candidates.includes(item.target)
                ? { ok: false, code: 'resource_changed' }
                : { ok: true, desiredBindings: [], ownedBindings: item.ownedBindings };
        }
        return results as QualifiedNativeSelectionCensus[];
    }

    const allCandidates = candidateEntries.flatMap(item => item.candidates);
    const sessions = new Map<string, SessionCredentialOwnerRow>();
    for (const chunk of portableQueryChunks({
        values: [...new Set(allCandidates.map(row => row.sessionId))], bindingsPerValue: 1, fixedBindings: 1,
    })) {
        const loaded = await tx.session.findMany({
            where: { id: chunk.length === 1 ? chunk[0]! : { in: [...chunk] } },
            select: SESSION_CREDENTIAL_OWNER_SELECT,
        });
        for (const row of loaded) sessions.set(row.id, row);
    }
    const resources = new Map<string, SessionCredentialResourceRow>();
    for (const chunk of portableQueryChunks({
        values: [...new Set(allCandidates.map(row => row.resourceId))], bindingsPerValue: 1, fixedBindings: 1,
    })) {
        const loaded = await tx.teamCredentialResource.findMany({
            where: { id: chunk.length === 1 ? chunk[0]! : { in: [...chunk] } },
            select: sessionCredentialResourceSelect(),
        });
        for (const row of loaded) resources.set(row.id, row);
    }

    type IndexedNativeUse = Readonly<{
        entryIndex: number;
        row: SessionTeamCredentialNativeSelectionBinding;
        resource: SessionCredentialResourceRow;
        accountId: string;
        primaryTeamId: string | null;
    }>;
    const allUses: IndexedNativeUse[] = [];
    const qualifiedEntries: CandidateEntry[] = [];
    for (const item of candidateEntries) {
        const entryUses = item.candidates.flatMap(row => {
            const session = admitSessionBindingOwner(row.accountId, sessions.get(row.sessionId) ?? null);
            const resource = resources.get(row.resourceId);
            return session.ok && resource
                ? [{ entryIndex: item.index, row, resource, accountId: row.accountId, primaryTeamId: session.primaryTeamId }]
                : [];
        });
        if (item.target && item.candidates.includes(item.target) && !entryUses.some(use => use.row === item.target)) {
            results[item.index] = { ok: false, code: 'resource_changed' };
            continue;
        }
        qualifiedEntries.push(item);
        for (const use of entryUses) allUses.push(use);
    }

    const entitlements = allUses.length > 0
        ? await resolveTeamCredentialEntitlementsForResourcesInTx(tx, allUses)
        : [];
    const entitledResourcesById = new Map<string, SessionCredentialResourceRow>();
    const teamsByAccountId = new Map<string, Map<string, { id: string; authenticationPolicy: unknown }>>();
    for (const [index, { resource, accountId }] of allUses.entries()) {
        if (!entitlements[index]!.ok || resource.teamId === null || !resource.team) continue;
        if (!entitledResourcesById.has(resource.id)) {
            entitledResourcesById.set(resource.id, resource);
        }
        let teams = teamsByAccountId.get(accountId);
        if (!teams) {
            teams = new Map();
            teamsByAccountId.set(accountId, teams);
        }
        if (!teams.has(resource.teamId)) {
            teams.set(resource.teamId, { id: resource.teamId, authenticationPolicy: resource.team.authenticationPolicy });
        }
    }
    const qualificationsByAccountId = new Map<string, ReadonlyMap<string, TeamAuthenticationQualificationV1>>();
    for (const [accountId, teams] of teamsByAccountId) {
        qualificationsByAccountId.set(accountId, await qualifySessionTeamAuthenticationsInTx(tx, {
            accountId,
            teams: [...teams.values()],
            authentication: input.authentication,
        }));
    }
    const entitledResources = [...entitledResourcesById.values()];
    const sourcesByResourceId = entitledResources.length > 0
        ? await resolveResourceSourcesSequentiallyInTx(tx, entitledResources)
        : new Map<string, TeamCredentialResourceSourceResolution>();

    const policyBySessionId = new Map<string, SessionTeamCredentialPolicyContext>();
    const desiredByEntryIndex = new Map<number, SessionTeamCredentialNativeSelectionBinding[]>();
    const targetByEntryIndex = new Map<number, SessionTeamCredentialNativeSelectionBinding | undefined>(
        qualifiedEntries.map(item => [item.index, item.target]),
    );
    const failedEntryIndexes = new Set<number>();

    for (const [index, { entryIndex, row, resource, accountId, primaryTeamId }] of allUses.entries()) {
        if (failedEntryIndexes.has(entryIndex)) continue;
        let sessionPolicy = policyBySessionId.get(row.sessionId);
        if (!sessionPolicy) {
            sessionPolicy = existingSessionCredentialPolicy(tx, row.sessionId, primaryTeamId);
            policyBySessionId.set(row.sessionId, sessionPolicy);
        }
        const current = await validateLoadedSessionTeamCredentialResourceInTx(tx, {
            accountId,
            resourceId: row.resourceId,
            expectedResourceRevision: row.resourceRevision,
            deliveryMode: 'vendor-native',
            policy: sessionPolicy,
            authentication: input.authentication,
        }, resource, entitlements[index]!, {
            qualification: resource.teamId === null ? undefined : qualificationsByAccountId.get(accountId)?.get(resource.teamId),
            source: sourcesByResourceId.get(resource.id),
        });
        if (current.ok) {
            const list = desiredByEntryIndex.get(entryIndex);
            if (list) list.push(row);
            else desiredByEntryIndex.set(entryIndex, [row]);
        } else if (row === targetByEntryIndex.get(entryIndex)) {
            failedEntryIndexes.add(entryIndex);
            results[entryIndex] = { ok: false, code: 'resource_changed' };
        }
        // Withdrawn use does not authorize materialization, but its descriptor
        // remains owned until an acknowledged release settles that exact row.
    }

    for (const item of qualifiedEntries) {
        if (failedEntryIndexes.has(item.index)) continue;
        results[item.index] = {
            ok: true,
            desiredBindings: desiredByEntryIndex.get(item.index) ?? [],
            ownedBindings: item.ownedBindings,
        };
    }
    return results as QualifiedNativeSelectionCensus[];
}

/** Home alone chooses the activated cohort and re-admits every desired use.
 * A pending sibling is not installed by another Session's whole-policy apply. */
export async function validateSessionTeamCredentialNativeCensusInTx(tx: Tx, input: Readonly<{
    accountId: string; request: NativeCensusRequest;
    censusBindings: readonly SessionTeamCredentialNativeSelectionBinding[];
    authentication: SessionAccessAuthentication;
}>, lockedTarget?: NonNullable<Awaited<ReturnType<typeof readManagedNativeCredentialTargetInTx>>>): Promise<QualifiedNativeSelectionCensus> {
    const [qualified] = await validateSessionTeamCredentialNativeCensusesInTx(tx, {
        accountId: input.accountId,
        authentication: input.authentication,
        entries: [{
            request: input.request,
            censusBindings: input.censusBindings,
            ...(lockedTarget ? { lockedTarget } : {}),
        }],
    });
    return qualified!;
}

/** The existing private controller projection receives only Home-qualified
 * materializable rules, never every source-ready pending sibling. */
type NativeDeliveryCensus = Readonly<{ ok: true; bindings: readonly SessionTeamCredentialNativeDeliveryBinding[];
    desiredBindings: readonly SessionTeamCredentialNativeDeliveryBinding[];
    ownedBindings: readonly SessionTeamCredentialNativeDeliveryBinding[];
}>;
export type NativeDeliveryCensusResult =
    | NativeDeliveryCensus
    | Readonly<{ ok: false; code: 'resource_unavailable' | 'resource_changed' }>;
export type NativeManagedMachineCensusInput =
    | StoredManagedMachine
    | Readonly<{ request: NativeCensusRequest; managedMachine?: StoredManagedMachine }>;

/**
 * Canonical batch reader for qualified native credential deliveries across
 * many managed machines in one transaction without Promise.all inside tx.
 */
export async function readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachinesInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        managedMachines: readonly NativeManagedMachineCensusInput[];
        authentication: SessionAccessAuthentication;
    }>,
): Promise<Map<string, NativeDeliveryCensusResult>> {
    const results = new Map<string, NativeDeliveryCensusResult>();
    if (input.managedMachines.length === 0) return results;

    const normalized = input.managedMachines.map(item => (
        'request' in item
            ? { request: item.request, managedMachine: item.managedMachine }
            : { request: { managedId: item.id } as NativeCensusRequest, managedMachine: item }
    ));
    const selectionsByManagedId = await readSessionTeamCredentialNativeSelectionsForManagedMachinesInTx(tx, {
        managedIds: normalized.map(item => item.request.managedId),
    });

    const entriesToValidate: NativeCensusValidationEntry[] = [];
    const validateManagedIds: string[] = [];
    for (const item of normalized) {
        const managedId = item.request.managedId;
        const selection = selectionsByManagedId.get(managedId);
        if (!selection) {
            results.set(managedId, { ok: false, code: 'resource_unavailable' });
            continue;
        }
        if (!selection.ok) {
            results.set(managedId, selection);
            continue;
        }
        entriesToValidate.push({
            request: item.request,
            censusBindings: selection.bindings,
            ...(item.managedMachine ? { managedMachine: item.managedMachine } : {}),
        });
        validateManagedIds.push(managedId);
    }

    if (entriesToValidate.length > 0) {
        const qualifiedList = await validateSessionTeamCredentialNativeCensusesInTx(tx, {
            accountId: input.accountId,
            entries: entriesToValidate,
            authentication: input.authentication,
        });
        for (let index = 0; index < qualifiedList.length; index += 1) {
            const qualified = qualifiedList[index]!;
            results.set(
                validateManagedIds[index]!,
                qualified.ok ? projectQualifiedNativeDeliveryCensus(qualified) : qualified,
            );
        }
    }
    return results;
}

export async function readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx(tx: Tx, input: Readonly<{
    accountId: string; request: NativeCensusRequest; authentication: SessionAccessAuthentication;
}>): Promise<NativeDeliveryCensusResult> {
    const results = await readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachinesInTx(tx, {
        accountId: input.accountId,
        managedMachines: [{ request: input.request }],
        authentication: input.authentication,
    });
    return results.get(input.request.managedId)!;
}

function projectQualifiedNativeDeliveryCensus(qualified: Extract<QualifiedNativeSelectionCensus, { ok: true }>) {
    const bindings: SessionTeamCredentialNativeDeliveryBinding[] = [];
    const desiredBindings: SessionTeamCredentialNativeDeliveryBinding[] = [];
    const desired = new Set(qualified.desiredBindings);
    for (const row of qualified.ownedBindings) {
        if (!row.delivery) return { ok: false, code: 'resource_unavailable' } as const;
        const binding = { ...row, delivery: row.delivery };
        bindings.push(binding);
        if (desired.has(row)) desiredBindings.push(binding);
    }
    return { ok: true, bindings, ownedBindings: bindings, desiredBindings } as const;
}

/** Read the accepted binding. Broker attach uses current authority independently of its stored witness. */
export async function readAcceptedSessionTeamCredentialProviderModelBindingInTx(
    tx: Tx,
    sessionId: string,
): Promise<SessionTeamCredentialBindingIntentListV1[number] | null> {
    const result = (await readAcceptedSessionTeamCredentialProviderModelBindingsInTx(tx, [sessionId])).get(sessionId)!;
    if (result.status === 'rejected') throw result.reason;
    return result.value;
}

/** Read the accepted selection for a consumer that requires the Session owner. */
export async function readOwnedAcceptedSessionTeamCredentialProviderModelBindingInTx(
    tx: Tx,
    input: Readonly<{ sessionId: string; accountId: string }>,
) {
    const owner = await admitSessionBindingOwnerInTx(tx, input);
    if (!owner.ok) return { ok: false } as const;
    return { ok: true, binding: await readAcceptedSessionTeamCredentialProviderModelBindingInTx(tx, input.sessionId) } as const;
}

/** Current accepted bindings for a detail corpus; corrupt storage stays local to its Session. */
export async function readAcceptedSessionTeamCredentialProviderModelBindingsInTx(tx: Tx, sessionIds: readonly string[]):
    Promise<ReadonlyMap<string, PromiseSettledResult<SessionTeamCredentialBindingIntentListV1[number] | null>>> {
    const result = new Map<string, PromiseSettledResult<SessionTeamCredentialBindingIntentListV1[number] | null>>();
    const ids = [...new Set(sessionIds)];
    for (let offset = 0; offset < ids.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const batch = ids.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
        const rows = await tx.sessionTeamCredentialBinding.findMany({
            where: { sessionId: { in: batch }, slotKey: Buffer.from(key({ kind: 'provider_model' })) },
            select: { sessionId: true, slotKind: true, slotKey: true, resourceId: true, resourceRevision: true,
                nativeManagedId: true, nativeDeliveryJson: true, session: { select: { accountId: true } },
                resource: { select: { teamId: true, revision: true, custodianAccountId: true } } },
        });
        const bySession = new Map<string, typeof rows>();
        for (const row of rows) {
            const group = bySession.get(row.sessionId) ?? [];
            group.push(row);
            bySession.set(row.sessionId, group);
        }
        for (const id of batch) {
            try {
                const bindings = bySession.get(id) ?? [];
                if (bindings.length > 1) throw new Error('Conflicting accepted Session Provider-model bindings');
                const row = bindings[0];
                if (!row) { result.set(id, { status: 'fulfilled', value: null }); continue; }
                const deliveryMode = (['direct', 'brokered', 'vendor-native'] as const).find(mode => row.slotKind === persistedSlotKind({ kind: 'provider_model' }, mode));
                if (!deliveryMode) throw new Error('Invalid accepted Session Provider-model binding');
                const native = deliveryMode === 'vendor-native' ? readSessionTeamCredentialNativeDeliveryRow(row) : null;
                if (native && !native.ok) throw new Error('Invalid accepted native Session Provider-model binding');
                const modelSelection = deliveryMode !== 'vendor-native' && row.nativeDeliveryJson !== null
                    ? SessionTeamCredentialProviderModelSelectionV1Schema.parse(JSON.parse(row.nativeDeliveryJson))
                    : undefined;
                result.set(id, { status: 'fulfilled', value: { v: 1, slot: { kind: 'provider_model' }, resourceId: row.resourceId,
                    expectedResourceRevision: deliveryMode === 'brokered' ? row.resource.revision : row.resourceRevision,
                    deliveryMode, teamId: row.resource.teamId,
                    ...(modelSelection ? { providerModelSelection: modelSelection } : {}),
                    ...(native?.ok ? { providerModelSelection: native.binding.providerModelSelection, nativeDelivery: native.binding.safeFacet } : {}) } });
            } catch (reason) { result.set(id, { status: 'rejected', reason }); }
        }
    }
    return result;
}

export async function isSessionTeamCredentialBindingIntentCurrentInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        intent: SessionTeamCredentialBindingIntentListV1[number];
    }>,
): Promise<boolean> {
    if (input.intent.resourceId === null) {
        const rows = await tx.sessionTeamCredentialBinding.count({
            where: { sessionId: input.sessionId, slotKey: Buffer.from(key(input.intent.slot)) },
        });
        return rows === 0;
    }
    const current = await readSessionTeamCredentialBindingInTx(tx, {
        sessionId: input.sessionId,
        slot: input.intent.slot,
        deliveryMode: input.intent.deliveryMode,
    });
    return current === null
        ? false
        : current?.resourceId === input.intent.resourceId
            && current.resourceRevision === input.intent.expectedResourceRevision;
}

/** Batched currency check across all Session credential binding intents without Promise.all inside Prisma tx. */
export async function areSessionTeamCredentialBindingIntentsCurrentInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        intents: SessionTeamCredentialBindingIntentListV1;
    }>,
): Promise<boolean> {
    if (input.intents.length === 0) return true;
    if (input.intents.length === 1) {
        return await isSessionTeamCredentialBindingIntentCurrentInTx(tx, {
            sessionId: input.sessionId,
            intent: input.intents[0]!,
        });
    }
    const slotKeyByHex = new Map<string, Uint8Array<ArrayBuffer>>();
    const intentSlotHexes: string[] = [];
    for (const intent of input.intents) {
        const buf = Buffer.from(key(intent.slot));
        const hex = buf.toString("hex");
        intentSlotHexes.push(hex);
        if (!slotKeyByHex.has(hex)) slotKeyByHex.set(hex, Uint8Array.from(buf));
    }
    const rowsBySlotHex = new Map<string, Array<Readonly<{
        slotKind: string;
        resourceId: string;
        resourceRevision: number;
    }>>>();
    const uniqueBuffers = [...slotKeyByHex.values()];
    for (const chunk of portableQueryChunks({ values: uniqueBuffers, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.sessionTeamCredentialBinding.findMany({
            where: {
                sessionId: input.sessionId,
                slotKey: { in: [...chunk] },
            },
            select: {
                slotKind: true,
                slotKey: true,
                resourceId: true,
                resourceRevision: true,
            },
        });
        for (const row of rows) {
            const hex = Buffer.from(row.slotKey).toString("hex");
            const list = rowsBySlotHex.get(hex);
            const entry = { slotKind: row.slotKind, resourceId: row.resourceId, resourceRevision: row.resourceRevision };
            if (list) list.push(entry);
            else rowsBySlotHex.set(hex, [entry]);
        }
    }
    for (let i = 0; i < input.intents.length; i++) {
        const intent = input.intents[i]!;
        const rows = rowsBySlotHex.get(intentSlotHexes[i]!) ?? [];
        if (intent.resourceId === null) {
            if (rows.length !== 0) return false;
            continue;
        }
        const expectedSlotKind = persistedSlotKind(intent.slot, intent.deliveryMode);
        const match = rows.find((row) => row.slotKind === expectedSlotKind);
        if (!match || match.resourceId !== intent.resourceId || match.resourceRevision !== intent.expectedResourceRevision) {
            return false;
        }
    }
    return true;
}

export async function validateSessionTeamCredentialBindingIntentInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        intent: SessionTeamCredentialBindingIntentListV1[number];
        authentication: SessionAccessAuthentication;
    }>,
): Promise<SessionTeamCredentialBindingWriteResult> {
    return validateSessionTeamCredentialBindingIntentsInTx(tx, { ...input, intents: [input.intent] });
}

/** Revalidate the birth binding set at terminal publication using one Session owner and policy context. */
export async function validateSessionTeamCredentialBindingIntentsInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        intents: SessionTeamCredentialBindingIntentListV1;
        authentication: SessionAccessAuthentication;
    }>,
): Promise<SessionTeamCredentialBindingWriteResult> {
    if (!await isServerFeatureEnabledForHome("teams.credentialResources", { tx })) {
        return { ok: false, reason: "feature_disabled" };
    }
    const session = await admitSessionBindingOwnerInTx(tx, input);
    if (!session.ok) return session;
    const policy = existingSessionCredentialPolicy(tx, input.sessionId, session.primaryTeamId);
    const distinctResourceIds = [...new Set(input.intents.flatMap((intent) => intent.resourceId !== null ? [intent.resourceId] : []))];
    const preloaded = distinctResourceIds.length >= 2
        ? await preloadSessionTeamCredentialValidationInTx(tx, {
            accountId: input.accountId,
            resourceIds: distinctResourceIds,
            authentication: input.authentication,
        })
        : undefined;
    const validatedResourceRouteByKey = new Map<string, SessionTeamCredentialResourceValidationResult>();
    for (const intent of input.intents) {
        if (intent.resourceId === null) continue;
        const validationKey = `${intent.resourceId}\u0000${intent.expectedResourceRevision}\u0000${intent.deliveryMode}`;
        let result = validatedResourceRouteByKey.get(validationKey);
        if (result === undefined) {
            const bindingInput = {
                accountId: input.accountId,
                resourceId: intent.resourceId,
                expectedResourceRevision: intent.expectedResourceRevision,
                deliveryMode: intent.deliveryMode,
                authentication: input.authentication,
                policy,
            };
            if (preloaded) {
                const resource = preloaded.resources.get(intent.resourceId);
                result = resource
                    ? await validateLoadedSessionTeamCredentialResourceInTx(
                        tx,
                        bindingInput,
                        resource,
                        preloaded.entitlements.get(intent.resourceId)!,
                        {
                            qualification: resource.teamId === null ? undefined : preloaded.qualificationsByTeamId.get(resource.teamId),
                            source: preloaded.sourcesByResourceId.get(resource.id),
                        },
                    )
                    : { ok: false, reason: "access_removed" };
            } else {
                result = await validateAdmittedSessionTeamCredentialResourceInTx(tx, bindingInput);
            }
            validatedResourceRouteByKey.set(validationKey, result);
        }
        const validated = validateResolvedSessionTeamCredentialBindingIntent(result, intent);
        if (!validated.ok) return validated;
    }
    return { ok: true };
}

function validateResolvedSessionTeamCredentialBindingIntent(
    result: SessionTeamCredentialResourceValidationResult,
    intent: SessionTeamCredentialBindingIntentListV1[number],
): Extract<SessionTeamCredentialBindingWriteResult, { ok: false }>
    | Readonly<{ ok: true; directSelection?: SessionTeamCredentialProviderModelSelectionV1 }> {
    if (!result.ok) return result;
    if (intent.resourceId !== null && (intent.teamId !== undefined || result.binding.teamId === null) && result.binding.teamId !== intent.teamId) {
        return { ok: false, reason: "invalid_input" };
    }
    const deliveryMode = result.binding.deliveryMode;
    if (intent.resourceId === null || intent.slot.kind !== "provider_model"
        || (deliveryMode !== "direct" && deliveryMode !== "brokered")) {
        return { ok: true };
    }
    const selected = intent.providerModelSelection;
    if (!selected) return { ok: true };
    let policy: TeamCredentialRequestPolicyV1 | undefined;
    if (result.resource.requestPolicyJson !== null) {
        let decoded: unknown;
        try { decoded = JSON.parse(result.resource.requestPolicyJson); } catch { return { ok: false, reason: "resource_corrupt" }; }
        const parsed = TeamCredentialRequestPolicyV1Schema.safeParse(decoded);
        if (!parsed.success) return { ok: false, reason: "resource_corrupt" };
        policy = parsed.data;
    }
    if (!isTeamCredentialModelAllowed(policy?.allowedModelIds ?? null, selected.modelId)) {
        return { ok: false, reason: "model_not_allowed" };
    }
    if (deliveryMode !== "direct") return { ok: true };
    const { allowedProtocolKinds, reasoningEffort } = policy ?? {};
    const { directAdmission: _claimed, requestedReasoningEffort, nativeSource: _native, ...authored } = selected;
    const applicationProtocol = authored.application?.protocol;
    const protocolKind = applicationProtocol && readTeamCredentialRequestProtocolKindForApplicationV1(applicationProtocol);
    if (applicationProtocol && allowedProtocolKinds && (!protocolKind || !allowedProtocolKinds.includes(protocolKind))) {
        return { ok: false, reason: "invalid_input" };
    }
    const allowedProtocols = applicationProtocol ? undefined
        : allowedProtocolKinds?.map(readTeamCredentialApplicationProtocolForRequestKindV1);
    const value = reasoningEffort ? requestedReasoningEffort ?? reasoningEffort.defaultValue : undefined;
    if (reasoningEffort && value !== undefined && !reasoningEffort.allowedValues.includes(value)) {
        return { ok: false, reason: "invalid_input" };
    }
    const reasoning = authored.reasoning;
    const projected = reasoning && reasoningEffort ? readTeamDirectModelReasoningV1(projectMemberReasoningEffort({
        id: authored.modelId,
        name: authored.modelId,
        capabilities: { reasoningControls: 'supported' },
        thinkingControl: reasoning.thinkingControl,
        modelOptions: [reasoning.option],
    }, reasoningEffort)) ?? null : reasoning;
    return { ok: true, directSelection: { ...authored,
        ...(projected !== undefined ? { reasoning: projected } : {}),
        ...(allowedProtocols || value !== undefined ? { directAdmission: {
            ...(allowedProtocols ? { allowedProtocols } : {}),
            ...(reasoningEffort && value !== undefined ? { reasoningEffort: { allowedValues: reasoningEffort.allowedValues, value } } : {}),
        } } : {}),
    } };
}

/**
 * Composes the Lane 04 access owner with binding admission in one caller-owned
 * transaction. Consent is exact to the selected resource's Team; a mismatch
 * cannot grant access to either Team.
 */
export async function grantRequiredTeamVisibilityAndValidateBindingInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        intent: SessionTeamCredentialBindingIntentListV1[number];
        consentTeamId: string;
        authentication: SessionAccessAuthentication;
    }>,
): Promise<SessionTeamCredentialBindingWriteResult> {
    if (input.intent.resourceId === null) return { ok: false, reason: "invalid_input" };
    if (input.intent.teamId !== undefined && input.intent.teamId !== input.consentTeamId) {
        return { ok: false, reason: "invalid_input" };
    }
    await acquireSessionAccessTransitionCursorLocksInTx(tx, [input.sessionId], [],
        sessionAccessGrantMutationCursorLockOptions({ actorAccountId: input.accountId, sessionId: input.sessionId,
            subjects: [{ kind: "team", teamId: input.consentTeamId }],
        }));
    const admitted = await validateRequiredTeamVisibilityInTx(tx, {
        ...input,
        requiredTeamCredential: input.intent,
    });
    if (!admitted.ok) return admitted;
    const grant = await putSessionAccessGrantInTx(tx, {
        actorAccountId: input.accountId,
        sessionId: input.sessionId,
        subject: { kind: "team", teamId: input.consentTeamId },
        grant: { accessLevel: "edit", canApprovePermissions: false },
        authentication: input.authentication,
    });
    return grant.ok ? { ok: true } : { ok: false, reason: "access_removed" };
}

/** Validate the exact selected resource against consented visibility before any access effect. */
export async function validateRequiredTeamVisibilityInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        consentTeamId: string;
        requiredTeamCredential: RequiredSessionTeamCredentialV1;
        authentication: SessionAccessAuthentication;
    }>,
): Promise<SessionTeamCredentialBindingWriteResult> {
    const session = await admitSessionBindingOwnerInTx(tx, input);
    if (!session.ok) return session;
    const admitted = await resolveRequiredTeamVisibilityInTx(tx, input, session.primaryTeamId);
    return admitted.ok ? { ok: true } : { ok: false, reason: admitted.reason };
}

async function resolveRequiredTeamVisibilityInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        consentTeamId: string;
        requiredTeamCredential: RequiredSessionTeamCredentialV1;
        authentication: SessionAccessAuthentication;
    }>,
    primaryTeamId: string | null,
): Promise<SessionTeamCredentialResourceValidationResult> {
    return validateSessionTeamCredentialResourceForContextInTx(tx, {
        accountId: input.accountId,
        ...input.requiredTeamCredential,
        authentication: input.authentication,
        policy: {
            primaryTeamId,
            isVisibleToTeam: async (teamId) => teamId === input.consentTeamId,
            requiredVisibilityConsentTeamId: input.consentTeamId,
        },
    });
}

type SessionTeamCredentialResourceValidationResult =
    | Readonly<{
        ok: true;
        binding: Readonly<{ resourceId: string; resourceRevision: number; teamId: string | null; deliveryMode: TeamCredentialRouteV1 }>;
        entitlement: Extract<TeamCredentialEntitlementDecision, { ok: true }>;
        source: Extract<TeamCredentialResourceSourceResolution, { status: "current" }>;
        /** The resource's own current source binding, parsed once here so no caller reparses it. */
        sourceBinding: Exclude<TeamCredentialSourceBindingV1, { kind: 'saved_secret' }>;
        custodianAccountId: string;
        brokerPlacementFingerprint: string | null;
        /** Admitted resource row facts read in this transaction so callers avoid a duplicate lookup. */
        resource: Readonly<{
            teamId: string | null;
            custodianAccountId: string;
            brokerMachineId: string | null;
            brokerPoolId: string | null;
            revision: number;
            sourceBindingJson: string;
            requestPolicyJson: string | null;
        }>;
    }>
    | Readonly<{
        ok: false;
        reason: SessionTeamCredentialBindingRejection;
        revisionComparison?: Readonly<{ expectedRevision: number; observedRevision: number }>;
    }>;

export type SessionTeamCredentialAdmissionResult =
    | (SessionTeamCredentialResourceValidationResult & Readonly<{
        /** What the lender's rules leave open for the Direct model this operation named. */
        directAdmission?: SessionTeamCredentialProviderModelSelectionV1['directAdmission'];
    }>)
    | Readonly<{ ok: false; reason: "binding_missing" }>;

export interface PlannedSessionTeamCredentialContext {
    readonly primaryTeamId: string | null;
    readonly teamVisibilityTeamIds: readonly string[];
}

type SessionTeamCredentialPolicyContext = Readonly<{
    primaryTeamId: string | null;
    allowsAccountShare?: boolean;
    isVisibleToTeam: (teamId: string) => Promise<boolean>;
    /** Explicit consent to grant this Team visibility: the resource must be
     * that Team's and require visibility, decided after entitlement. */
    requiredVisibilityConsentTeamId?: string;
}>;

async function validateSessionTeamCredentialResourceForContextInTx(
    tx: Tx,
    input: Parameters<typeof validateAdmittedSessionTeamCredentialResourceInTx>[1],
): Promise<SessionTeamCredentialResourceValidationResult> {
    if (!await isServerFeatureEnabledForHome("teams.credentialResources", { tx })) {
        return { ok: false, reason: "feature_disabled" };
    }
    return validateAdmittedSessionTeamCredentialResourceInTx(tx, input);
}

function sessionCredentialResourceSelect() {
    return {
        ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
        sessionUsePolicy: true, sourceBindingJson: true, requestPolicyJson: true, brokerMachineId: true, brokerPoolId: true,
        team: { select: { ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT.team.select, authenticationPolicy: true } },
    } as const satisfies Prisma.TeamCredentialResourceSelect;
}

type SessionCredentialResourceRow = Prisma.TeamCredentialResourceGetPayload<{ select: ReturnType<typeof sessionCredentialResourceSelect> }>;

export function admittedDeploymentBrokerEntitlementKey(input: Readonly<{
    deploymentId: string; accountId: string; resourceId: string;
}>): string {
    return `team-credential-deployment-entitlement:${createHash('sha256').update(createCanonicalJsonSigningInput(input)).digest('hex')}`;
}

/** Consume the exact (deploymentId, accountId, resourceId) entitlement recorded when the
 * deployment passed normal grant, seat, and Team auth-policy admission. Never fabricates
 * entitlement for ungranted members or unselected resources. */
async function readAdmittedDeploymentBrokerEntitlementInTx(
    tx: Tx,
    input: Readonly<{
        resource: SessionCredentialResourceRow;
        actorAccountId: string;
        acceptedDeployment: Readonly<{ deploymentId: string; environmentId: string }>;
    }>,
): Promise<Extract<TeamCredentialEntitlementDecision, { ok: true }> | null> {
    const { resource, acceptedDeployment } = input;
    if (resource.teamId === null || !resource.enabled) return null;
    const delivery = readTeamCredentialDeliveryConfiguration(resource.disclosureCeiling);
    if (!delivery.success || !delivery.data.policy.preferredAllowedModes.includes('brokered')) return null;
    const admittedTeamId = await fetchRepeatKey(
        tx,
        admittedDeploymentBrokerEntitlementKey({
            deploymentId: acceptedDeployment.deploymentId,
            accountId: input.actorAccountId,
            resourceId: resource.id,
        }),
        new Date(),
    );
    if (admittedTeamId !== resource.teamId) return null;
    const [custodianMemberships, environment] = await Promise.all([
        resolveTeamMembershipContextsInTx(tx, { where: { teamId: resource.teamId, accountId: resource.custodianAccountId } }),
        tx.deploymentEnvironment.findUnique({
            where: { id: acceptedDeployment.environmentId },
            select: { deletedAt: true, projectSourceId: true },
        }),
    ]);
    if (!custodianMemberships.some(membership => membership.effective)) return null;
    if (!environment || environment.deletedAt !== null) return null;
    const custody = await readProjectSourceCustodyInTx(tx, environment.projectSourceId);
    if (!custody || custody.owner.kind !== 'team' || custody.owner.teamId !== resource.teamId) return null;
    return {
        ok: true,
        resourceId: resource.id,
        resourceRevision: resource.revision,
        matchedGrants: [],
        deliveryPolicy: delivery.data.policy,
        allowedRoutes: ['brokered'],
        mayBroker: true,
        mayReceiveDirect: false,
    };
}

/**
 * A fresh admission qualifies the presented sign-in and fails closed without
 * one. An already-admitted operation's retained check was qualified when it was
 * admitted (Team sign-in policy changes apply to new admissions only), so it
 * needs no sign-in at all.
 */
type SessionTeamCredentialQualificationInput = Readonly<{
    /** This operation's credential was qualified when the operation was
     * admitted; Team sign-in policy changes apply to new admissions only. */
    qualifiedAtAdmission?: true;
    authentication?: SessionAccessAuthentication;
}>;

type SessionTeamCredentialSourceCheck = Readonly<{
    /** Direct material checks the admitted consumer and source member before naming a sign-in refusal. */
    deferSourceAuthenticationFailure?: true;
}>;

async function validateAdmittedSessionTeamCredentialResourceInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        resourceId: string;
        expectedResourceRevision?: number;
        expectedBrokerMachineId?: string;
        brokerSelection?: TeamCredentialBrokerPlacementSelection;
        /** Active admitted deployment verified by Home's signed execution owner (never observe roots). */
        acceptedDeployment?: Readonly<{ deploymentId: string; environmentId: string }>;
        deliveryMode: TeamCredentialRouteV1;
        policy: SessionTeamCredentialPolicyContext;
        privateBroker?: true;
    }> & SessionTeamCredentialQualificationInput & SessionTeamCredentialSourceCheck,
): Promise<SessionTeamCredentialResourceValidationResult> {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: sessionCredentialResourceSelect(),
    });
    // An unknown id and a resource this caller is not entitled to answer
    // alike, as the entitlement owner does, so no refusal reveals existence.
    if (!resource) return { ok: false, reason: "access_removed" };
    let entitlement = await resolveTeamCredentialEntitlementForResourceInTx(tx, { resource, accountId: input.accountId });
    let qualifiedAtAdmission = input.qualifiedAtAdmission;
    if (!entitlement.ok && entitlement.reason === "access_removed"
        && input.acceptedDeployment && input.deliveryMode === "brokered") {
        const admitted = await readAdmittedDeploymentBrokerEntitlementInTx(tx, {
            resource, actorAccountId: input.accountId, acceptedDeployment: input.acceptedDeployment,
        });
        if (admitted) {
            entitlement = admitted;
            qualifiedAtAdmission = true;
        }
    }
    return validateLoadedSessionTeamCredentialResourceInTx(tx,
        qualifiedAtAdmission ? { ...input, qualifiedAtAdmission } : input, resource, entitlement);
}

async function validateLoadedSessionTeamCredentialResourceInTx(
    tx: Tx,
    input: Parameters<typeof validateAdmittedSessionTeamCredentialResourceInTx>[1],
    resource: SessionCredentialResourceRow,
    entitlement: TeamCredentialEntitlementDecision,
    preloaded?: Readonly<{
        qualification?: TeamAuthenticationQualificationV1;
        source?: TeamCredentialResourceSourceResolution;
    }>,
): Promise<SessionTeamCredentialResourceValidationResult> {
    if (resource.teamId === null && (!input.policy.allowsAccountShare || input.deliveryMode === "vendor-native")) {
        return { ok: false, reason: "access_removed" };
    }
    if (!entitlement.ok) return entitlement;
    if (input.deliveryMode === "brokered" && !entitlement.mayBroker) return { ok: false, reason: "access_removed" };
    if (input.deliveryMode === "direct" && !entitlement.mayReceiveDirect) return { ok: false, reason: "access_removed" };
    if (input.expectedResourceRevision !== undefined && resource.revision !== input.expectedResourceRevision) {
        return { ok: false, reason: "resource_changed",
            revisionComparison: { expectedRevision: input.expectedResourceRevision, observedRevision: resource.revision } };
    }
    const consentTeamId = input.policy.requiredVisibilityConsentTeamId;
    if (consentTeamId !== undefined
        && (resource.teamId !== consentTeamId || resource.sessionUsePolicy !== "team_visibility_required")) {
        return { ok: false, reason: "invalid_input" };
    }
    // The presented credential's current qualification, decided at each
    // admission (open, grant refresh, turn begin). An already-admitted
    // operation's retained check skips it: tightening the Team sign-in policy
    // applies at the next natural boundary, not to admitted routes (owner
    // 10-29 next-boundary rule; ORCH 2026-10-30 22:00Z). Entitlement,
    // Session-use policy, source and Machine checks below still apply.
    if (!input.qualifiedAtAdmission && !input.authentication) return { ok: false, reason: "authentication_required" };
    if (resource.teamId !== null) {
        if (!resource.team) return { ok: false, reason: "resource_corrupt" };
        if (!input.qualifiedAtAdmission && input.authentication) {
            const qualification = preloaded?.qualification ?? await qualifySessionTeamAuthenticationInTx(tx, {
                accountId: input.accountId,
                team: { id: resource.teamId, authenticationPolicy: resource.team.authenticationPolicy },
                authentication: input.authentication,
            });
            if (qualification.status !== "satisfied") {
                return {
                    ok: false,
                    reason: qualification.status === "unavailable"
                        ? "authentication_unavailable"
                        : "authentication_required",
                };
            }
        }
        const requirement = readTeamCredentialSessionUseRequirementV1({ policy: resource.sessionUsePolicy,
            teamId: resource.teamId, primaryTeamId: input.policy.primaryTeamId });
        if (requirement && (requirement !== "team_visibility_required" || !await input.policy.isVisibleToTeam(resource.teamId))) {
            return { ok: false, reason: requirement };
        }
    }
    const parsedSourceBinding = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!parsedSourceBinding.success) return { ok: false, reason: "resource_corrupt" };
    if (parsedSourceBinding.data.kind === 'saved_secret') return { ok: false, reason: 'access_removed' };
    const source = preloaded?.source ?? await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: resource.custodianAccountId,
        source: parsedSourceBinding.data,
    });
    if (source.status === "unavailable") {
        return { ok: false, reason: source.reason === "invalid_source_binding" ? "resource_corrupt" : "source_replaced_or_missing" };
    }
    if (source.authenticationFailure && !input.deferSourceAuthenticationFailure) {
        return { ok: false, reason: source.authenticationFailure };
    }
    if (input.privateBroker && !projectTeamCredentialBrokerAccountSource(source)) {
        return { ok: false, reason: "broker_unavailable" };
    }
    if (input.deliveryMode === "brokered" && !input.privateBroker) {
        const placement = readTeamCredentialBrokerPlacement(resource);
        if (!placement.ok) return { ok: false, reason: "resource_corrupt" };
        // A readable resource that names no broker (its Machine or Pool was
        // removed) is not corrupt: it simply has no broker now — the same
        // answer the Runner binding reader below gives for the same fact.
        if (placement.placement === null) return { ok: false, reason: "broker_unavailable" };
        // A presented broker Machine is this operation's already-selected
        // target, so the one exact-Machine admission owner decides it: the
        // placement still has to name or (for an established selection) have
        // named that Machine, and the Machine's own resource, source and
        // revocation authority is rechecked. Pool membership and priority are
        // never re-ACLed for it, and no other member is ever substituted.
        // Only a genuinely fresh open still asks the Pool for a candidate.
        const broker = input.expectedBrokerMachineId !== undefined
            ? await admitTeamCredentialBrokerMachineForResourceInTx(tx, {
                resource,
                brokerMachineId: input.expectedBrokerMachineId,
                ...(input.brokerSelection ? { selection: input.brokerSelection } : {}),
            })
            : placement.placement.kind === "machine"
                ? await resolveTeamCredentialBrokerMachineForSaveInTx(tx, resource)
                : await admitTeamCredentialBrokerPoolForBrokeredUseInTx(tx, {
                    custodianAccountId: resource.custodianAccountId,
                    poolId: placement.placement.poolId,
                });
        if (!broker.ok) {
            // The placement columns were already read above, so an unreadable
            // row is corrupt; a placement that no longer names the presented
            // Machine keeps this validator's `broker_unavailable` contract.
            return {
                ok: false,
                reason: broker.error === "resource_unavailable"
                    ? "resource_corrupt"
                    : broker.error === "resource_changed" ? "broker_unavailable" : broker.error,
            };
        }
    } else if (input.deliveryMode === 'vendor-native') {
        if (!entitlement.allowedRoutes.includes('vendor-native') || parsedSourceBinding.data.kind !== 'provider_connection') {
            return { ok: false, reason: 'access_removed' };
        }
    }
    return {
        ok: true,
        binding: { resourceId: resource.id, resourceRevision: resource.revision, teamId: resource.teamId, deliveryMode: input.deliveryMode },
        entitlement,
        source,
        sourceBinding: parsedSourceBinding.data,
        custodianAccountId: resource.custodianAccountId,
        brokerPlacementFingerprint: resolveTeamCredentialBrokerPlacementFingerprint(resource),
        resource: {
            teamId: resource.teamId,
            custodianAccountId: resource.custodianAccountId,
            brokerMachineId: resource.brokerMachineId,
            brokerPoolId: resource.brokerPoolId,
            revision: resource.revision,
            sourceBindingJson: resource.sourceBindingJson,
            requestPolicyJson: resource.requestPolicyJson,
        },
    };
}

export async function validatePlannedSessionTeamCredentialResourceInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        resourceId: string;
        /** Omitted only when an established operation intentionally adopts the current resource revision. */
        expectedResourceRevision?: number;
        expectedBrokerMachineId?: string;
        brokerSelection?: TeamCredentialBrokerPlacementSelection;
        /** This operation's credential was qualified when the operation was
         * admitted; Team sign-in policy changes apply to new admissions only. */
        qualifiedAtAdmission?: true;
        /** Active admitted deployment verified by Home's signed execution owner (never observe roots). */
        acceptedDeployment?: Readonly<{ deploymentId: string; environmentId: string }>;
        deliveryMode: TeamCredentialRouteV1;
        plannedSession: PlannedSessionTeamCredentialContext;
        allowsAccountShare?: true;
        authentication: SessionAccessAuthentication;
    }> & SessionTeamCredentialSourceCheck,
): Promise<SessionTeamCredentialResourceValidationResult> {
    const visibleTeamIds = new Set(input.plannedSession.teamVisibilityTeamIds);
    return validateSessionTeamCredentialResourceForContextInTx(tx, {
        accountId: input.accountId,
        resourceId: input.resourceId,
        expectedResourceRevision: input.expectedResourceRevision,
        expectedBrokerMachineId: input.expectedBrokerMachineId,
        ...(input.brokerSelection ? { brokerSelection: input.brokerSelection } : {}),
        ...(input.qualifiedAtAdmission ? { qualifiedAtAdmission: true as const } : {}),
        deferSourceAuthenticationFailure: input.deferSourceAuthenticationFailure,
        ...(input.acceptedDeployment ? { acceptedDeployment: input.acceptedDeployment } : {}),
        deliveryMode: input.deliveryMode,
        authentication: input.authentication,
        policy: {
            primaryTeamId: input.plannedSession.primaryTeamId,
            allowsAccountShare: input.allowsAccountShare,
            isVisibleToTeam: async (teamId) => visibleTeamIds.has(teamId),
        },
    });
}

/**
 * Canonical pre-Session producer for the Runner's reviewed credential binding.
 * It reuses the planned Session admission owner and reveals one exact broker
 * Machine: the resource's own placement when it names a Machine, and otherwise
 * the Pool member the placement owner already selected for this activation. No
 * Session or broker lease is created by this bounded read.
 */
export async function resolvePlannedRunnerCredentialSelectionBindingInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        resourceId: string;
        expectedResourceRevision: number;
        plannedSession: PlannedSessionTeamCredentialContext;
        authentication: SessionAccessAuthentication;
        /** Exact persistent Machine already selected for this activation before review. */
        selectedBrokerMachineId?: string;
        /**
         * `per_request` while this activation is still choosing its broker, and
         * `established` for every later read of the exact target it froze.
         */
        selection?: TeamCredentialBrokerPlacementSelection;
    }>,
): Promise<
    | Readonly<{
        ok: true;
        binding: Readonly<{ v: 1; resourceId: string; brokerMachineId: string; revision: number }>;
        sourceBinding: Extract<SessionTeamCredentialResourceValidationResult, { ok: true }>['sourceBinding'];
    }>
    | Readonly<{ ok: false; reason: SessionTeamCredentialBindingRejection }>
> {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: { custodianAccountId: true, brokerMachineId: true, brokerPoolId: true },
    });
    if (!resource) return { ok: false, reason: "access_removed" };
    const placement = readTeamCredentialBrokerPlacement(resource);
    if (!placement.ok) return { ok: false, reason: "resource_corrupt" };
    if (placement.placement === null) return { ok: false, reason: "broker_unavailable" };
    let brokerMachineId: string;
    if (placement.placement.kind === "machine") {
        brokerMachineId = placement.placement.machineId;
        if (input.selectedBrokerMachineId !== undefined && input.selectedBrokerMachineId !== brokerMachineId) {
            return { ok: false, reason: "broker_unavailable" };
        }
    } else {
        // A Pool placement names no single Machine of its own. The exact member
        // is chosen once by the placement owner before review and then travels
        // in this activation's binding: a fresh selection must still be a
        // current member, while a later read of the established target is not
        // re-ACLed against membership edits made after the freeze.
        if (input.selectedBrokerMachineId === undefined) return { ok: false, reason: "broker_unavailable" };
        brokerMachineId = input.selectedBrokerMachineId;
    }
    const admitted = await validatePlannedSessionTeamCredentialResourceInTx(tx, {
        ...input,
        allowsAccountShare: true,
        deliveryMode: "brokered",
        expectedBrokerMachineId: brokerMachineId,
        ...(input.selection ? { brokerSelection: input.selection } : {}),
    });
    if (!admitted.ok) return admitted;
    return {
        ok: true,
        binding: {
            v: 1,
            resourceId: admitted.binding.resourceId,
            brokerMachineId,
            revision: admitted.binding.resourceRevision,
        },
        sourceBinding: admitted.sourceBinding,
    };
}

export async function validateExistingSessionTeamCredentialResourceInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        /** The admitted requester when the Home itself publishes the Turn for this Session. */
        homeRequesterAccountId?: string;
        resourceId: string;
        /** The detached Run's verified Team context, when it has one. */
        detachedTeamId?: string;
        teamCredentialOnly?: true;
        privateBroker?: true;
        expectedResourceRevision?: number;
        expectedBrokerMachineId?: string;
        brokerSelection?: TeamCredentialBrokerPlacementSelection;
        deliveryMode: TeamCredentialRouteV1;
    }> & SessionTeamCredentialQualificationInput & SessionTeamCredentialSourceCheck,
    observedSession?: SessionCredentialOwnerRow,
): Promise<SessionTeamCredentialResourceValidationResult> {
    const session = await admitSessionBindingOwnerInTx(tx, input, observedSession);
    if (!session.ok) return session;
    return validateSessionTeamCredentialResourceForContextInTx(tx, {
        ...input,
        accountId: input.homeRequesterAccountId ?? input.accountId,
        policy: existingSessionCredentialPolicy(
            tx, input.sessionId, input.detachedTeamId ?? session.primaryTeamId,
            !input.teamCredentialOnly && (input.homeRequesterAccountId === undefined || input.homeRequesterAccountId === input.accountId),
        ),
    });
}

/**
 * The retained check for a Team credential the Session's owner seals to a
 * Machine for this Session (a teammate's Full Machine). It reads the Session's
 * own direct binding row at this revision, which is what the member picked, so
 * a brokered or vendor-native pick has no row and is refused. Then the owner's
 * retained resource check runs for the Session's owner (never the Machine's
 * reader): membership, direct receipt, revision, Session-use policy and source.
 * Home runs it when the grant is set and again whenever the Machine reads it,
 * because leaving the Team or a resource change deletes no grant row.
 */
export async function validateSessionDirectTeamCredentialGrantInTx(
    tx: Tx,
    input: Readonly<{ sessionId: string; accountId: string; teamId: string | null; resourceId: string; resourceRevision: number; sealedContent: string }>,
): Promise<SessionTeamCredentialAdmissionResult> {
    const picked = await tx.sessionTeamCredentialBinding.findFirst({
        where: { sessionId: input.sessionId, resourceId: input.resourceId, resourceRevision: input.resourceRevision,
            slotKind: { endsWith: `:${"direct" satisfies TeamCredentialRouteV1}` } },
        select: { sessionId: true },
    });
    if (!picked) return { ok: false, reason: "binding_missing" };
    const admitted = await validateExistingSessionTeamCredentialResourceInTx(tx, {
        sessionId: input.sessionId, accountId: input.accountId, resourceId: input.resourceId,
        expectedResourceRevision: input.resourceRevision, deliveryMode: "direct", qualifiedAtAdmission: true,
    });
    if (!admitted.ok) return admitted;
    if (admitted.binding.teamId !== input.teamId) return { ok: false, reason: "binding_missing" };
    return matchesAdmittedDirectGrantSource(admitted, input.sealedContent) ? admitted
        : { ok: false, reason: "source_replaced_or_missing" };
}

function matchesAdmittedDirectGrantSource(
    admitted: Extract<SessionTeamCredentialResourceValidationResult, { ok: true }>,
    sealedContent: string,
): boolean {
    if (admitted.sourceBinding.kind !== "connected_pool") return true;
    const envelope = readTeamConnectedAccountSessionGrantEnvelopeV1(sealedContent);
    const source = admitted.source.requestPolicyCurrentness;
    // A pool can outlive a member's source. Renewal keeps the same member eligible.
    return Boolean(envelope && source.kind === "connected_pool"
        && filterTeamCredentialDirectPoolMembers(source.snapshot.members).some(({ account }) =>
            computeTeamCredentialSourceMemberKeyV1({
                kind: "connected_account", service: account.service, connectedAccountId: account.accountId,
            }) === envelope.sourceMemberKey));
}

export type SessionTeamCredentialBindingConsequence = SessionTeamCredentialBindingConsequenceV1;

/** The two session-use policies a Session-level access edit can invalidate. */
const CONDITIONAL_SESSION_USE_POLICIES = ["team_visibility_required", "team_context_required"] as const;

/**
 * Read-only preview for the Session access editor: the credential selections
 * this Session keeps only while one of the named Teams still holds the standing
 * it currently has.
 *
 * Both conditional policies travel because the editor offers both edits that can
 * invalidate them: removing a Team's grant ends `team_visibility_required`, and
 * moving the Session's context off a Team ends that Team's
 * `team_context_required`. The row carries which policy it depends on so the
 * confirmation reports only what the edit in hand actually breaks. It carries
 * a recipient-scoped opaque label projection; the later admission repeats
 * every decision and still fails closed.
 *
 * The editor asks about every Team in one call, so the preview costs one query
 * rather than one per grant row.
 */
export async function listSessionTeamCredentialBindingConsequencesInTx(
    tx: Tx,
    input: Readonly<{ sessionId: string; teamIds: readonly string[]; actorAccountId: string }>,
): Promise<readonly SessionTeamCredentialBindingConsequence[]> {
    if (input.teamIds.length === 0) return [];
    const rows = (await Promise.all(portableQueryChunks({
        values: [...new Set(input.teamIds)], bindingsPerValue: 1,
        fixedBindings: CONDITIONAL_SESSION_USE_POLICIES.length + 2, // Session id and Prisma OFFSET.
    }).map(teamIds => tx.sessionTeamCredentialBinding.findMany({
        where: {
            sessionId: input.sessionId,
            resource: {
                teamId: { in: [...teamIds] },
                sessionUsePolicy: { in: [...CONDITIONAL_SESSION_USE_POLICIES] },
            },
        },
        select: { resource: { select: { id: true, teamId: true, sessionUsePolicy: true, displayName: true } } },
        orderBy: [{ resourceId: "asc" }],
    })))).flat().sort((left, right) => left.resource.id < right.resource.id ? -1 : left.resource.id > right.resource.id ? 1 : 0);
    const seen = new Set<string>();
    return rows.flatMap(({ resource }) => {
        if (seen.has(resource.id)) return [];
        seen.add(resource.id);
        const policy = CONDITIONAL_SESSION_USE_POLICIES
            .find((candidate) => candidate === resource.sessionUsePolicy);
        if (!policy) return [];
        const displayName = projectTeamCredentialResourceDisplayNameForRecipient({
            serialized: resource.displayName,
            recipientAccountId: input.actorAccountId,
        });
        return displayName === null || resource.teamId === null ? [] : [{ resourceId: resource.id, teamId: resource.teamId, policy, displayName }];
    });
}

/**
 * Admit a bound resource using current Team authority; the binding is only a
 * witness of the accepted selection — which resource, on which route.
 *
 * The witness's recorded revision is deliberately not a precondition here. The
 * resource revision is a mutable policy fact rechecked online against the
 * current resource on every use; the expected revision is a precondition of the
 * selection mutation only, not a second persisted mirror that every later
 * policy edit would strand (`04-private-iroh-broker-transport.md:272`,
 * `11-integrated-security-qa-and-completion.md` A2(4)). No production writer
 * advances the witness after a resource edit, and none is needed.
 */
export async function admitSessionTeamCredentialBindingInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        accountId: string;
        slot: SessionTeamCredentialSlotV1;
        deliveryMode: TeamCredentialRouteV1;
        authentication: SessionAccessAuthentication;
        expectedResourceId?: string;
        /**
         * A revision the caller itself presents (a fresh open's accepted one);
         * never the witness's recorded revision.
         */
        expectedResourceRevision?: number;
        /** The broker Machine this operation already froze, when it has one. */
        expectedBrokerMachineId?: string;
        brokerSelection?: TeamCredentialBrokerPlacementSelection;
        /** This operation's credential was qualified when the operation was
         * admitted; Team sign-in policy changes apply to new admissions only. */
        qualifiedAtAdmission?: true;
    }> & SessionTeamCredentialSourceCheck,
    observedSession?: SessionCredentialOwnerRow,
): Promise<SessionTeamCredentialAdmissionResult> {
    const binding = await readSessionTeamCredentialBindingInTx(tx, input);
    if (!binding || (input.expectedResourceId !== undefined && binding.resourceId !== input.expectedResourceId)) {
        return { ok: false, reason: "binding_missing" };
    }
    return validateExistingSessionTeamCredentialResourceInTx(tx, {
        sessionId: input.sessionId,
        accountId: input.accountId,
        resourceId: binding.resourceId,
        ...(input.expectedResourceRevision !== undefined
            ? { expectedResourceRevision: input.expectedResourceRevision }
            : {}),
        ...(input.expectedBrokerMachineId !== undefined
            ? { expectedBrokerMachineId: input.expectedBrokerMachineId }
            : {}),
        ...(input.brokerSelection ? { brokerSelection: input.brokerSelection } : {}),
        ...(input.qualifiedAtAdmission ? { qualifiedAtAdmission: true as const } : {}),
        deferSourceAuthenticationFailure: input.deferSourceAuthenticationFailure,
        deliveryMode: binding.deliveryMode,
        authentication: input.authentication,
    }, observedSession);
}

export type ExecutionRunCredentialContext = Readonly<{
    /** The assigned Workflow's Home-verified admitted context. */
    workflowOriginSessionId?: string;
    workflowTeamId?: string;
    /** Its requester started this detached Run themselves: no Workflow did. */
    startedWithoutWorkflow?: true;
    /** The detached Run's accepted Source address, qualified for this Home. */
    projectSourceRef?: ProjectSourcesReadInputV1;
}>;

/** The operation that uses a Team credential. */
export type TeamCredentialOperationConsumer =
    | Readonly<{ kind: "platform_operation" | "action_operation"; resourceId: string }>
    | Readonly<{ kind: "private_broker_operation"; resourceId: string; sessionId: string | null }>
    | Readonly<{ kind: "provider_model_catalog"; resourceId: string; plannedSession?: PlannedSessionTeamCredentialContextV1 }>
    | Readonly<{ kind: "session"; sessionId: string; resourceId?: string }>
    | (ExecutionRunCredentialContext & Readonly<{
        kind: "execution_run";
        /** The Run's host Session, or null for a detached Run. */
        parentSessionId: string | null;
        /** The resource this Run's own admitted operation names. */
        resourceId: string;
    }>);

/**
 * The one current-authority admission for a credential consumer.
 *
 * A Session is admitted through its accepted selection witness. An Execution
 * Run is its own independently owned binding (`PLAN.md` §2.3): it is admitted
 * for the exact resource its Home-admitted operation names — never through its
 * parent Session's selection, so a Run on B beside a parent on A works and does
 * not follow later parent edits. An attached Run still runs in its parent
 * Session's context, so the parent's ownership and Session-use policy (Team
 * context and visibility) apply to it. A detached Run dispatched by an
 * admitted Workflow uses that Workflow's verified origin for this policy.
 * Catalog reads for a new Session use its proposed context. Other finite operations have no Session context.
 */
export async function admitTeamCredentialOperationBindingInTx(
    tx: Tx,
    input: Readonly<{
        consumer: TeamCredentialOperationConsumer;
        accountId: string;
        slot: SessionTeamCredentialSlotV1;
        deliveryMode: TeamCredentialRouteV1;
        authentication: SessionAccessAuthentication;
        /** Only Home's verified pool-member admission supplies this override. */
        poolMemberResourceId?: string;
        /** An exact prospective Direct model choice, proved by the Session grant owner or by the signed start of one detached Run. */
        admittedDirectModelChange?: AssignedProviderModelCredentialBinding;
        /** A fresh open's accepted revision; every other use adopts the current one. */
        expectedResourceRevision?: number;
        expectedBrokerMachineId?: string;
        brokerSelection?: TeamCredentialBrokerPlacementSelection;
        /** This operation's credential was qualified when the operation was
         * admitted; Team sign-in policy changes apply to new admissions only. */
        qualifiedAtAdmission?: true;
        /** Active admitted deployment verified by Home's signed execution owner (never observe roots). */
        acceptedDeployment?: Readonly<{ deploymentId: string; environmentId: string }>;
    }> & SessionTeamCredentialSourceCheck,
    observedSession?: SessionCredentialOwnerRow,
): Promise<SessionTeamCredentialAdmissionResult> {
    const placement = {
        ...(input.expectedResourceRevision !== undefined
            ? { expectedResourceRevision: input.expectedResourceRevision }
            : {}),
        ...(input.expectedBrokerMachineId !== undefined
            ? { expectedBrokerMachineId: input.expectedBrokerMachineId }
            : {}),
        ...(input.brokerSelection ? { brokerSelection: input.brokerSelection } : {}),
        ...(input.qualifiedAtAdmission ? { qualifiedAtAdmission: true as const } : {}),
        deferSourceAuthenticationFailure: input.deferSourceAuthenticationFailure,
        ...(input.acceptedDeployment ? { acceptedDeployment: input.acceptedDeployment } : {}),
    };
    if (input.consumer.kind === "session") {
        const prospective = input.admittedDirectModelChange;
        if (prospective) {
            const admitted = await validateExistingSessionTeamCredentialResourceInTx(tx, {
                sessionId: input.consumer.sessionId,
                accountId: input.accountId,
                authentication: input.authentication,
                resourceId: prospective.resourceId,
                deliveryMode: prospective.deliveryMode,
                ...placement,
                expectedResourceRevision: prospective.expectedResourceRevision,
            }, observedSession);
            const exact = validateResolvedSessionTeamCredentialBindingIntent(admitted, prospective);
            return exact.ok ? admitted : exact;
        }
        if (input.poolMemberResourceId !== undefined) {
            return await validateExistingSessionTeamCredentialResourceInTx(tx, {
                sessionId: input.consumer.sessionId,
                accountId: input.accountId,
                resourceId: input.poolMemberResourceId,
                deliveryMode: input.deliveryMode,
                authentication: input.authentication,
                ...placement,
            }, observedSession);
        }
        return await admitSessionTeamCredentialBindingInTx(tx, {
            sessionId: input.consumer.sessionId,
            accountId: input.accountId,
            expectedResourceId: input.consumer.resourceId,
            slot: input.slot,
            deliveryMode: input.deliveryMode,
            authentication: input.authentication,
            ...placement,
        }, observedSession);
    }
    if (input.consumer.kind === "private_broker_operation") {
        const { sessionId, resourceId } = input.consumer;
        const request = {
            ...placement, resourceId, accountId: input.accountId, deliveryMode: "brokered" as const,
            authentication: input.authentication, privateBroker: true as const,
        };
        return sessionId === null
            ? validateSessionTeamCredentialResourceForContextInTx(tx, {
                ...request, policy: { primaryTeamId: null, isVisibleToTeam: async () => false },
            })
            : validateExistingSessionTeamCredentialResourceInTx(tx, { ...request, sessionId, teamCredentialOnly: true }, observedSession);
    }
    const run = input.consumer.kind === "execution_run" ? input.consumer : null;
    let primaryTeamId = run?.workflowTeamId ?? null;
    if (!primaryTeamId && run?.projectSourceRef) {
        const project = await resolveProjectSourceAccessInTx(tx, input.accountId, run.projectSourceRef.sourceId, {
            env: input.authentication.env,
            authenticationAuthority: input.authentication.authority,
            authenticationEvidence: input.authentication.authenticationEvidence,
        });
        if (project.ok && project.owner.kind === 'team') primaryTeamId = project.owner.teamId;
    }
    const policySessionId = run?.parentSessionId ?? run?.workflowOriginSessionId;
    if (policySessionId !== undefined) {
        return await validateExistingSessionTeamCredentialResourceInTx(tx, {
            sessionId: policySessionId,
            accountId: input.accountId,
            resourceId: input.poolMemberResourceId ?? input.consumer.resourceId,
            ...(primaryTeamId ? { detachedTeamId: primaryTeamId } : {}),
            ...(!run?.parentSessionId || run.workflowOriginSessionId || run.workflowTeamId ? { teamCredentialOnly: true as const } : {}),
            ...placement,
            deliveryMode: input.deliveryMode,
            authentication: input.authentication,
        }, observedSession);
    }
    const admitted = await validatePlannedSessionTeamCredentialResourceInTx(tx, {
        accountId: input.accountId,
        resourceId: input.poolMemberResourceId ?? input.consumer.resourceId,
        ...placement,
        deliveryMode: input.deliveryMode,
        // A personal loan of a model serves the detached Run its borrower started, as it serves their Session. A Workflow's Run stays out.
        ...(input.consumer.kind === "provider_model_catalog" || (input.consumer.kind === "action_operation" && !input.acceptedDeployment)
            || (run?.startedWithoutWorkflow && input.slot.kind === "provider_model")
            ? { allowsAccountShare: true as const } : {}),
        plannedSession: (input.consumer.kind === "provider_model_catalog" ? input.consumer.plannedSession : undefined)
            ?? { primaryTeamId, teamVisibilityTeamIds: [] },
        authentication: input.authentication,
    });
    if (!run || !input.admittedDirectModelChange || !admitted.ok) return admitted;
    // The lender's allowed models, protocols and reasoning apply to this start as they do to a Session's.
    const exact = validateResolvedSessionTeamCredentialBindingIntent(admitted, input.admittedDirectModelChange);
    if (!exact.ok) return exact;
    const directAdmission = exact.directSelection?.directAdmission;
    return directAdmission ? { ...admitted, directAdmission } : admitted;
}
