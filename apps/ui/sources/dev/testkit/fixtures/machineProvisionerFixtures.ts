import type { MachineProvisionerOptionsResultV1, MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ManagedMachinePresetV1Schema, type ManagedMachinePresetV1, type ManagedMachinePresetUpdateInputV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { ManagedMachinePresetContentV1Schema, sealManagedMachinePresetContentV1,
    type ManagedMachinePresetContentSealParamsV1, type ManagedMachinePresetContentV1,
    type ManagedMachinePresetRecipientProjectionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { buildManagedConfigurationFactsV1, type ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { ManagedControllerAccessV1Schema, type ManagedControllerAccessV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { createMachineFixture } from './machineFixtures';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { Encryption } from '@/sync/encryption/encryption';
import { PluginPortableReleaseManifestV1Schema, PluginAccountAvailabilityIntentReadResponseV1Schema,
    readDeclaredPackageAssetsV1, type PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import type { PluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { rehydrateCanonicalProtocolComposableSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { defineMachineProvisionerPreparationSchemas, defineMachineProvisionerSchemas, MachineProvisionerCheckResultProtocolV1Schema,
    MachineProvisionerOptionsResultProtocolV1Schema, MachineProvisionerBootstrapCarrierV1Schema,
    MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

/** Projects the signed recipient the fixture Home already publishes, using the local Account's actual classical key. */
export function createManagedPresetRecipientCensusFixture(input: Readonly<{
    accountId: string;
    contentPublicKey: Uint8Array;
    currentness: Pick<AccountEncryptionCurrentnessResponse, 'recipientEd25519Pk' | 'signedXWingRecipient'>;
}>) {
    const { accountId, contentPublicKey, currentness } = input;
    return SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
        account: { kind: 'account', accountId, name: null, firstName: null, lastName: null, username: null, avatarUrl: null },
        envelopeStatus: 'missing',
        readiness: { status: 'available', contentPublicKey: encodeBase64(contentPublicKey, 'base64'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey) },
        recipientEd25519Pk: currentness.recipientEd25519Pk,
        signedXWingRecipient: currentness.signedXWingRecipient,
    });
}

/** Use the production author with the Home and local device that own the fixture preset. */
export async function sealManagedPresetForFixtureAccount(input: Readonly<{
    homeId: string;
    accountId: string;
    encryption: Encryption;
    /** The seal of a device with the Account's content root. Without it the envelope needs only the public key. */
    provesAccount?: true;
    preset: Omit<Extract<ManagedMachinePresetContentSealParamsV1, { mode: 'e2ee' }>, 'mode' | 'homeId' | 'actor'>;
}>) {
    return await sealManagedMachinePresetContentV1({ ...input.preset, mode: 'e2ee', homeId: input.homeId,
        actor: { accountId: input.accountId, readXWingPublicKey: () => input.encryption.readOwnAccountXWingPublicKey(),
            ...(input.provesAccount ? { sealOwnDataKey: async (dataKey: Uint8Array) => encodeBase64(
                await input.encryption.sealOwnResourceDataKey(dataKey, { custody: 'content-root', purpose: 'machine-preset' })) } : {}) } });
}

/** Borrow the fixture resource key through the same purpose-scoped opener as Action custody. */
export async function withManagedPresetFixtureDataKey<T>(input: Readonly<{
    serverId: string;
    accountId: string;
    encryption: Encryption;
    projection: ManagedMachinePresetRecipientProjectionV1;
}>, use: (dataKey: Uint8Array) => T | Promise<T>): Promise<T> {
    const envelope = input.projection.recipientEnvelope;
    const key = envelope && await input.encryption.decryptEncryptionKey(envelope.encryptedDataKey, {
        serverId: input.serverId, accountId: input.accountId, dataKeyPurpose: 'machine-preset', workClass: 'interactive',
    });
    if (!key) throw new Error('Expected the fixture Account to open its managed preset key');
    try { return await use(key); }
    finally { key.fill(0); }
}

/** Account preset editors consume portable declarations, not a controller's live catalog. */
export function createMachineProvisionerEditorManifestFixture(input: Readonly<{
    pluginId: string; descriptor: MachineProvisionerContributionV1; optionsInputHints?: PluginActionInputHintsV2;
}>): PluginPortableReleaseManifestV1 {
    const { descriptor } = input;
    const launch = rehydrateCanonicalProtocolComposableSchema(descriptor.launchSchema);
    const resource = rehydrateCanonicalProtocolComposableSchema(descriptor.resourceSchema);
    if (!launch || !resource) throw new Error('The editor fixture requires canonical launch and resource declarations');
    const roles = defineMachineProvisionerSchemas({ launch, resource });
    const contracts: (readonly [string, object, object])[] = [
        [descriptor.actions.check, roles.checkInput.jsonSchema, MachineProvisionerCheckResultProtocolV1Schema.jsonSchema],
        [descriptor.actions.acquire, roles.acquireInput.jsonSchema, roles.acquireResult.jsonSchema],
        [descriptor.actions.bootstrap, roles.bootstrapInput.jsonSchema, MachineProvisionerBootstrapCarrierV1Schema.jsonSchema],
        [descriptor.actions.inspect, roles.resourceInput.jsonSchema, MachineProvisionerObservationV1Schema.jsonSchema],
        [descriptor.actions.destroy, roles.resourceInput.jsonSchema, MachineProvisionerPowerResultV1Schema.jsonSchema],
    ];
    if (descriptor.actions.options) contracts.push([descriptor.actions.options, descriptor.launchSchema,
        MachineProvisionerOptionsResultProtocolV1Schema.jsonSchema]);
    if (descriptor.actions.power) contracts.push([descriptor.actions.power, roles.powerInput.jsonSchema,
        MachineProvisionerPowerResultV1Schema.jsonSchema]);
    const preparation = descriptor.preparation;
    const preparationSchemas = preparation ? {
        input: rehydrateCanonicalProtocolComposableSchema(preparation.inputSchema),
        artifact: rehydrateCanonicalProtocolComposableSchema(preparation.artifactSchema),
        nativeOperation: rehydrateCanonicalProtocolComposableSchema(preparation.nativeOperationSchema),
    } : null;
    if (preparationSchemas && (!preparationSchemas.input || !preparationSchemas.artifact || !preparationSchemas.nativeOperation)) {
        throw new Error('The editor fixture requires canonical preparation declarations');
    }
    const preparationRoles = preparationSchemas && preparationSchemas.input && preparationSchemas.artifact && preparationSchemas.nativeOperation
        ? defineMachineProvisionerPreparationSchemas({ launch, input: preparationSchemas.input, artifact: preparationSchemas.artifact,
            nativeOperation: preparationSchemas.nativeOperation }) : null;
    return PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: input.pluginId,
        version: '1.0.0', displayName: descriptor.title, runtime: { apiVersion: 1 }, entrypoints: { daemon: './dist/index.js' },
        hostAccess: { required: [], optional: [] }, contributes: { machineProvisioners: [descriptor],
            actions: [...contracts.map(([id, inputSchema, resultSchema]) => ({ id, title: id,
                scopes: ['machine'], surfaces: ['cli', 'plugin'], execution: { target: 'daemon' }, dangerLevel: 'safe', inputSchema, resultSchema,
                ...(id === descriptor.actions.options && input.optionsInputHints ? { inputHints: input.optionsInputHints } : {}) })),
                ...(!preparation || !preparationRoles ? [] : [
                        { id: preparation.actions.build, title: preparation.actions.build,
                            scopes: ['machine'], surfaces: ['cli', 'plugin'], execution: { target: 'daemon' }, dangerLevel: 'writesRemote',
                            confirmation: { title: 'Build prepared fixture?', body: 'Provider charges apply.' },
                            inputSchema: preparationRoles.buildInput.jsonSchema, resultSchema: preparationRoles.buildResult.jsonSchema },
                        { id: preparation.actions.inspect, title: preparation.actions.inspect,
                            scopes: ['machine'], surfaces: ['cli', 'plugin'], execution: { target: 'daemon' }, dangerLevel: 'safe',
                            inputSchema: preparationRoles.inspectInput.jsonSchema, resultSchema: preparationRoles.inspectResult.jsonSchema },
                        { id: preparation.actions.destroy, title: preparation.actions.destroy,
                            scopes: ['machine'], surfaces: ['cli', 'plugin'], execution: { target: 'daemon' }, dangerLevel: 'destructive',
                            confirmation: { title: 'Delete prepared fixture?', body: 'This permanently deletes the fixture.' },
                            inputSchema: preparationRoles.destroyInput.jsonSchema, resultSchema: preparationRoles.destroyResult.jsonSchema },
                    ]),
            ] } });
}

/** The admitted portable release supplies editor declarations without contacting a controller. */
export function createEnabledMachinePluginIntentReadFixture(manifest: PluginPortableReleaseManifestV1) {
    return PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
        availabilityCursor: 1,
        hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
        intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true, offlineUiHosting: 'enabled', writableCollections: [], revision: 'fixture-1' },
        release: { ref: { pluginId: manifest.id, version: manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest,
            collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
                resources: (readDeclaredPackageAssetsV1(manifest) ?? []).map(resource => ({ ...resource, byteSize: 1, digestSha256: `sha256:${'c'.repeat(64)}` })) } },
        packageAssets: [], uiArtifacts: [],
    });
}

/** Publish a selected portable provider for preset Save admission, without controller discovery. */
export async function seedMachinePresetProvisionerFixture(input: Readonly<{
    serverId: string; accountId: string; contribution: Readonly<{ pluginId: string; localId: string }>;
}>) {
    const [{ defineProtocolObject }, { installBundledPluginUiDeclarationsForTests },
        { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection },
        { resolveServerProfileScopeIdForIdentifier }] = await Promise.all([
        import('@happier-dev/protocol/plugins/actions/protocolComposableSchema'),
        import('../mocks/bundledPluginUiAssets'),
        import('@/sync/domains/plugins/availability/projection'),
        import('@/sync/domains/server/serverProfiles'),
    ]);
    const schema = defineProtocolObject({}, { policy: 'closed' });
    const manifest = createMachineProvisionerEditorManifestFixture({ pluginId: input.contribution.pluginId,
        descriptor: { id: input.contribution.localId, title: 'Fixture compute', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
            launchSchema: schema.jsonSchema, resourceSchema: schema.jsonSchema, platforms: ['linux'], prerequisites: [],
            billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['start', 'stop', 'delete'] },
            actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' } } });
    const restoreDeclarations = installBundledPluginUiDeclarationsForTests([{ pluginId: manifest.id, pluginVersion: manifest.version,
        packageName: manifest.id, displayName: 'Fixture compute', hasMachineProvisioners: true, entriesById: {}, normalizedManifest: manifest }]);
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(input.serverId) || input.serverId, accountId: input.accountId };
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
        intentReads: [{ pluginId: manifest.id, response: createEnabledMachinePluginIntentReadFixture(manifest) }], materializations: [], snapshots: [] } });
    return () => { restoreDeclarations(); clearPluginAccountAvailabilityProjection(); };
}

