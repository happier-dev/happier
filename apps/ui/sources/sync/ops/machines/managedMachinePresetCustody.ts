import { ensureHostedTermsOptIn, hostedTermsDeclined } from '@/components/account/auth/ensureHostedTermsOptIn';
import type { AutomationArmingGrantV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { readHeldWorkflowSetupRefusalV1 } from '@happier-dev/protocol/workflows/workflowSessionContentPlacementV1';
import {
    projectArmedWorkflowRunMaterialV1,
    readHostedArmedWorkflowProjectFilesCopySourceOperandV1,
    type ProjectArmedWorkflowRunMaterialV1Input,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { readRunProviderRefusalV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { readArmedWorkflowSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import {
    openAdmittedManagedMachinePresetRecipientProjectionV1,
    openManagedMachinePresetRecipientProjectionWithDataKeyV1,
    type ManagedMachinePresetContentV1,
    type ManagedMachinePresetRecipientProjectionV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type {
    MachineSetupPlanResultV1,
    MachineSetupSourceApplyV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import { AccountEncryptionMaterialUnavailableError } from "@/sync/encryption/accountEncryptionMaterialUnavailable";
import { MachineSetupSourceEntryV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import {
    hydrateManagedOpaqueSetupSourcePresentationsV1,
    type ManagedOpaqueSetupSourcePresentationV1,
} from '@happier-dev/cli-common/machines/managed';

import {
    captureLazyActionAccountContext,
    type LazyActionAccountContext,
} from '@/sync/ops/actions/actionAccountContext';
import { readOwnMachineRecipientForAccountV1 } from '@/sync/ops/account/readOwnApiTokenComputers';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { classifyAccountStorageReadFailure } from '@/sync/encryption/accountStorageContext';
import {
    captureSavedSecretReferenceRevisionsInContext, readSavedSecretContentsInContext, readSavedSecretReferenceInContext,
} from '@/sync/api/account/apiSavedSecretCatalog';

type ProjectionOpenParams = Readonly<{
    presetId: string;
    mode: 'plain' | 'e2ee';
    projection: ManagedMachinePresetRecipientProjectionV1;
    expectedTeamId?: string;
}>;

/** A captured Plain Account remains deliberately keyless. */
export type ManagedMachinePresetPlainCustodyV1 = Readonly<{
    accountId: string;
    mode: 'plain';
    open(params: ProjectionOpenParams): ManagedMachinePresetContentV1 | null;
    dispose(): void;
}>;

/** Copied E2EE material lives only for an exact recipient-projection open. */
export type ManagedMachinePresetE2eeCustodyV1 = Readonly<{
    accountId: string;
    mode: 'e2ee';
    open(params: ProjectionOpenParams): ManagedMachinePresetContentV1 | null | Promise<ManagedMachinePresetContentV1 | null>;
    openDataKey(envelope: string): Promise<Uint8Array | null>;
    openCurrentDataKey(envelope: string): Promise<Uint8Array | null>;
    readXWingPublicKey(): Promise<Uint8Array | undefined>;
    sealOwnDataKey(dataKey: Uint8Array): Promise<string | undefined>;
    /** Run an in-memory same-DEK operation before this copied key is disposed. */
    withAccountKey<TResult>(operation: (params: Readonly<{ accountId: string; accountKey: Uint8Array }>) => TResult): TResult | null;
    dispose(): void;
}>;
export type ManagedMachinePresetCustodyV1 = ManagedMachinePresetPlainCustodyV1 | ManagedMachinePresetE2eeCustodyV1;

/**
 * One captured Account can open several exact recipient projections during one
 * finite read. It owns copied E2EE material only; its caller retains the
 * Action Account lifetime and must dispose that separately.
 */
export type ManagedMachinePresetReadCustodyV1 = Readonly<{
    open(mode: 'plain' | 'e2ee'): Promise<ManagedMachinePresetCustodyV1 | null>;
    dispose(): Promise<void>;
}>;

export type ManagedMachineSetupSourcePresentationV1 = ManagedOpaqueSetupSourcePresentationV1;

/** A Plan or Apply input without opened projections: local source copies open, opaque copies stay unavailable. */
export function presentUnresolvedMachineSetupSources(
    sources: MachineSetupSourceApplyV1,
): readonly ManagedMachineSetupSourcePresentationV1[] {
    return sources.map((source) => {
        const local = MachineSetupSourceEntryV1Schema.safeParse(source);
        return local.success
            ? { kind: 'opened' as const, source: local.data }
            : { kind: 'unavailable' as const, source };
    });
}

/**
 * Plain stored content still belongs to the captured Action Account lifetime,
 * but never needs Account encryption material. Keeping that distinction here
 * lets a keyless Plain resource open for an E2EE viewer without treating the
 * viewer's key availability as resource authority.
 */
export function captureManagedMachinePresetPlainCustodyV1(params: Readonly<{
    account: LazyActionAccountContext;
    expectedAccountId?: string;
    signal?: AbortSignal;
}>): ManagedMachinePresetPlainCustodyV1 | null {
    try {
        if (params.expectedAccountId !== undefined && params.account.accountId !== params.expectedAccountId) return null;
        const assertCurrent = () => {
            params.signal?.throwIfAborted();
            params.account.assertCurrent();
        };
        assertCurrent();
        return Object.freeze({
            accountId: params.account.accountId,
            mode: 'plain' as const,
            open: ({ presetId, mode, projection }: ProjectionOpenParams) => {
                assertCurrent();
                return mode === 'plain' ? openAdmittedManagedMachinePresetRecipientProjectionV1({ presetId, mode, projection }) : null;
            },
            dispose: () => {},
        });
    } catch (error) {
        const reason = classifyAccountStorageReadFailure(error, params.signal);
        if (reason === 'cancelled' || reason === 'scope-retired') throw error;
        return null;
    }
}

/**
 * Capture the existing Action Account's current E2EE material without taking
 * ownership of that Action context. The caller owns context disposal; this
 * custody object owns only its copied private key.
 */
export async function captureManagedMachinePresetCustodyV1(params: Readonly<{
    account: LazyActionAccountContext;
    expectedAccountId?: string;
    /** Stored resource mode selects whether this capture may request E2EE material. */
    resourceMode?: 'plain' | 'e2ee';
    signal?: AbortSignal;
}>): Promise<ManagedMachinePresetCustodyV1 | null> {
    try {
        if (params.expectedAccountId !== undefined && params.account.accountId !== params.expectedAccountId) return null;
        if (params.resourceMode === 'plain') return captureManagedMachinePresetPlainCustodyV1(params);
        const { accountMode, encryption } = await params.account.resolveAccountEncryption(params.signal);
        params.account.assertCurrent();
        const assertCurrent = () => {
            params.signal?.throwIfAborted();
            params.account.assertCurrent();
        };
        if (accountMode === 'plain') return captureManagedMachinePresetPlainCustodyV1(params);
        if (!encryption) return null;
        let accountKey: Uint8Array | null = null;
        try {
            accountKey = encryption.getContentPrivateKey().slice();
        } catch (error) {
            if (!(error instanceof AccountEncryptionMaterialUnavailableError)) throw error;
        }
        let disposed = false;
        const openDataKey = async (envelope: string, currentDataKeyOnly = false) => {
            assertCurrent();
            if (disposed) return null;
            const key = await encryption.decryptEncryptionKey(envelope, {
                serverId: params.account.serverId, accountId: params.account.accountId,
                dataKeyPurpose: 'machine-preset', currentDataKeyOnly, workClass: 'interactive', signal: params.signal,
            });
            try {
                assertCurrent();
                if (!disposed) return key;
            } catch (error) {
                key?.fill(0);
                throw error;
            }
            key?.fill(0);
            return null;
        };
        return Object.freeze({
            accountId: params.account.accountId,
            mode: 'e2ee' as const,
            open: ({ presetId, mode, projection, expectedTeamId }: ProjectionOpenParams) => {
                assertCurrent();
                if (disposed) return null;
                if (mode === 'plain') return openAdmittedManagedMachinePresetRecipientProjectionV1({ presetId, mode, projection });
                return openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection, openDataKey, expectedTeamId });
            },
            openDataKey,
            openCurrentDataKey: (envelope: string) => openDataKey(envelope, true),
            readXWingPublicKey: async () => {
                assertCurrent();
                if (disposed) return undefined;
                const publicKey = await encryption.readOwnAccountXWingPublicKey();
                assertCurrent();
                return disposed ? undefined : publicKey;
            },
            sealOwnDataKey: async dataKey => {
                assertCurrent();
                if (disposed) return undefined;
                try {
                    const sealed = await encryption.sealOwnResourceDataKey(dataKey, { custody: 'content-root', purpose: 'machine-preset' });
                    assertCurrent();
                    return disposed ? undefined : encodeBase64(sealed, 'base64');
                } catch (error) {
                    if (error instanceof PairingContentRelinkRequiredError) return undefined;
                    throw error;
                }
            },
            withAccountKey: operation => {
                assertCurrent();
                return disposed || !accountKey ? null : operation({ accountId: params.account.accountId, accountKey });
            },
            dispose: () => {
                if (disposed) return;
                disposed = true;
                accountKey?.fill(0);
            },
        });
    } catch (error) {
        const reason = classifyAccountStorageReadFailure(error, params.signal);
        if (reason === 'cancelled' || reason === 'scope-retired') throw error;
        return null;
    }
}

/** Capture only the E2EE branch for readers that do not need a Plain Account context. */
export async function captureManagedMachinePresetE2eeCustodyV1(params: Readonly<{
    account: LazyActionAccountContext;
    expectedAccountId?: string;
    signal?: AbortSignal;
}>): Promise<ManagedMachinePresetE2eeCustodyV1 | null> {
    const custody = await captureManagedMachinePresetCustodyV1({ ...params, resourceMode: 'e2ee' });
    if (custody?.mode === 'e2ee') return custody;
    custody?.dispose();
    return null;
}

export type PrepareHostedWorkflowAutomationArmV1Input = Readonly<{
    account: LazyActionAccountContext;
    preset: Pick<ManagedMachinePresetV1, 'id' | 'homeId' | 'revision' | 'setupRevision' | 'archivedAt'
        | 'owner' | 'controller' | 'controllerPoolId' | 'contentEncryptionMode'>
        & Readonly<{ recipientProjection: ManagedMachinePresetRecipientProjectionV1 }>;
    material: Omit<ProjectArmedWorkflowRunMaterialV1Input, 'preset' | 'scopedPreset' | 'hostedWakeCredential' | 'projectFilesCopySourceRecipient'>;
    authoring: Omit<Extract<Parameters<LazyActionAccountContext['prepareAutomationArmingGrant']>[0],
        { kind: 'hosted-workflow' }>, 'kind' | 'material'>;
    readPrivateProvision?: (funding: ManagedMachinePresetContentV1['funding']) =>
        Promise<Pick<PrepareHostedWorkflowAutomationArmV1Input['authoring'], 'privateBroker' | 'brokerRental'>>;
    /** Nobody pressed Save. A connection that is gone is stored as such, so the step stops and names it. */
    renewal: boolean;
    interactiveTerms?: boolean;
    signal?: AbortSignal;
}>;

/** What a person changed about a cloud key: the Saved Secret that holds it, or the connected account it belongs to. */
export type ChangedCloudKeyV1 = Readonly<{ savedSecretId: string }> | Readonly<{ connectedAccount: QualifiedConnectedAccountRef }>;

/**
 * Whether an arm made from this preset holds a copy of the key that changed. A link holds no key itself: its account
 * does, and the Saved Secret that account keeps its key in.
 */
export async function doesPresetArmHoldCloudKeyV1(input: Readonly<{
    account: LazyActionAccountContext;
    content: ManagedMachinePresetContentV1;
    changed: ChangedCloudKeyV1;
    signal?: AbortSignal;
}>): Promise<boolean> {
    const { account, content, changed, signal } = input;
    const allowed = content.hostedProviderSecretRef;
    if (!allowed) return false;
    const reference = formatSharedSavedSecretRefV1(allowed.resourceId);
    const catalog = await readSavedSecretContentsInContext(account, [reference], signal);
    const selected = catalog.ok ? catalog.contents.get(reference)?.content : undefined;
    if (selected?.v !== 3) return 'savedSecretId' in changed && changed.savedSecretId === allowed.resourceId;
    if ('connectedAccount' in changed) return selected.source.kind === 'qualified-connected-account'
        && sameQualifiedConnectedAccountRef(selected.source.ref, changed.connectedAccount);
    const prepared = await prepareHostedWorkflowWakeCredential({ account, content, resources: [], signal });
    return prepared?.hostedWakeCredential?.sourceSecret?.resourceId === changed.savedSecretId;
}

async function prepareHostedWorkflowWakeCredential(input: Readonly<{
    account: LazyActionAccountContext;
    content: ManagedMachinePresetContentV1;
    resources: AutomationArmingGrantV1['resources'];
    signal?: AbortSignal;
}>): Promise<Readonly<{
    content: ManagedMachinePresetContentV1;
    resources: AutomationArmingGrantV1['resources'];
    hostedWakeCredential?: ProjectArmedWorkflowRunMaterialV1Input['hostedWakeCredential'];
}> | null> {
    const { account, content, signal } = input;
    const allowed = content.hostedProviderSecretRef;
    if (!allowed) return { content, resources: input.resources };
    const reference = formatSharedSavedSecretRefV1(allowed.resourceId);
    const catalog = await readSavedSecretContentsInContext(account, [reference], signal);
    const selected = catalog.ok ? catalog.contents.get(reference) : undefined;
    if (!selected || selected.entry.relationship !== 'owner' || selected.content.v === 2 || selected.content.v === 4
        || !selected.content.hostedWorkerConsents?.some(consent =>
            consent.service === 'always_on' && consent.purpose === 'cloud_machine_wake')) return null;
    // The preset allows this key also after an edit. The arm is held to the revision it is made with, which the Home checks again.
    const pin = { resourceId: allowed.resourceId, resourceRevision: selected.revision };
    const armed = { ...content, hostedProviderSecretRef: pin };

    const ownerAccountId = account.accountId;
    const savedPin = input.resources.find(resource => resource.kind === 'savedSecret' && resource.resourceId === pin.resourceId
        && resource.resourceRevision !== undefined);
    if (savedPin?.kind === 'savedSecret' && (savedPin.ownerAccountId !== ownerAccountId || savedPin.resourceRevision !== pin.resourceRevision)) {
        return null;
    }
    const resources = savedPin ? [...input.resources] : [...input.resources, { kind: 'savedSecret' as const, ownerAccountId, ...pin }];
    if (selected.content.v === 1) return { content: armed, resources };

    const { ref } = selected.content.source;
    if (ref.service.pluginId !== content.launch?.provider.pluginId) return null;
    // Only a Preset with a connected account needs its sign-in owners.
    const [{ parseConnectedAccountConfigurationRecordContent, readQualifiedConnectedAccountCredentialMaterial },
        { createUiConnectedAccountCredentialPersistence }] = await Promise.all([
        import('@happier-dev/cli-common/connectedAccounts'), import('@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence')]);
    const persistence = createUiConnectedAccountCredentialPersistence(account, signal);
    let sourceSecret: HostedWorkerSecretPinV1 | undefined;
    const held = await readQualifiedConnectedAccountCredentialMaterial({
        account: ref, getAccountEncryptionMode: () => persistence.content.resolveAccountMode(),
        readCredential: ({ ref }) => persistence.readCredential(ref),
        openCredentialContent: (mode, envelope) => persistence.content.open('credential', mode, envelope),
        secrets: {
            async admit(references) {
                if (references.length !== 1) throw new Error('hosted_wake_credential_unavailable');
                const { savedSecretRevisions: [current] } = await captureSavedSecretReferenceRevisionsInContext(account, { references, signal });
                if (!current) throw new Error('hosted_wake_credential_unavailable');
                sourceSecret = { resourceId: current.resourceId, resourceRevision: current.expectedRevision };
                return { async read(requested) {
                    if (requested !== references[0]) return null;
                    const opened = await readSavedSecretReferenceInContext(account, requested, signal, {
                        expectedRevision: current.expectedRevision, requireManage: true,
                    });
                    return opened.ok ? opened.value : null;
                } };
            },
            async read() { return null; },
        },
        signal,
    });
    const token = held?.credential.values.token;
    if (!held || held.storageMode !== 'e2ee' || typeof token !== 'string' || !token.trim()) return null;
    const { credentialRevision, configurationRevision } = held.snapshot;
    const connected = resources.find(resource => resource.kind === 'connectedService' && sameQualifiedConnectedAccountRef(resource.ref, ref));
    if (connected?.kind === 'connectedService' && (connected.ownerAccountId !== ownerAccountId
        || connected.credentialRevision !== credentialRevision || connected.teamCredentialResource)) return null;
    if (!connected) resources.push({ kind: 'connectedService', ownerAccountId, ref, credentialRevision });

    let configuration: NonNullable<ProjectArmedWorkflowRunMaterialV1Input['hostedWakeCredential']>['configuration'];
    if (configurationRevision !== null) {
        const row = await persistence.readConfiguration(ref);
        if (!row || row.revisionSemantics !== 'revisioned' || row.configurationRevision !== configurationRevision) return null;
        const opened = await persistence.content.open('configuration', 'e2ee', row.configurationContent);
        const parsed = parseConnectedAccountConfigurationRecordContent(opened, configurationRevision, 'account');
        configuration = { revision: configurationRevision, values: { ...parsed.values } };
    }
    return { content: armed, resources, hostedWakeCredential: {
        ref, credentialRevision, token, ...(sourceSecret ? { sourceSecret } : {}), ...(configuration ? { configuration } : {}),
    } };
}

/** Open the selected source inside Account custody and prepare only its arm-scoped copy. */
export async function prepareHostedWorkflowAutomationArmV1(
    input: PrepareHostedWorkflowAutomationArmV1Input,
): Promise<AutomationArmingGrantV1 | null> {
    const { account, preset, material, authoring, renewal, signal } = input;
    const assertCurrent = () => {
        signal?.throwIfAborted();
        account.assertCurrent();
    };
    assertCurrent();
    if (account.serverIdentityId !== preset.homeId || account.accountId !== material.accountId
        || preset.owner.kind !== 'account' || preset.owner.accountId !== account.accountId
        || preset.archivedAt !== undefined || preset.controller || preset.controllerPoolId
        || preset.contentEncryptionMode !== 'e2ee') return null;
    // The copy is sealed to the Home's exact Setup pin. A row without one comes from a Home that can't hold
    // this copy, so it is refused with that cause before any key is opened, never sealed to an assumed pin.
    const { setupRevision } = preset;
    if (setupRevision === undefined) {
        throw Object.assign(new Error('automation_hosted_escrow_not_supported'), { code: 'automation_hosted_escrow_not_supported' });
    }

    const custody = await captureManagedMachinePresetE2eeCustodyV1({ account, expectedAccountId: material.accountId, signal });
    if (!custody) return null;
    let content: ManagedMachinePresetContentV1 | null;
    try {
        content = await openManagedMachinePresetRecipientProjectionWithDataKeyV1({
            presetId: preset.id, projection: preset.recipientProjection, openDataKey: custody.openCurrentDataKey,
        });
    } finally {
        custody.dispose();
    }
    assertCurrent();
    if (!content) return null;
    const refusal = readHeldWorkflowSetupRefusalV1(content.setup);
    if (refusal) throw Object.assign(new Error(refusal), { code: refusal });
    const provision = await input.readPrivateProvision?.(content.funding);
    assertCurrent();
    const privateProvision = provision?.privateBroker || provision?.brokerRental || authoring.privateBroker || authoring.brokerRental;
    if (privateProvision) {
        if (content.hostedProviderSecretRef) return null;
        if (!await ensureHostedTermsOptIn({ account, contexts: ['cloud_machine'], signal,
            interactive: !renewal && input.interactiveTerms === true })) throw hostedTermsDeclined();
    }
    const wake = privateProvision
        ? { content, resources: authoring.resources, hostedWakeCredential: undefined }
        : await prepareHostedWorkflowWakeCredential({ account, content, resources: authoring.resources, signal }).catch(() => {
        assertCurrent();
        return null;
    });
    assertCurrent();
    if (!wake) return null;
    const { readHeldSignInChoicesInContext, readKeysHomeCannotHoldInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
    const steps = await readHeldSignInChoicesInContext(account,
        readArmedWorkflowSignInNeedsV1({ definition: material.definition.content, workflowCopy: material.workflowCopy, roles: material.roles }), signal);
    if (!renewal && steps?.signIns.providers) {
        const workflow = material.workflowCopy?.target?.definition ?? material.definition.content.inlineDefinition;
        const refused = readRunProviderRefusalV1(steps.signIns.providers, [...(workflow ? [workflow] : []),
            ...Object.values(material.workflowCopy?.children ?? {}).map(child => child.definition)],
        await readKeysHomeCannotHoldInContext(account, steps.providerKeyRefs, signal));
        if (refused) throw Object.assign(new Error(refused.code), { code: refused.code, ...(refused.blockId ? { details: refused } : {}) });
    }
    assertCurrent();

    const copyDataKey = getRandomBytes(32);
    try {
        const { homeId, id, revision } = preset;
        const scopedPreset = { homeId, id, revision, setupRevision, content: wake.content, copyDataKey: encodeBase64(copyDataKey) };
        const sourceOperand = readHostedArmedWorkflowProjectFilesCopySourceOperandV1({ definition: material.definition.content, scopedPreset });
        const projectFilesCopySourceRecipient = sourceOperand
            ? await readOwnMachineRecipientForAccountV1({ request: account.request, homeId, accountId: account.accountId,
                contentRoot: material.contentRoot, machineId: sourceOperand.input.machineId, signal })
            : null;
        assertCurrent();
        const projected = projectArmedWorkflowRunMaterialV1({
            ...material, preset, signIns: steps?.signIns,
            scopedPreset,
            hostedWakeCredential: wake.hostedWakeCredential,
            ...(projectFilesCopySourceRecipient ? { projectFilesCopySourceRecipient } : {}),
        });
        if (!projected) return null;
        const prepared = await account.prepareAutomationArmingGrant({
            ...authoring, ...provision, kind: 'hosted-workflow', material: projected,
            // Named without a revision: each account is read as it is when the Run is due, if its owner still allows it then.
            // So is each key of their Provider connections.
            resources: [...wake.resources, ...(steps?.accounts ?? []).map(ref => ({ kind: 'connectedService' as const, ownerAccountId: account.accountId, ref })),
                ...(steps?.providerKeyRefs ?? []).flatMap(ref => {
                    const key = parseSavedSecretRefV1(ref);
                    return key.kind === 'shared_resource' ? [{ kind: 'savedSecret' as const, ownerAccountId: account.accountId, resourceId: key.resourceId }] : [];
                })],
        }, signal);
        assertCurrent();
        return prepared?.grant ?? null;
    } finally {
        copyDataKey.fill(0);
    }
}

/**
 * Lazily selects the captured resource-mode branch once per finite read.
 * Plain projections remain keyless; an E2EE projection obtains one copied
 * current Account key and keeps it only until the containing reader closes.
 */
export function createManagedMachinePresetReadCustodyV1(params: Readonly<{
    account: LazyActionAccountContext;
    expectedAccountId?: string;
    signal?: AbortSignal;
}>): ManagedMachinePresetReadCustodyV1 | null {
    if (params.expectedAccountId !== undefined && params.account.accountId !== params.expectedAccountId) return null;
    let plain: Promise<ManagedMachinePresetCustodyV1 | null> | null = null;
    let e2ee: Promise<ManagedMachinePresetCustodyV1 | null> | null = null;
    let disposed = false;
    return Object.freeze({
        open: async mode => {
            if (disposed) return null;
            if (mode === 'plain') {
                plain ??= captureManagedMachinePresetCustodyV1({ ...params, resourceMode: 'plain' });
                return await plain;
            }
            // An Account without encryption answers with its Plain custody, so a reader can tell it from missing key material.
            e2ee ??= captureManagedMachinePresetCustodyV1({ ...params, resourceMode: 'e2ee' });
            return await e2ee;
        },
        dispose: async () => {
            if (disposed) return;
            disposed = true;
            const plainCustody = plain ? await plain : null;
            const e2eeCustody = e2ee ? await e2ee : null;
            plainCustody?.dispose();
            e2eeCustody?.dispose();
        },
    });
}

/**
 * Opens only the exact recipient projections that accompanied one Setup Plan.
 * Its result is local presentation state: the original Plan remains opaque and
 * is the sole source for a later Action Apply.
 */
export async function openManagedMachineSetupPlanSourcesV1(params: Readonly<{
    serverId?: string;
    accountId?: string;
    plan: Pick<MachineSetupPlanResultV1, 'sources' | 'resolvedSources'>;
    signal?: AbortSignal;
}>): Promise<readonly ManagedMachineSetupSourcePresentationV1[]> {
    const { plan } = params;
    const resolvedSources = plan.resolvedSources;
    if (!resolvedSources) return presentUnresolvedMachineSetupSources(plan.sources);
    if (!plan.sources.some((source) => source.kind === 'accountPresetOpaque')) {
        return await hydrateManagedOpaqueSetupSourcePresentationsV1({
            sources: plan.sources,
            resolvedSources,
            open: () => null,
        });
    }

    if (params.serverId === undefined || params.accountId === undefined) {
        return await hydrateManagedOpaqueSetupSourcePresentationsV1({
            sources: plan.sources,
            resolvedSources,
            open: () => null,
        });
    }

    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
    let custody: ManagedMachinePresetReadCustodyV1 | null = null;
    const unreadable = async () => await hydrateManagedOpaqueSetupSourcePresentationsV1({
        sources: plan.sources,
        resolvedSources,
        open: () => null,
    });
    try {
        account = await captureLazyActionAccountContext(params.serverId, params.signal);
        custody = createManagedMachinePresetReadCustodyV1({
            account,
            expectedAccountId: params.accountId,
            signal: params.signal,
        });
        if (!custody) return await unreadable();
        return await hydrateManagedOpaqueSetupSourcePresentationsV1({
            sources: plan.sources,
            resolvedSources,
            open: async ({ presetId, mode, projection }) => {
                const captured = await custody!.open(mode);
                return openManagedMachinePresetRecipientProjectionAtCustodyV1({
                    presetId,
                    mode,
                    projection,
                    custody: captured,
                });
            },
        });
    } catch (error) {
        const reason = classifyAccountStorageReadFailure(error, params.signal);
        if (reason === 'cancelled' || reason === 'scope-retired') throw error;
        return await unreadable();
    } finally {
        await custody?.dispose();
        account?.dispose();
    }
}

/** Open one exact server projection at the captured Account boundary. */
export async function openManagedMachinePresetRecipientProjectionAtCustodyV1(params: Readonly<{
    presetId: string;
    mode: 'plain' | 'e2ee';
    projection: ManagedMachinePresetRecipientProjectionV1;
    custody?: ManagedMachinePresetCustodyV1 | null;
}>): Promise<ManagedMachinePresetContentV1 | null> {
    if (params.mode === 'plain') return openAdmittedManagedMachinePresetRecipientProjectionV1({
        presetId: params.presetId, mode: 'plain', projection: params.projection,
    });
    return params.custody?.open({ presetId: params.presetId, mode: params.mode, projection: params.projection }) ?? null;
}
