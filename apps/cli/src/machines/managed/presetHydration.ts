import { ManagedMachinePresetRecipientCensusResultV1Schema, type ManagedMachinePresetRecipientCensusInputV1,
    MACHINE_PRESET_TEAM_KEY_PENDING, selectAdmittedMachinePresetReadProjectionV1,
    type ManagedMachinePresetRecipientCensusResultV1, type ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import axios from '@/api/client/credentialAxios';
import { resolveCliAccountContentStorageForIdentity, withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { hasResourceContentRoot, openResourceDataKey, readOwnAccountXWingPublicKey, requireSavedContentAuthorship, ResourceDataKeyUnavailableError } from '@/api/encryption/resourceDataKey';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { MachineSetupSourceFactsMapV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import type { ManagedMachinePresetPreparationExecutionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationV1';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ManagedMachineFullV1Schema, isManagedOpaquePresetMachineV1,
    type ManagedMachineFullV1, type ManagedMachineV1, type ManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachinePresetContentV1Schema, ManagedMachinePresetStoredContentV1Schema, openManagedMachinePresetContentV1,
    openAdmittedManagedMachinePresetRecipientProjectionV1, openManagedMachinePresetRecipientProjectionV1, readManagedMachinePresetContentOverrideForModeV1,
    openManagedMachinePresetRecipientProjectionWithDataKeyV1, projectManagedMachinePresetForRecipientV1,
    resolveManagedMachinePresetResizeOverrideV1,
    rewrapManagedMachinePresetRecipientsV1,
    replaceManagedMachinePresetPreparationV1, withManagedMachinePresetRecipientDataKeyV1,
    type ManagedMachinePresetPreparedWriteV1,
    type ManagedMachinePresetContentV1, type ManagedMachinePresetNativeControlResultV1,
    type ManagedMachinePresetStoredContentCarrierV1, type ManagedMachinePresetStoredContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { ManagedMachinePresetRecipientProjectionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentCarrierV1';
import { ManagedConfigurationFactsV1Schema, type ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { ManagedNativeResourceIdentityCommitmentV1Schema } from '@happier-dev/protocol/machines/managed/nativeResourceIdentityCommitmentV1';
import { AcquireResultV1Schema, ProviderObservationV1Schema, projectManagedOpaquePresetObservationV1,
    type AcquireResultV1, type MachineProvisionerSizeV1, type ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { ManagedAcquireInputV1Schema, ManagedResizeOutputV1Schema, isManagedOpaquePresetReadV1, isManagedPresetAcquireInputV1,
    projectManagedOpaquePresetAcquireResultV1, projectManagedOpaquePresetIntentResultV1,
    projectManagedOpaquePresetResizeResultV1, projectManagedEnrollmentCorrelationV1,
    type ManagedEnrollmentCorrelationV1, type ManagedEnrollmentFullCorrelationV1, type ManagedMachineReadV1,
    type MachineSetupReportInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedOpaquePresetCustodianAdmissionV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { hydrateManagedOpaquePresetMachineV1, prepareManagedOpaquePresetAcquireV1, prepareManagedOpaquePresetReportV1,
    readManagedOpaquePresetNativeControlResultV1, type ManagedOpaquePresetContentOpenerV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import type { ManagedMachinePresetPreparationCustodyV1 } from '@happier-dev/cli-common/machines/managed';
import { MachineProvisionerResizeResultV1Schema,
    type MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { randomBytes } from 'node:crypto';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { isRetryableAccountEncryptionCurrentnessError } from '@/api/client/accountEncryptionCurrentness';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { ManagedMachineControllerError } from './controllerErrors';

/** Kept inside the existing verified-custody callback; its Account key is zeroed when that callback settles. */
export type ManagedPresetDefinitionOpener = (content: ManagedMachinePresetStoredContentCarrierV1,
    recipients?: readonly unknown[]) => ReturnType<ManagedOpaquePresetContentOpenerV1>;

type VerifiedPresetAccount = Readonly<{
    accountId: string;
    accountKey?: Uint8Array;
    openDataKey?: (envelope: string, requireAuthorship?: boolean) => Promise<Uint8Array | null>;
}>;

type PresetContentCarrier = Readonly<{ content: unknown; recipients: readonly unknown[] }>;
type AutomaticPresetAuthorship = Readonly<{ owner: ManagedMachinePresetV1['owner'] }>;

function isOwnAutomaticPreset(owner: ManagedMachinePresetV1['owner'] | undefined, accountId: string): boolean {
    return owner?.kind === 'account' && owner.accountId === accountId;
}

export type ManagedPresetContentCarrier = Readonly<{
    machine: ManagedMachineV1;
    presetContent?: PresetContentCarrier;
}>;

type LocalPresetSnapshot = Readonly<{
    preset: NonNullable<ManagedOpaquePresetMachineV1['preset']>;
    /** Original mode-tagged carrier; never decrypted into a Home request. */
    content: ManagedMachinePresetStoredContentCarrierV1;
    recipients: readonly unknown[];
    opened: ManagedMachinePresetContentV1;
    launch: ManagedMachineFullV1['launch'];
    setup?: NonNullable<ManagedMachineFullV1['machineSetup']>['setup'];
    reviewedFacts?: ManagedMachineFullV1['reviewedFacts'];
    structural: ManagedOpaquePresetMachineV1;
}>;

type PresetReportInput = Readonly<{
    reviewedFacts?: ManagedConfigurationFactsV1;
    nativeResult?: AcquireResultV1;
    observation?: ProviderObservationV1;
    nativeControlResult?: ManagedMachinePresetNativeControlResultV1;
    setupSourceFacts?: MachineSetupSourceFactsMapV1;
    preparationExecution?: ManagedMachinePresetPreparationExecutionV1;
}>;

const managedOpaquePresetReview = Symbol('managedOpaquePresetReview');
type ManagedOpaquePresetReview = Readonly<{
    machineId: string;
    parent: Readonly<{ actionId: string; input: unknown }>;
    custody: ManagedOpaquePresetCustodianAdmissionV1;
}>;
type ManagedOpaquePresetReviewCarrier = Readonly<{ [managedOpaquePresetReview]?: ManagedOpaquePresetReview }>;

/**
 * The opened snapshot is local evidence that lets the native executor issue
 * private reviewed children for opaque preset roles. The symbol never crosses
 * the Action/Home wire and is only attached after successful local opening.
 */
export function withManagedOpaquePresetReview<T extends object>(options: T, params: Readonly<{
    machine: ManagedMachineFullV1;
    opaqueMachine: ManagedOpaquePresetMachineV1;
    parent: Readonly<{ actionId: string; input: unknown }>;
    requestId: string;
}>): T & ManagedOpaquePresetReviewCarrier {
    const { machine, opaqueMachine, parent, requestId } = params;
    if (!machine.preset || !opaqueMachine.controller || !machine.controller
        || machine.id !== opaqueMachine.id || machine.homeId !== opaqueMachine.homeId
        || machine.custodianAccountId !== opaqueMachine.custodianAccountId
        || !samePreset(machine.preset, opaqueMachine.preset)
        || !sameStrictJsonValue(machine.controller, opaqueMachine.controller)) return options;
    if (parent.actionId === 'machines.managed.acquire') {
        const acquisition = ManagedAcquireInputV1Schema.safeParse(parent.input);
        if (!acquisition.success || !isManagedPresetAcquireInputV1(acquisition.data)
            || acquisition.data.selection.homeId !== opaqueMachine.homeId
            || acquisition.data.selection.id !== opaqueMachine.preset.id
            || acquisition.data.selection.revision !== opaqueMachine.preset.revision
            // A preset acquire may leave placement to the preset; Home's admitted row then names the controller.
            || acquisition.data.controller !== undefined
                && !sameStrictJsonValue(acquisition.data.controller, opaqueMachine.controller)) return options;
    } else {
        const input = parent.input;
        if (!input || typeof input !== 'object' || Array.isArray(input)
            || (input as Readonly<Record<string, unknown>>).homeId !== opaqueMachine.homeId
            || (input as Readonly<Record<string, unknown>>).managedId !== opaqueMachine.id) return options;
    }
    return { ...options, [managedOpaquePresetReview]: { machineId: machine.id, parent,
        custody: { homeId: opaqueMachine.homeId, custodianAccountId: opaqueMachine.custodianAccountId, requestId,
            controller: opaqueMachine.controller } } };
}

export function readManagedOpaquePresetReview(options: object, machine: ManagedMachineFullV1): ManagedOpaquePresetReview | null {
    const review = (options as ManagedOpaquePresetReviewCarrier)[managedOpaquePresetReview];
    return review?.machineId === machine.id && machine.preset ? review : null;
}

function samePreset(left: NonNullable<ManagedOpaquePresetMachineV1['preset']>, right: NonNullable<ManagedOpaquePresetMachineV1['preset']>): boolean {
    return left.id === right.id && left.revision === right.revision && left.contentEncryptionMode === right.contentEncryptionMode;
}

function accountKeySnapshot(credentials: StoredCredentials) {
    if (!credentials.encryption || credentials.encryption.type === 'rotatedContent'
        || credentials.accountE2eeCustody === 'historical') return null;
    try {
        const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: credentials.encryption,
            ...(credentials.encryption.type === 'dataKey' ? { dataKeyPublicKey: credentials.encryption.publicKey } : {}) });
        const accountKey = resolveAccountContentSecretKey(snapshot.material);
        return { accountKey, fingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint) };
    } catch {
        return null;
    }
}

/**
 * The daemon's sole private projection of opaque preset rows. Server rows stay
 * structural; this cache is process-local and context is the restart delivery
 * edge. Nothing from this object is used as a controller request payload.
 */
export function createManagedPresetHydrator(input: Readonly<{
    credentials: StoredCredentials;
    serverUrl: string;
}>) {
    const snapshots = new Map<string, LocalPresetSnapshot>();

    function currentSnapshot(machine: ManagedOpaquePresetMachineV1): LocalPresetSnapshot {
        const snapshot = snapshots.get(machine.id);
        if (!snapshot || !snapshot.structural || !samePreset(snapshot.preset, machine.preset)) {
            throw new ManagedMachineControllerError('credential_unavailable');
        }
        return snapshot;
    }

    function hydrate(machine: ManagedOpaquePresetMachineV1, snapshot: LocalPresetSnapshot): ManagedMachineFullV1 {
        const full = hydrateManagedOpaquePresetMachineV1({ machine, opened: snapshot.opened });
        if (!full) throw new ManagedMachineControllerError('invalid_request');
        snapshots.set(machine.id, { ...snapshot, structural: machine });
        return full;
    }

    /** Setup content precedes its lifecycle record on an unenrolled bound target. */
    function readSetupDefinition(machine: ManagedMachineFullV1) {
        const snapshot = snapshots.get(machine.id);
        if (!snapshot) return machine.machineSetup?.setup;
        return snapshot.opened.preparationExecution ? snapshot.opened.preparationExecution.deferredSetup ?? {} : snapshot.opened.setup;
    }

    function readPresetDefinition(machine: ManagedMachineFullV1) { return snapshots.get(machine.id)?.opened; }

    /** Opens the Account's own saved Presets under its admitted mode; shared Presets retain the owner's mode. */
    async function withVerifiedAccount<T>(mode: 'plain' | 'e2ee', purpose: 'open' | 'seal', signal: AbortSignal | undefined,
        read: (account: VerifiedPresetAccount) => T | Promise<T>, owner?: ManagedMachinePresetV1['owner']): Promise<T> {
        const accountId = readAccountIdFromToken(input.credentials.token);
        if (!accountId) throw new ManagedMachineControllerError('credential_unavailable');
        signal?.throwIfAborted();
        const readCurrentness = () => (purpose === 'open' ? readAccountEncryptionCurrentnessForRead : fetchAccountEncryptionCurrentness)({
            token: input.credentials.token, credentials: input.credentials, serverBaseUrl: input.serverUrl, signal,
        });
        /** A Home that didn't answer says nothing about the credential. */
        const refuseCurrentness = (error: unknown): never => {
            signal?.throwIfAborted();
            if (error instanceof ManagedMachineControllerError) throw error;
            throw new ManagedMachineControllerError(isRetryableAccountEncryptionCurrentnessError(error) ? 'home_unreachable' : 'credential_unavailable');
        };
        if (mode === 'plain') {
            if (owner?.kind === 'account' && owner.accountId === accountId) {
                const currentness = await readCurrentness().catch(refuseCurrentness);
                if (currentness.mode !== mode) throw new ManagedMachineControllerError('account_mode_mismatch');
            }
            return await read({ accountId });
        }
        const material = accountKeySnapshot(input.credentials);
        try {
            let currentness: Awaited<ReturnType<typeof readCurrentness>>;
            try {
                currentness = await readCurrentness();
                const storage = await resolveCliAccountContentStorageForIdentity({ currentness, credentials: input.credentials, signal });
                if (storage.mode !== 'e2ee') throw new ManagedMachineControllerError('credential_unavailable');
            } catch (error) { return refuseCurrentness(error); }
            return await withCliReadRecoveryHistory({ credentials: input.credentials, serverBaseUrl: input.serverUrl,
                admittedCurrentness: currentness, signal }, async history => {
                const openDataKey: NonNullable<VerifiedPresetAccount['openDataKey']> = async (dataEncryptionKey, requireAuthorship) => {
                    signal?.throwIfAborted();
                    const key = await openResourceDataKey({ credentials: input.credentials, mode: 'e2ee', dataEncryptionKey,
                        purpose: 'machine-preset', ...(purpose === 'open' ? { history } : {}) }).catch(error => {
                        if (error instanceof ResourceDataKeyUnavailableError) return null;
                        throw error;
                    });
                    if (key?.mode !== 'e2ee') return null;
                    try {
                        signal?.throwIfAborted();
                        if (requireAuthorship) requireSavedContentAuthorship(key.authoredBy, 'preset',
                            !hasResourceContentRoot(input.credentials.encryption));
                        return key.dataKey;
                    } catch (error) {
                        key.dataKey.fill(0);
                        throw error;
                    }
                };
                return await read({ accountId, accountKey: material?.accountKey, openDataKey });
            });
        } finally {
            material?.accountKey.fill(0);
        }
    }

    function openVerifiedPresetContent(presetId: string, mode: 'plain' | 'e2ee',
        content: ManagedMachinePresetStoredContentCarrierV1, recipients: readonly unknown[], account: VerifiedPresetAccount,
        requireAuthorship = false) {
        if (mode === 'plain') return openManagedMachinePresetContentV1({ presetId, mode, content });
        const { openDataKey } = account;
        if (openDataKey) {
            return openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId,
                projection: projectManagedMachinePresetForRecipientV1({ content, recipients, recipientAccountId: account.accountId }),
                openDataKey: envelope => openDataKey(envelope, requireAuthorship) });
        }
        return account.accountKey ? openManagedMachinePresetContentV1({ presetId, mode, content, recipients,
            accountId: account.accountId, accountKey: account.accountKey }) : null;
    }

    async function openContent(machine: ManagedOpaquePresetMachineV1, content: ManagedMachinePresetStoredContentCarrierV1,
        recipients: readonly unknown[], signal?: AbortSignal, automatic?: AutomaticPresetAuthorship): Promise<ManagedMachinePresetContentV1> {
        // The persisted author mode belongs to the admitted snapshot; the
        // daemon's own current mode is only key-currentness evidence for E2EE.
        const mode = machine.preset.contentEncryptionMode;
        const opened = await withVerifiedAccount(mode, 'open', signal, account => {
            if (account.accountId !== machine.custodianAccountId) throw new ManagedMachineControllerError('credential_unavailable');
            return openVerifiedPresetContent(machine.preset.id, mode, content, recipients, account,
                isOwnAutomaticPreset(automatic?.owner, account.accountId));
        }, automatic?.owner);
        if (!opened?.launch) throw new ManagedMachineControllerError('credential_unavailable');
        return opened;
    }

    /** The same custody boundary opens an exact saved revision before its first policy admission. */
    async function withPresetDefinition<T>(preset: ManagedMachinePresetV1,
        read: (opened: ManagedMachinePresetContentV1, open: ManagedPresetDefinitionOpener) => Promise<T>,
        signal?: AbortSignal, options?: Readonly<{ requireAccountAuthorship?: boolean; verifyPresetTeam?: boolean }>): Promise<T> {
        const mode = preset.contentEncryptionMode;
        const expectedTeamId = options?.verifyPresetTeam && preset.owner.kind === 'team' ? preset.owner.teamId : undefined;
        return await withVerifiedAccount(mode, 'open', signal, async account => {
            const projection = selectAdmittedMachinePresetReadProjectionV1(preset, account.accountId);
            if (projection === MACHINE_PRESET_TEAM_KEY_PENDING) throw new ManagedMachineControllerError(projection);
            const requireAuthorship = options?.requireAccountAuthorship === true && isOwnAutomaticPreset(preset.owner, account.accountId);
            const { openDataKey } = account;
            const opened = await (openDataKey
                ? openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: preset.id, projection, expectedTeamId,
                    openDataKey: envelope => openDataKey(envelope, requireAuthorship) })
                : mode === 'plain'
                    ? openAdmittedManagedMachinePresetRecipientProjectionV1({ presetId: preset.id, mode, projection })
                    : account.accountKey === undefined ? null : openAdmittedManagedMachinePresetRecipientProjectionV1({
                        presetId: preset.id, mode, projection, expectedTeamId, accountId: account.accountId, accountKey: account.accountKey }));
            if (!opened?.launch) throw new ManagedMachineControllerError('credential_unavailable');
            const open: ManagedPresetDefinitionOpener = (content, recipients = preset.recipients) =>
                openVerifiedPresetContent(preset.id, mode, content, recipients, account, requireAuthorship);
            return await read(opened, open);
        }, preset.owner);
    }

    /** Open exactly the server-selected single-recipient setup/get projection. */
    async function openRecipientProjection(params: Readonly<{
        presetId: string;
        mode: 'plain' | 'e2ee';
        projection: unknown;
        owner?: ManagedMachinePresetV1['owner'];
        signal?: AbortSignal;
    }>): Promise<ManagedMachinePresetContentV1> {
        const opened = await withVerifiedAccount(params.mode, 'open', params.signal, account => {
            if (account.openDataKey) return openManagedMachinePresetRecipientProjectionWithDataKeyV1({
                presetId: params.presetId, projection: params.projection, openDataKey: account.openDataKey });
            return params.mode === 'plain'
                ? openManagedMachinePresetRecipientProjectionV1({ presetId: params.presetId, mode: params.mode, projection: params.projection })
                : account.accountKey === undefined ? null : openManagedMachinePresetRecipientProjectionV1({
                    presetId: params.presetId, mode: params.mode, projection: params.projection,
                    accountId: account.accountId, accountKey: account.accountKey });
        }, params.owner);
        if (!opened) throw new ManagedMachineControllerError('credential_unavailable');
        return opened;
    }

    /**
     * Hydrate a validated Account GET/LIST read locally. The response already
     * selected this Account's envelope; it must not be re-selected as a
     * custodian carrier or retained as a report-capable snapshot.
     */
    async function openReadWithPresetFiles(read: ManagedMachineReadV1, signal?: AbortSignal): Promise<Readonly<{
        machine: ManagedMachineFullV1;
        presetProjectFiles?: ManagedMachinePresetContentV1['projectFiles'];
    }>> {
        if (!isManagedOpaquePresetReadV1(read)) return { machine: ManagedMachineFullV1Schema.parse(read) };
        const opened = await openRecipientProjection({ presetId: read.machine.preset.id,
            mode: read.machine.preset.contentEncryptionMode, projection: read.presetContent, signal });
        const full = hydrateManagedOpaquePresetMachineV1({ machine: read.machine, opened });
        if (!full) throw new ManagedMachineControllerError('credential_unavailable');
        return { machine: full, presetProjectFiles: opened.projectFiles };
    }

    async function openRead(read: ManagedMachineReadV1, signal?: AbortSignal): Promise<ManagedMachineFullV1> {
        return (await openReadWithPresetFiles(read, signal)).machine;
    }

    /** The Home's current preset audience and persisted Account mode; null when it is unreadable. */
    async function readRecipientCensus(body: ManagedMachinePresetRecipientCensusInputV1,
        signal?: AbortSignal): Promise<ManagedMachinePresetRecipientCensusResultV1 | null> {
        const response = await axios.post<unknown>(`${input.serverUrl.replace(/\/+$/u, '')}/v1/machines/presets/recipient-census`, body, {
            headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.credentials.token}` },
            ...(signal ? { signal } : {}), validateStatus: () => true,
        });
        signal?.throwIfAborted();
        const census = ManagedMachinePresetRecipientCensusResultV1Schema.safeParse(response.data);
        return response.status === 200 && census.success ? census.data : null;
    }

    async function withE2eePresetRecipientOpener<T>(read: (accountId: string, open: (
        presetId: string, projection: ManagedMachinePresetRecipientProjectionV1, expectedTeamId?: string,
    ) => Promise<ManagedMachinePresetContentV1 | null>) => Promise<T>, signal?: AbortSignal): Promise<T> {
        return await withVerifiedAccount('e2ee', 'open', signal, account => read(account.accountId, async (presetId, projection, expectedTeamId) => {
            if (account.openDataKey) {
                return await openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection, expectedTeamId, openDataKey: account.openDataKey });
            }
            return account.accountKey ? openAdmittedManagedMachinePresetRecipientProjectionV1({
                presetId, mode: 'e2ee', projection, expectedTeamId, accountId: account.accountId, accountKey: account.accountKey,
            }) : null;
        }));
    }

    /** Run one opaque rewrite while the existing E2EE custody boundary holds its ephemeral Account key. */
    async function withE2eeAccountKey<T>(read: (account: Readonly<{
        accountId: string;
        accountKey: Uint8Array;
    }>) => T | Promise<T>, signal?: AbortSignal, purpose: 'open' | 'seal' = 'seal'): Promise<T> {
        return await withVerifiedAccount('e2ee', purpose, signal, async account => {
            if (!account.accountKey) throw new ManagedMachineControllerError('credential_unavailable');
            return await read({ accountId: account.accountId, accountKey: account.accountKey });
        });
    }

    async function withPreparationCustody<T>(
        preset: ManagedMachinePresetV1,
        run: (custody: ManagedMachinePresetPreparationCustodyV1) => Promise<T>,
        signal?: AbortSignal,
    ): Promise<T> {
        return await withVerifiedAccount(preset.contentEncryptionMode, 'seal', signal, account => {
            if (preset.contentEncryptionMode === 'plain') return run({ mode: 'plain' });
            const custody = { mode: 'e2ee' as const, accountId: account.accountId, randomBytes };
            if (account.openDataKey) return run({ ...custody, openDataKey: account.openDataKey });
            if (!account.accountKey) throw new ManagedMachineControllerError('credential_unavailable');
            return run({ ...custody, accountKey: account.accountKey });
        }, preset.owner);
    }

    /** Activated writers borrow a DEK from the same Account-custody boundary as preset reads. */
    const openE2eeDataKey = (envelope: string, signal?: AbortSignal) =>
        withVerifiedAccount('e2ee', 'seal', signal, account => account.openDataKey?.(envelope) ?? null);

    async function openSnapshot(machine: ManagedOpaquePresetMachineV1, presetContent: PresetContentCarrier,
        signal?: AbortSignal, heldOpen?: ManagedOpaquePresetContentOpenerV1,
        automatic?: AutomaticPresetAuthorship): Promise<ManagedMachinePresetContentV1> {
        const stored = ManagedMachinePresetStoredContentV1Schema.safeParse(presetContent.content);
        if (!stored.success) throw new ManagedMachineControllerError('credential_unavailable');
        const opened = heldOpen ? await heldOpen(stored.data) : await openContent(machine, stored.data, presetContent.recipients, signal, automatic);
        if (!opened?.launch) throw new ManagedMachineControllerError('credential_unavailable');
        retainOpenedSnapshot(machine, stored.data, presetContent.recipients, { ...opened, launch: opened.launch });
        return opened;
    }

    function retainOpenedSnapshot(machine: ManagedOpaquePresetMachineV1, content: ManagedMachinePresetStoredContentCarrierV1,
        recipients: readonly unknown[], opened: ManagedMachinePresetContentV1 & { launch: ManagedMachineFullV1['launch'] }): void {
        snapshots.set(machine.id, { preset: machine.preset, content, recipients,
            opened, launch: opened.launch, ...(opened.setup ? { setup: opened.setup } : {}),
            ...(opened.reviewedFacts ? { reviewedFacts: opened.reviewedFacts } : {}), structural: machine });
    }

    async function open(machine: ManagedOpaquePresetMachineV1, presetContent: PresetContentCarrier, signal?: AbortSignal): Promise<ManagedMachineFullV1> {
        await openSnapshot(machine, presetContent, signal);
        const snapshot = currentSnapshot(machine);
        return hydrate(machine, snapshot);
    }

    function normalize(machine: ManagedMachineV1): ManagedMachineFullV1 {
        if (!isManagedOpaquePresetMachineV1(machine)) return ManagedMachineFullV1Schema.parse(machine);
        return hydrate(machine, currentSnapshot(machine));
    }

    /**
     * The admitted opaque override and the provider-derived default are both
     * resolved after local custody opens the exact admitted content. No raw
     * launch name crosses Home or is copied into a structural row.
     */
    async function prepareAdmissionAcquire(machine: ManagedOpaquePresetMachineV1, override: unknown,
        provisioner: Pick<MachineProvisionerContributionV1, 'id' | 'title'>, signal?: AbortSignal,
        heldOpen?: ManagedPresetDefinitionOpener, automatic?: AutomaticPresetAuthorship): Promise<ManagedMachineFullV1> {
        const snapshot = snapshots.get(machine.id);
        const structuralMachine = snapshot?.structural;
        if (!snapshot || !structuralMachine || !samePreset(snapshot.preset, machine.preset)) {
            throw new ManagedMachineControllerError('credential_unavailable');
        }
        const parsedOverride = override === undefined ? undefined : readManagedMachinePresetContentOverrideForModeV1({
            mode: machine.preset.contentEncryptionMode, override,
        });
        if (parsedOverride === null) throw new ManagedMachineControllerError('credential_unavailable');
        const openedOverride = parsedOverride === undefined ? undefined
            : heldOpen ? await heldOpen(parsedOverride.content)
                : await openContent(structuralMachine, parsedOverride.content, snapshot.recipients, signal, automatic);
        const open: ManagedOpaquePresetContentOpenerV1 = content => {
            if (sameStrictJsonValue(content, snapshot.content)) return snapshot.opened;
            if (parsedOverride && openedOverride && sameStrictJsonValue(content, parsedOverride.content)) return openedOverride;
            return null;
        };
        const prepared = await prepareManagedOpaquePresetAcquireV1({ content: snapshot.content, override: parsedOverride,
            provisioner, open });
        if (!prepared) throw new ManagedMachineControllerError('credential_unavailable');
        return hydrate(structuralMachine, { ...snapshot, content: prepared.content, opened: prepared.opened,
            launch: prepared.opened.launch, ...(prepared.opened.setup ? { setup: prepared.opened.setup } : {}),
            ...(prepared.opened.reviewedFacts ? { reviewedFacts: prepared.opened.reviewedFacts } : {}) });
    }

    /** Resolve an admitted private resize request and retain it only in the local sealed snapshot. */
    async function prepareResize(machine: ManagedMachineFullV1, override: unknown,
        signal?: AbortSignal): Promise<MachineProvisionerSizeV1> {
        if (!machine.preset) throw new ManagedMachineControllerError('credential_unavailable');
        const snapshot = snapshots.get(machine.id);
        const structuralMachine = snapshot?.structural;
        if (!snapshot || !structuralMachine || !samePreset(snapshot.preset, machine.preset)) {
            throw new ManagedMachineControllerError('credential_unavailable');
        }
        const parsedOverride = readManagedMachinePresetContentOverrideForModeV1({
            mode: machine.preset.contentEncryptionMode, override,
        });
        if (!parsedOverride) throw new ManagedMachineControllerError('credential_unavailable');
        const openedOverride = await openContent(structuralMachine, parsedOverride.content, snapshot.recipients, signal);
        const size = resolveManagedMachinePresetResizeOverrideV1({ baseContent: snapshot.opened, overrideContent: openedOverride });
        if (!size || !openedOverride.launch) throw new ManagedMachineControllerError('credential_unavailable');
        snapshots.set(machine.id, { ...snapshot, content: parsedOverride.content, opened: openedOverride,
            launch: openedOverride.launch, ...(openedOverride.setup ? { setup: openedOverride.setup } : {}),
            ...(openedOverride.reviewedFacts ? { reviewedFacts: openedOverride.reviewedFacts } : {}) });
        return size;
    }

    async function preparePresetReport(machine: ManagedMachineFullV1, report: PresetReportInput,
        signal?: AbortSignal, refreshRecipients = false, basis?: LocalPresetSnapshot): Promise<Readonly<{
            content: ManagedMachinePresetStoredContentV1;
            presetRecipients?: ManagedMachinePresetV1['recipients'];
        }>> {
        if (!machine.preset) throw new ManagedMachineControllerError('credential_unavailable');
        const current = snapshots.get(machine.id);
        const snapshot = basis ?? current;
        if (!snapshot || !samePreset(snapshot.preset, machine.preset)) {
            throw new ManagedMachineControllerError('credential_unavailable');
        }
        const reviewedFacts = report.reviewedFacts ?? snapshot.reviewedFacts;
        const mode = machine.preset.contentEncryptionMode;
        const prepared = await withVerifiedAccount<Readonly<{
            content: ManagedMachinePresetStoredContentV1;
            opened: ManagedMachinePresetContentV1;
            presetRecipients?: ManagedMachinePresetV1['recipients'];
        }> | null>(mode, 'seal', signal, async account => {
            const seal = (key: { dataKey?: Uint8Array; accountKey?: Uint8Array }) => prepareManagedOpaquePresetReportV1({
                machine: snapshot.structural, content: snapshot.content, recipients: snapshot.recipients,
                opened: { ...snapshot.opened, launch: snapshot.launch }, accountId: account.accountId, ...key, randomBytes,
                ...(reviewedFacts === undefined ? {} : { reviewedFacts }),
                ...(report.nativeResult === undefined ? {} : { nativeResult: report.nativeResult }),
                ...(report.observation === undefined ? {} : { observation: report.observation }),
                ...(report.nativeControlResult === undefined ? {} : { nativeControlResult: report.nativeControlResult }),
                ...(report.setupSourceFacts === undefined ? {} : { setupSourceFacts: report.setupSourceFacts }),
                ...(report.preparationExecution === undefined ? {} : { preparationExecution: report.preparationExecution }),
            });
            const prepared = account.openDataKey
                ? await withManagedMachinePresetRecipientDataKeyV1({
                    projection: projectManagedMachinePresetForRecipientV1({
                        content: snapshot.content, recipients: snapshot.recipients, recipientAccountId: account.accountId,
                    }),
                    openDataKey: account.openDataKey,
                }, dataKey => seal({ dataKey }))
                : seal({ accountKey: account.accountKey });
            if (!prepared || !refreshRecipients || mode !== 'e2ee') return prepared;
            // The keyholder already opened this retained key. The source preset
            // may now use another key, so census and rewrap target this Machine.
            try {
                const census = await readRecipientCensus({ homeId: machine.homeId, managedId: machine.id }, signal);
                if (census?.kind !== 'ready' || census.contentEncryptionMode !== 'e2ee') return prepared;
                const recipients = await rewrapManagedMachinePresetRecipientsV1({
                    presetId: snapshot.preset.id, content: snapshot.content, recipients: snapshot.recipients,
                    accountId: account.accountId, accountKey: account.accountKey, openDataKey: account.openDataKey,
                    readXWingPublicKey: () => readOwnAccountXWingPublicKey(input.credentials),
                    recipientCensus: census.recipients, homeId: machine.homeId, randomBytes });
                return recipients && !sameStrictJsonValue(recipients, snapshot.recipients)
                    ? { ...prepared, presetRecipients: [...recipients] } : prepared;
            } catch {
                signal?.throwIfAborted();
                // Report native facts even when repair is unavailable. Missing
                // recipient content remains unavailable until a keyholder retry.
                return prepared;
            }
        });
        if (!prepared) throw new ManagedMachineControllerError('credential_unavailable');
        snapshots.set(machine.id, { ...snapshot, content: prepared.content, opened: prepared.opened,
            structural: current?.structural ?? snapshot.structural,
            recipients: prepared.presetRecipients ?? snapshot.recipients,
            ...(reviewedFacts === undefined ? {} : { reviewedFacts }) });
        return { content: prepared.content,
            ...(prepared.presetRecipients === undefined ? {} : { presetRecipients: prepared.presetRecipients }) };
    }

    /** Import only the completed image into the already admitted Machine snapshot. */
    async function replacePreparation(machine: ManagedMachineFullV1, prepared: ManagedMachinePresetPreparedWriteV1,
        signal?: AbortSignal): Promise<void> {
        const snapshot = snapshots.get(machine.id);
        if (!snapshot || !machine.preset || !samePreset(snapshot.preset, machine.preset)) {
            throw new ManagedMachineControllerError('credential_unavailable');
        }
        const replacement = await withVerifiedAccount(machine.preset.contentEncryptionMode, 'seal', signal, account => {
            const common = { presetId: snapshot.preset.id, content: snapshot.content,
                expectedOperationId: snapshot.opened.prepared?.operationId ?? null, prepared };
            if (snapshot.preset.contentEncryptionMode === 'plain') return replaceManagedMachinePresetPreparationV1({ ...common, mode: 'plain' });
            if (account.openDataKey) {
                return withManagedMachinePresetRecipientDataKeyV1({
                    projection: projectManagedMachinePresetForRecipientV1({
                        content: snapshot.content, recipients: snapshot.recipients, recipientAccountId: account.accountId,
                    }),
                    openDataKey: account.openDataKey,
                }, dataKey => replaceManagedMachinePresetPreparationV1({ ...common, mode: 'e2ee', dataKey, randomBytes }));
            }
            return account.accountKey === undefined ? null : replaceManagedMachinePresetPreparationV1({ ...common, mode: 'e2ee',
                    recipients: snapshot.recipients, accountId: account.accountId, accountKey: account.accountKey, randomBytes });
        });
        if (!replacement) throw new ManagedMachineControllerError('credential_unavailable');
        snapshots.set(machine.id, { ...snapshot, content: replacement.content,
            opened: { ...snapshot.opened, prepared: replacement.prepared } });
    }

    async function preparePresetContentReport(machine: ManagedMachineFullV1, report: PresetReportInput,
        signal?: AbortSignal): Promise<ManagedMachinePresetStoredContentV1> {
        return (await preparePresetReport(machine, report, signal)).content;
    }

    /** Warm and cold execution choices seal from the same unsubmitted snapshot. */
    function preparePresetAcquireContent(machine: ManagedMachineFullV1, signal?: AbortSignal) {
        const basis = snapshots.get(machine.id);
        if (!basis) throw new ManagedMachineControllerError('credential_unavailable');
        return async (report: PresetReportInput) => (await preparePresetReport(machine, report, signal, false, basis)).content;
    }

    /** Retry facts use the same admitted private snapshot as provider results.
     * Never send a hydrated plaintext projection to Home. */
    async function prepareBoundSetupReport(machine: ManagedMachineFullV1,
        input: Extract<MachineSetupReportInputV1, { target: unknown }>, signal?: AbortSignal): Promise<MachineSetupReportInputV1> {
        if (machine.id !== input.managedId || machine.homeId !== input.homeId
            || machine.preset?.id !== input.presetId || machine.preset.revision !== input.presetRevision) {
            throw new ManagedMachineControllerError('intent_changed');
        }
        if ('bootstrapInstalled' in input) return input;
        if (!isOpaque(machine)) return input;
        const { sourceFacts, ...report } = input;
        const content = await preparePresetContentReport(machine,
            sourceFacts === undefined ? {} : { setupSourceFacts: sourceFacts }, signal);
        return { ...report, presetContent: { content } };
    }

    /**
     * One outbound choke point for opaque controller reports. Full native
     * values are sealed under the admitted content key; Home receives only
     * protocol-owned lifecycle/result projections.
     */
    async function prepareControllerReport(path: 'report' | 'report-intent', body: unknown,
        signal?: AbortSignal): Promise<unknown> {
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ManagedMachineControllerError('invalid_request');
        const value = body as Readonly<Record<string, unknown>>;
        if (typeof value.managedId !== 'string') throw new ManagedMachineControllerError('invalid_request');
        const snapshot = snapshots.get(value.managedId);
        if (!snapshot?.structural) return body;
        // Credential-delivery reports share the endpoint but have their own
        // opaque-safe contract and never carry native provider facts.
        if (value.result === undefined) return body;
        const machine = hydrate(snapshot.structural, snapshot);
        const common = {
            homeId: value.homeId,
            managedId: value.managedId,
            expectedIntentRevision: value.expectedIntentRevision,
            requestId: value.requestId,
            ...(value.controller === undefined ? {} : { controller: value.controller }),
        };
        const reviewedFacts = value.configurationFacts === undefined ? snapshot.reviewedFacts
            : (() => {
                const parsed = ManagedConfigurationFactsV1Schema.safeParse(value.configurationFacts);
                if (!parsed.success) throw new ManagedMachineControllerError('invalid_request');
                return parsed.data;
            })();
        const observation = value.observation === undefined ? undefined : (() => {
            const parsed = ProviderObservationV1Schema.safeParse(value.observation);
            if (!parsed.success) throw new ManagedMachineControllerError('invalid_request');
            return parsed.data;
        })();
        if (path === 'report') {
            const result = AcquireResultV1Schema.safeParse(value.result);
            if (!result.success) throw new ManagedMachineControllerError('invalid_request');
            const { content: presetContent, ...recipients } = await preparePresetReport(machine, {
                ...(reviewedFacts === undefined ? {} : { reviewedFacts }),
                nativeResult: result.data,
                ...(observation === undefined ? {} : { observation }),
            }, signal, true);
            return {
                ...common,
                result: projectManagedOpaquePresetAcquireResultV1(result.data), presetContent, ...recipients,
                ...(value.resourceIdentityCommitment === undefined ? {} : {
                    resourceIdentityCommitment: ManagedNativeResourceIdentityCommitmentV1Schema.parse(value.resourceIdentityCommitment),
                }),
                ...(value.bootstrapInstalled === true ? { bootstrapInstalled: true as const } : {}),
                ...(observation === undefined ? {} : { observation: projectManagedOpaquePresetObservationV1(observation) }),
            };
        }
        if (!value.result || typeof value.result !== 'object' || Array.isArray(value.result)
            || typeof (value.result as Readonly<Record<string, unknown>>).kind !== 'string') {
            throw new ManagedMachineControllerError('invalid_request');
        }
        let result: ReturnType<typeof projectManagedOpaquePresetIntentResultV1>;
        try { result = projectManagedOpaquePresetIntentResultV1(value.result as Readonly<{ kind: string }>); }
        catch { throw new ManagedMachineControllerError('invalid_request'); }
        const nativeControlResult = readManagedOpaquePresetNativeControlResultV1(machine, value.result);
        if (!nativeControlResult) throw new ManagedMachineControllerError('invalid_request');
        const { content: presetContent, ...recipients } = await preparePresetReport(machine, {
            ...(reviewedFacts === undefined ? {} : { reviewedFacts }),
            ...(observation === undefined ? {} : { observation }),
            nativeControlResult,
        }, signal, true);
        return {
            ...common, result, presetContent, ...recipients,
            ...(observation === undefined ? {} : { observation: projectManagedOpaquePresetObservationV1(observation) }),
        };
    }

    /**
     * Resize has its own control wire shape, but shares the same one private
     * snapshot and structural output boundary as other native reports.
     */
    async function prepareResizeReport(body: unknown, signal?: AbortSignal): Promise<Readonly<{
        report: unknown;
        output: ReturnType<typeof ManagedResizeOutputV1Schema.parse>;
    }>> {
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ManagedMachineControllerError('invalid_request');
        const value = body as Readonly<Record<string, unknown>>;
        if (typeof value.managedId !== 'string') throw new ManagedMachineControllerError('invalid_request');
        const result = MachineProvisionerResizeResultV1Schema.safeParse(value.result);
        if (!result.success) throw new ManagedMachineControllerError('invalid_request');
        const observation = value.observation === undefined ? undefined : (() => {
            const parsed = ProviderObservationV1Schema.safeParse(value.observation);
            if (!parsed.success) throw new ManagedMachineControllerError('invalid_request');
            return parsed.data;
        })();
        const snapshot = snapshots.get(value.managedId);
        if (!snapshot?.structural) {
            return { report: body, output: ManagedResizeOutputV1Schema.parse({ result: result.data,
                ...(observation === undefined ? {} : { observation }) }) };
        }
        const machine = hydrate(snapshot.structural, snapshot);
        let structuralResult: ReturnType<typeof projectManagedOpaquePresetResizeResultV1>;
        try { structuralResult = projectManagedOpaquePresetResizeResultV1(result.data); }
        catch { throw new ManagedMachineControllerError('invalid_request'); }
        const { content: presetContent, ...recipients } = await preparePresetReport(machine, {
            nativeControlResult: { kind: 'resize', result: result.data },
            ...(observation === undefined ? {} : { observation }),
        }, signal, true);
        const safeObservation = observation === undefined ? undefined : projectManagedOpaquePresetObservationV1(observation);
        const output = ManagedResizeOutputV1Schema.parse({ result: structuralResult, presetContent,
            ...(safeObservation === undefined ? {} : { observation: safeObservation }) });
        return { report: { homeId: value.homeId, managedId: value.managedId, requestId: value.requestId,
            result: structuralResult, presetContent, ...recipients,
            ...(safeObservation === undefined ? {} : { observation: safeObservation }) }, output };
    }

    function rememberReviewedFacts(machine: ManagedMachineFullV1, reviewedFacts: NonNullable<ManagedMachineFullV1['reviewedFacts']>): void {
        const snapshot = snapshots.get(machine.id);
        if (!snapshot || !machine.preset || !samePreset(snapshot.preset, machine.preset)) return;
        const opened = ManagedMachinePresetContentV1Schema.parse({ ...snapshot.opened, launch: snapshot.launch, reviewedFacts });
        snapshots.set(machine.id, { ...snapshot, opened, reviewedFacts });
    }

    function readReviewedFacts(machine: ManagedMachineFullV1): ManagedMachineFullV1['reviewedFacts'] | undefined {
        const snapshot = snapshots.get(machine.id);
        return snapshot && machine.preset && samePreset(snapshot.preset, machine.preset) ? snapshot.reviewedFacts : undefined;
    }

    function isOpaque(machine: ManagedMachineFullV1): boolean {
        const snapshot = snapshots.get(machine.id);
        return Boolean(snapshot?.structural && machine.preset && samePreset(snapshot.preset, machine.preset));
    }

    function structural(machine: ManagedMachineFullV1): ManagedMachineV1 {
        const snapshot = snapshots.get(machine.id);
        return snapshot?.structural && machine.preset && samePreset(snapshot.preset, machine.preset) ? snapshot.structural : machine;
    }

    function projectEnrollmentCorrelation(machine: ManagedMachineFullV1,
        correlation: ManagedEnrollmentFullCorrelationV1): ManagedEnrollmentCorrelationV1 {
        return projectManagedEnrollmentCorrelationV1(structural(machine), correlation);
    }

    return { open, openSnapshot, retainOpenedSnapshot, withPresetDefinition, openRecipientProjection, openRead, openReadWithPresetFiles, withE2eePresetRecipientOpener, withE2eeAccountKey, withPreparationCustody, openE2eeDataKey, readRecipientCensus, normalize, prepareAdmissionAcquire, prepareResize, preparePresetContentReport, prepareBoundSetupReport, prepareControllerReport, prepareResizeReport,
        preparePresetAcquireContent, replacePreparation, rememberReviewedFacts, readReviewedFacts, readSetupDefinition, readPresetDefinition, isOpaque, structural, projectEnrollmentCorrelation };
}

export type ManagedPresetHydrator = ReturnType<typeof createManagedPresetHydrator>;

/** Opens an admission/context carrier only at the daemon's local custody edge. */
export async function openManagedPresetCarrier<T extends ManagedPresetContentCarrier>(carrier: T, hydrator: ManagedPresetHydrator,
    signal?: AbortSignal): Promise<Omit<T, 'machine'> & Readonly<{ machine: ManagedMachineFullV1 }>> {
    const machine = isManagedOpaquePresetMachineV1(carrier.machine)
        ? carrier.presetContent === undefined
            ? (() => { throw new ManagedMachineControllerError('credential_unavailable'); })()
            : await hydrator.open(carrier.machine, carrier.presetContent, signal)
        : ManagedMachineFullV1Schema.parse(carrier.machine);
    return { ...carrier, machine };
}