/** HTTP fixture response: update nulls clear stored fields; they are never persisted values. */
export function applyManagedMachinePresetUpdateFixture(preset: ManagedMachinePresetV1, input: ManagedMachinePresetUpdateInputV1) {
    const next = { ...preset, revision: input.expectedRevision + 1 };
    for (const [key, value] of Object.entries(input.patch)) {
        if (value === null || key === 'teamAcquireDelegated' && value === false) Reflect.deleteProperty(next, key);
        else Reflect.set(next, key, value);
    }
    return ManagedMachinePresetV1Schema.parse(next);
}

/** Current controllers publish the protocol required by every provisioner Action. */
export function createManagedControllerMachineFixture(overrides: Parameters<typeof createMachineFixture>[0] = {}) {
    return createMachineFixture({ operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } }, ...overrides });
}

/** Native options fixtures use the public independent-dimension contract. */
export function createMachineProvisionerOptionsFixture(overrides: Partial<MachineProvisionerOptionsResultV1> = {}): MachineProvisionerOptionsResultV1 {
    return { dimensions: { size: [], image: [], location: [], network: [], duration: [] }, ...overrides };
}

/** Synthetic CPU-only provider used by mounted Action/currentness tests. */
export function createManagedCpuOptionsFixture(sizes: readonly Readonly<{
    id: string; title: string; cpu?: number;
    prices?: MachineProvisionerOptionsResultV1['dimensions']['size'][number]['prices'];
}>[]): MachineProvisionerOptionsResultV1 {
    return createMachineProvisionerOptionsFixture({ base: { launch: {} }, dimensions: {
        size: sizes.map(({ cpu, ...size }) => ({ ...size,
            nativeFacts: { size: { id: size.id, title: size.title, ...(cpu === undefined ? {} : { cpuCores: cpu }) } },
            assignments: cpu === undefined ? [] : [{ path: 'cpu', value: cpu }] })),
        image: [], location: [], network: [], duration: [],
    } });
}

/** One explicit Plain stored row with a local opened view for content-facing test callers. */
export function createPlainManagedMachinePresetFixture(input: Readonly<{
    id: string; homeId: string; revision: number; name: string; owner: ManagedMachinePresetV1['owner'];
    setupRevision?: ManagedMachinePresetV1['setupRevision'];
    launch?: ManagedMachinePresetContentV1['launch']; setup?: ManagedMachinePresetContentV1['setup'];
    preparation?: ManagedMachinePresetContentV1['preparation'];
    projectFiles?: ManagedMachinePresetContentV1['projectFiles'];
    hostedProviderSecretRef?: ManagedMachinePresetContentV1['hostedProviderSecretRef'];
    funding?: ManagedMachinePresetContentV1['funding'];
    controller?: ManagedMachinePresetV1['controller']; controllerPoolId?: ManagedMachinePresetV1['controllerPoolId'];
    retention?: ManagedMachinePresetV1['retention']; wakeOnAcceptedMessage?: boolean; archivedAt?: number;
    workflowRunEndEffect?: ManagedMachinePresetV1['workflowRunEndEffect'];
    controllerDisplayName?: ManagedMachinePresetContentV1['controllerDisplayName'];
    teamAcquireDelegated?: ManagedMachinePresetV1['teamAcquireDelegated']; simultaneousLimit?: ManagedMachinePresetV1['simultaneousLimit'];
}>) {
    const { name, launch, setup, preparation, projectFiles, hostedProviderSecretRef, funding, controllerDisplayName, ...structural } = input;
    const content = ManagedMachinePresetContentV1Schema.parse({ v: 1, name,
        ...(launch ? { launch } : {}), ...(setup ? { setup } : {}),
        ...(preparation === undefined ? {} : { preparation }),
        ...(projectFiles === undefined ? {} : { projectFiles }),
        ...(hostedProviderSecretRef === undefined ? {} : { hostedProviderSecretRef }),
        ...(funding === undefined ? {} : { funding }),
        ...(controllerDisplayName === undefined ? {} : { controllerDisplayName }) });
    const sealed = sealManagedMachinePresetContentV1({ presetId: input.id, mode: 'plain', content });
    const wire = ManagedMachinePresetV1Schema.parse({ ...structural,
        contentEncryptionMode: 'plain', content: sealed.content, recipients: sealed.recipients });
    const { content: _content, recipients: _recipients, ...metadata } = wire;
    const opened = { ...metadata, ...content, recipientProjection: { content: sealed.content, recipientEnvelope: null } };
    return Object.defineProperty(wire, 'opened', { enumerable: false, value: opened }) as typeof wire & Readonly<{ opened: typeof opened }>;
}

type DelegatedManagedPresetDraftV1 = Readonly<{
    id: string;
    homeId: string;
    revision: number;
    name: string;
    owner: ManagedMachinePresetV1['owner'];
    controller?: ManagedMachinePresetV1['controller'];
    controllerPoolId?: ManagedMachinePresetV1['controllerPoolId'];
    retention?: ManagedMachinePresetV1['retention'];
    wakeOnAcceptedMessage?: boolean;
    simultaneousLimit?: ManagedMachinePresetV1['simultaneousLimit'];
    archivedAt?: number;
    launch: NonNullable<ManagedMachinePresetContentV1['launch']>;
    setup?: ManagedMachinePresetContentV1['setup'];
    controllerDisplayName?: ManagedMachinePresetContentV1['controllerDisplayName'];
}>;

/**
 * Test-only local opening paired with an opaque public Preset. The sidecar is
 * deliberately non-enumerable so fixture HTTP responses retain only the
 * structural carrier that a Home can see.
 */
export type DelegatedManagedPresetFixtureV1 = ManagedMachinePresetV1 & Readonly<{
    opened: Readonly<{
        content: ManagedMachinePresetContentV1;
        launch: NonNullable<ManagedMachinePresetContentV1['launch']>;
        controllerAccess: ManagedControllerAccessV1;
        provisioner: MachineProvisionerContributionV1;
        reviewedFacts: ManagedConfigurationFactsV1;
    }>;
}>;

/** Mirrors the opaque preset producer while retaining its test-local opened snapshot. */
export function createDelegatedManagedPresetFixture(input: Readonly<{
    preset: DelegatedManagedPresetDraftV1;
    descriptor: MachineProvisionerContributionV1;
    installationMlDsa65PublicKey: string;
    custodianAccountId: string;
}>): DelegatedManagedPresetFixtureV1 {
    const content = ManagedMachinePresetContentV1Schema.parse({
        v: 1,
        name: input.preset.name,
        launch: input.preset.launch,
        ...(input.preset.setup === undefined ? {} : { setup: input.preset.setup }),
        ...(input.preset.controllerDisplayName === undefined ? {} : { controllerDisplayName: input.preset.controllerDisplayName }),
    });
    const reviewedFacts = buildManagedConfigurationFactsV1({
        choicesSchema: createPluginJsonSchemaZodValueAdapter(input.descriptor.launchSchema),
        launch: input.preset.launch,
        ...(input.preset.controller === undefined ? {} : { controller: input.preset.controller }),
        optionStatus: 'current', prerequisites: [],
        billing: input.descriptor.billing, retentionCapabilities: input.descriptor.retention,
        preset: { id: input.preset.id, revision: input.preset.revision, name: input.preset.name,
            ...(input.preset.retention === undefined ? {} : { retention: input.preset.retention }),
            ...(input.preset.wakeOnAcceptedMessage === undefined ? {} : { wakeOnAcceptedMessage: input.preset.wakeOnAcceptedMessage }) },
        ...(input.preset.setup === undefined ? {} : { setup: input.preset.setup }),
    });
    const envelope = sealManagedMachinePresetContentV1({ presetId: input.preset.id, mode: 'plain', content });
    const controllerAccess = ManagedControllerAccessV1Schema.parse({
        installationMlDsa65PublicKey: input.installationMlDsa65PublicKey,
        custodian: { accountId: input.custodianAccountId },
    });
    const preset = ManagedMachinePresetV1Schema.parse({
        id: input.preset.id,
        homeId: input.preset.homeId,
        revision: input.preset.revision,
        owner: input.preset.owner,
        contentEncryptionMode: 'plain',
        content: envelope.content,
        recipients: envelope.recipients,
        ...(input.preset.controller === undefined ? {} : { controller: input.preset.controller }),
        ...(input.preset.controllerPoolId === undefined ? {} : { controllerPoolId: input.preset.controllerPoolId }),
        retention: reviewedFacts.retention,
        wakeOnAcceptedMessage: reviewedFacts.wakeOnAcceptedMessage,
        teamAcquireDelegated: true,
        ...(input.preset.simultaneousLimit === undefined ? {} : { simultaneousLimit: input.preset.simultaneousLimit }),
        ...(input.preset.archivedAt === undefined ? {} : { archivedAt: input.preset.archivedAt }),
    });
    const fixture = Object.defineProperty(preset, 'opened', {
        enumerable: false,
        value: Object.freeze({ content, launch: input.preset.launch, controllerAccess,
            provisioner: input.descriptor, reviewedFacts }),
    }) as DelegatedManagedPresetFixtureV1;
    return Object.freeze(fixture);
}
