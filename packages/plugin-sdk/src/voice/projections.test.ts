import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { describe, expect, expectTypeOf, it } from 'vitest';
import ts from 'typescript';
import { createSdkSourceProgram } from '../test-support/sourceProgram.js';
import * as z from 'zod/mini';

import {
    VoiceCredentialSlotIdSchema as ProtocolVoiceCredentialSlotIdSchema,
    VoiceProviderContributionSchema as ProtocolVoiceProviderContributionSchema,
} from '@happier-dev/protocol/plugins/contributions/voice';
import {
    VoiceModelPackContributionV1Schema as ProtocolVoiceModelPackContributionV1Schema,
    VoiceModelPackDirectoryArtifactV1Schema as ProtocolVoiceModelPackDirectoryArtifactV1Schema,
    VoiceModelPackExecutionHostV1Schema as ProtocolVoiceModelPackExecutionHostV1Schema,
    VoiceModelPackFileArtifactV1Schema as ProtocolVoiceModelPackFileArtifactV1Schema,
    VoiceModelPackKokoroArtifactsV1Schema as ProtocolVoiceModelPackKokoroArtifactsV1Schema,
    VoiceModelPackLicenseV1Schema as ProtocolVoiceModelPackLicenseV1Schema,
    VoiceModelPackLocalIdV1Schema as ProtocolVoiceModelPackLocalIdV1Schema,
    VoiceModelPackManifestV1Schema as ProtocolVoiceModelPackManifestV1Schema,
    VoiceModelPackRuntimeV1Schema as ProtocolVoiceModelPackRuntimeV1Schema,
    VoiceModelPackSupportArtifactKindV1Schema as ProtocolVoiceModelPackSupportArtifactKindV1Schema,
    VoiceModelPackSupportArtifactV1Schema as ProtocolVoiceModelPackSupportArtifactV1Schema,
    VoiceModelPackTransducerArtifactsV1Schema as ProtocolVoiceModelPackTransducerArtifactsV1Schema,
} from '@happier-dev/protocol/modelPacks/contributionV1';
import type {
    ConnectedAccountHttpHeadersRequest as ProtocolConnectedAccountHttpHeadersRequest,
    VoiceAvailabilityPlatform as ProtocolVoiceAvailabilityPlatform,
    VoiceConversationCapabilities as ProtocolVoiceConversationCapabilities,
    VoiceConversationProviderRole as ProtocolVoiceConversationProviderRole,
    VoiceCredentialAccessPhase as ProtocolVoiceCredentialAccessPhase,
    VoiceCredentialDeclaration as ProtocolVoiceCredentialDeclaration,
    VoiceCredentialOperationProjection as ProtocolVoiceCredentialOperationProjection,
    VoiceCredentialSlotId as ProtocolVoiceCredentialSlotId,
    VoiceProviderContribution as ProtocolVoiceProviderContribution,
    VoiceProviderSettings as ProtocolVoiceProviderSettings,
    VoiceRawCredentialGrantDeclaration as ProtocolVoiceRawCredentialGrantDeclaration,
    VoiceSettingReadinessDeclaration as ProtocolVoiceSettingReadinessDeclaration,
    VoiceSpeechCatalogDeclaration as ProtocolVoiceSpeechCatalogDeclaration,
    VoiceSpeechInputMimeType as ProtocolVoiceSpeechInputMimeType,
    VoiceSpeechProviderLimits as ProtocolVoiceSpeechProviderLimits,
    VoiceSpeechProviderRole as ProtocolVoiceSpeechProviderRole,
} from '@happier-dev/protocol';
import type {
    VoiceModelPackContributionV1 as ProtocolVoiceModelPackContributionV1,
    VoiceModelPackDirectoryArtifactV1 as ProtocolVoiceModelPackDirectoryArtifactV1,
    VoiceModelPackExecutionHostV1 as ProtocolVoiceModelPackExecutionHostV1,
    VoiceModelPackFileArtifactV1 as ProtocolVoiceModelPackFileArtifactV1,
    VoiceModelPackKokoroArtifactsV1 as ProtocolVoiceModelPackKokoroArtifactsV1,
    VoiceModelPackLicenseV1 as ProtocolVoiceModelPackLicenseV1,
    VoiceModelPackManifestV1 as ProtocolVoiceModelPackManifestV1,
    VoiceModelPackRuntimeV1 as ProtocolVoiceModelPackRuntimeV1,
    VoiceModelPackSupportArtifactKindV1 as ProtocolVoiceModelPackSupportArtifactKindV1,
    VoiceModelPackSupportArtifactV1 as ProtocolVoiceModelPackSupportArtifactV1,
    VoiceModelPackTransducerArtifactsV1 as ProtocolVoiceModelPackTransducerArtifactsV1,
} from '@happier-dev/protocol/modelPacks/contributionV1';
import type {
    VoiceRealtimeJsonValue as ProtocolVoiceRealtimeJsonValue,
    VoiceRealtimeToolCallV1 as ProtocolVoiceRealtimeToolCallV1,
    VoiceRealtimeToolResultV1 as ProtocolVoiceRealtimeToolResultV1,
    VoiceTranscriptCanonicalEventV1 as ProtocolVoiceTranscriptCanonicalEventV1,
} from '@happier-dev/protocol/voice/realtime';

import type {
    VoiceAccountOperationService as CurrentVoiceAccountOperationService,
    VoiceCredentialAccess as CurrentVoiceCredentialAccess,
    RegisteredVoiceProviderRuntime as CurrentRegisteredVoiceProviderRuntime,
    VoiceRawCredentialAccess as CurrentVoiceRawCredentialAccess,
    VoiceSettingsActionContext as CurrentVoiceSettingsActionContext,
} from './index.js';
import {
    VoiceRealtimeJsonValueSchema,
    type RealtimeVoiceProviderRuntime,
    type VoiceConversationCapabilities,
    type VoiceConversationProviderRole,
    type VoiceRealtimeJsonValue,
    type VoiceRealtimeToolCall,
    type VoiceRealtimeToolResult,
    type VoiceTranscriptCanonicalEvent,
} from './client.js';
import {
    createVoiceRecordSchema,
    VoiceCredentialSlotIdSchema,
    VoiceModelPackContributionV1Schema,
    VoiceModelPackDirectoryArtifactV1Schema,
    VoiceModelPackExecutionHostV1Schema,
    VoiceModelPackFileArtifactV1Schema,
    VoiceModelPackKokoroArtifactsV1Schema,
    VoiceModelPackLicenseV1Schema,
    VoiceModelPackLocalIdV1Schema,
    VoiceModelPackManifestV1Schema,
    VoiceModelPackRuntimeV1Schema,
    VoiceModelPackSupportArtifactKindV1Schema,
    VoiceModelPackSupportArtifactV1Schema,
    VoiceModelPackTransducerArtifactsV1Schema,
    VoiceProviderContributionSchema,
    withVoiceSchemaField,
    type ConnectedAccountHttpHeadersRequest,
    type VoiceAccountOperationService,
    type VoiceAvailabilityPlatform,
    type VoiceCredentialAccess,
    type VoiceCredentialAccessPhase,
    type VoiceCredentialDeclaration,
    type VoiceCredentialOperationProjection,
    type VoiceCredentialSlotId,
    type VoiceModelPackContributionV1,
    type VoiceModelPackDirectoryArtifactV1,
    type VoiceModelPackExecutionHostV1,
    type VoiceModelPackFileArtifactV1,
    type VoiceModelPackKokoroArtifactsV1,
    type VoiceModelPackLicenseV1,
    type VoiceModelPackManifestV1,
    type VoiceModelPackRuntimeV1,
    type VoiceModelPackSupportArtifactKindV1,
    type VoiceModelPackSupportArtifactV1,
    type VoiceModelPackTransducerArtifactsV1,
    type VoiceProviderContribution,
    type VoiceProviderSettings,
    type VoiceProviderSettingsPresentation,
    type VoiceProviderSettingsPresentationField,
    type VoiceProvidersRegistrationApi,
    type RegisteredVoiceProviderRuntime,
    type VoiceRawCredentialAccess,
    type VoiceRawCredentialGrantDeclaration,
    type VoiceSettingReadinessDeclaration,
    type VoiceSchema,
    type VoiceSettingsActionContext,
} from './projections.js';
import type {
    SpeechProviderRuntime,
    VoiceSpeechCatalogDeclaration,
    VoiceSpeechInputMimeType,
    VoiceSpeechProviderLimits,
    VoiceSpeechProviderRole,
} from './speech.js';

type CurrentVoiceProvidersRegistrationApi = VoiceProvidersRegistrationApi;

const APPROVED_ROOT_VOICE_PROJECTION_EXPORTS = [
    'VoiceAttemptFailureKind',
    'VoiceAttemptFailureKindSchema',
    'VoiceAttemptRecoveryAction',
    'VoiceAttemptRecoveryActionSchema',
    'VoiceAttemptPresentation',
    'VoiceAttemptPresentationSchema',
    'ConnectedAccountHttpHeadersRequest',
    'HAPPIER_HOSTED_VOICE_IDENTITY',
    'OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1',
    'OPENAI_REALTIME_VOICE_ENGINE_FIELDS',
    'VOICE_SPEECH_OUTPUT_MAX_BYTES',
    'VoiceAccountOperationService',
    'VoiceAvailabilityPlatform',
    'VoiceCredentialAccess',
    'VoiceCredentialAccessPhase',
    'VoiceCredentialDeclaration',
    'VoiceCredentialOperationProjection',
    'VoiceCredentialSlotId',
    'VoiceCredentialSlotIdSchema',
    'VoiceModelPackContributionV1',
    'VoiceModelPackContributionV1Schema',
    'VoiceModelPackDirectoryArtifactV1',
    'VoiceModelPackDirectoryArtifactV1Schema',
    'VoiceModelPackExecutionHostV1',
    'VoiceModelPackExecutionHostV1Schema',
    'VoiceModelPackFileArtifactV1',
    'VoiceModelPackFileArtifactV1Schema',
    'VoiceModelPackKokoroArtifactsV1',
    'VoiceModelPackKokoroArtifactsV1Schema',
    'VoiceModelPackLicenseV1',
    'VoiceModelPackLicenseV1Schema',
    'VoiceModelPackLocalIdV1Schema',
    'VoiceModelPackManifestV1',
    'VoiceModelPackManifestV1Schema',
    'VoiceModelPackRuntimeV1',
    'VoiceModelPackRuntimeV1Schema',
    'VoiceModelPackSupportArtifactKindV1',
    'VoiceModelPackSupportArtifactKindV1Schema',
    'VoiceModelPackSupportArtifactV1',
    'VoiceModelPackSupportArtifactV1Schema',
    'VoiceModelPackTransducerArtifactsV1',
    'VoiceModelPackTransducerArtifactsV1Schema',
    'VoiceProviderContribution',
    'VoiceProviderContributionSchema',
    'VoicePrivacyFacts',
    'VoiceProviderSettings',
    'VoiceProviderSettingsPresentation',
    'VoiceProviderSettingsPresentationField',
    'VoiceProviderSettingsPresentationSchema',
    'VoiceProvidersRegistrationApi',
    'RegisteredVoiceProviderRuntime',
    'VoiceRawCredentialAccess',
    'VoiceRawCredentialGrantDeclaration',
    'VoiceSchema',
    'VoiceServiceMark',
    'VoiceServiceMarkSchema',
    'VoiceSettingReadinessDeclaration',
    'VoiceSettingsActionContext',
    'classifyVoiceProviderHttpFailure',
    'resolveVoiceProviderLanguagePreference',
] as const;

const VOICE_COMPOSITION_EXPORTS = [
    'createVoiceRecordSchema',
    'withVoiceSchemaField',
] as const;

const PROTOCOL_OWNED_VOICE_PROJECTIONS = [
    ...['HAPPIER_HOSTED_VOICE_IDENTITY', 'OPENAI_REALTIME_VOICE_ENGINE_FIELDS'].map((name) => ({
        publicName: name,
        ownerModule: '@happier-dev/protocol/voice/settings/hostedConversation',
        ownerName: name,
    })),
    {
        publicName: 'OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1',
        ownerModule: '@happier-dev/protocol/providers/capabilities/v1',
        ownerName: 'OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1',
    },
    ...[
        'VoiceAttemptFailureKind',
        'VoiceAttemptFailureKindSchema',
        'VoiceAttemptRecoveryAction',
        'VoiceAttemptRecoveryActionSchema',
        'VoiceAttemptPresentation',
        'VoiceAttemptPresentationSchema',
    ].map(publicName => ({
        publicName,
        ownerModule: '@happier-dev/protocol/voice/attemptPresentation',
        ownerName: publicName,
    })),
    {
        publicName: 'ConnectedAccountHttpHeadersRequest',
        ownerModule: '@happier-dev/protocol',
        ownerName: 'ConnectedAccountHttpHeadersRequest',
    },
    ...[
        'VoiceAvailabilityPlatform',
        'VoiceConversationCapabilities',
        'VoiceConversationProviderRole',
        'VoiceCredentialAccessPhase',
        'VoiceCredentialDeclaration',
        'VoiceCredentialOperationProjection',
        'VoiceCredentialSlotId',
        'VoiceProviderContribution',
        'VoiceServiceMark',
        'VoiceProviderSettings',
        'VoiceProviderSettingsPresentation',
        'VoiceProviderSettingsPresentationField',
        'VoiceRawCredentialGrantDeclaration',
        'VoiceSettingReadinessDeclaration',
        'VoiceSpeechCatalogDeclaration',
        'VoiceSpeechInputMimeType',
        'VoiceSpeechProviderLimits',
        'VoiceSpeechProviderRole',
    ].map((name) => ({
        publicName: name,
        ownerModule: '@happier-dev/protocol/plugins/contributions/voice',
        ownerName: name,
    })),
    ...[
        'VoiceModelPackContributionV1',
        'VoiceModelPackDirectoryArtifactV1',
        'VoiceModelPackExecutionHostV1',
        'VoiceModelPackFileArtifactV1',
        'VoiceModelPackKokoroArtifactsV1',
        'VoiceModelPackLicenseV1',
        'VoiceModelPackManifestV1',
        'VoiceModelPackRuntimeV1',
        'VoiceModelPackSupportArtifactKindV1',
        'VoiceModelPackSupportArtifactV1',
        'VoiceModelPackTransducerArtifactsV1',
    ].map((name) => ({
        publicName: name,
        ownerModule: '@happier-dev/protocol/modelPacks/contributionV1',
        ownerName: name,
    })),
    {
        publicName: 'VoiceRealtimeJsonValue',
        ownerModule: '@happier-dev/protocol/voice/realtime',
        ownerName: 'VoiceRealtimeJsonValue',
    },
    {
        publicName: 'VoiceRealtimeToolCall',
        ownerModule: '@happier-dev/protocol/voice/realtime',
        ownerName: 'VoiceRealtimeToolCallV1',
    },
    {
        publicName: 'VoiceRealtimeToolResult',
        ownerModule: '@happier-dev/protocol/voice/realtime',
        ownerName: 'VoiceRealtimeToolResultV1',
    },
    {
        publicName: 'VoiceTranscriptCanonicalEvent',
        ownerModule: '@happier-dev/protocol/voice/realtime',
        ownerName: 'VoiceTranscriptCanonicalEventV1',
    },
] as const satisfies readonly Readonly<{
    publicName: string;
    ownerModule: string;
    ownerName: string;
}>[];

const SDK_OWNED_VOICE_PROJECTION_TYPE_ALIASES = [
    'VoiceAccountOperationService',
    'VoiceRawCredentialAccess',
    'VoiceCredentialAccess',
    'VoiceSettingsActionContext',
    'VoiceProvidersRegistrationApi',
    'RegisteredVoiceProviderRuntime',
] as const;

type IsMutuallyAssignable<Left, Right> =
    [Left] extends [Right]
        ? [Right] extends [Left]
            ? true
            : false
        : false;

type VoiceFieldPresenceBranches =
    | Readonly<{ kind: 'list'; tools?: never }>
    | Readonly<{ kind: 'create'; tools: unknown }>
    | Readonly<{ kind: 'response'; response?: unknown }>;
type VoiceToolParameters = Readonly<Record<string, VoiceRealtimeJsonValue>>;

// These read-only publication assertions inspect the same graph. Building it
// per assertion repeatedly blocks the worker's runner-message delivery.
let sdkProgram: ts.Program | undefined;
function readSdkProgram(): ts.Program {
    if (sdkProgram) return sdkProgram;
    sdkProgram = createSdkSourceProgram();
    return sdkProgram;
}

function sourceFile(program: ts.Program, relativePath: string): ts.SourceFile {
    const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
    const source = program.getSourceFile(`${packageRoot}/${relativePath}`);
    if (!source) throw new Error(`Missing ${relativePath}`);
    return source;
}

function moduleExports(program: ts.Program, relativePath: string): readonly ts.Symbol[] {
    const source = sourceFile(program, relativePath);
    const moduleSymbol = program.getTypeChecker().getSymbolAtLocation(source);
    if (!moduleSymbol) throw new Error(`Missing module symbol for ${relativePath}`);
    return program.getTypeChecker().getExportsOfModule(moduleSymbol);
}

function canonicalSymbol(program: ts.Program, symbol: ts.Symbol): ts.Symbol {
    const checker = program.getTypeChecker();
    let current = symbol;
    while (current.flags & ts.SymbolFlags.Alias) {
        const resolved = checker.getAliasedSymbol(current);
        if (resolved === current) break;
        current = resolved;
    }
    return current;
}

function exportedSymbol(
    program: ts.Program,
    relativePath: string,
    exportName: string,
): ts.Symbol {
    const symbol = moduleExports(program, relativePath)
        .find((candidate) => candidate.name === exportName);
    if (!symbol) throw new Error(`Missing ${exportName} from ${relativePath}`);
    return canonicalSymbol(program, symbol);
}

function protocolOwnerSymbol(
    program: ts.Program,
    ownerModuleSpecifier: string,
    exportName: string,
): ts.Symbol {
    const containingFile = sourceFile(program, 'src/voice/projections.ts').fileName;
    const resolved = ts.resolveModuleName(
        ownerModuleSpecifier,
        containingFile,
        program.getCompilerOptions(),
        ts.sys,
    ).resolvedModule;
    if (!resolved) {
        throw new Error(`Unable to resolve ${ownerModuleSpecifier}`);
    }
    const ownerSource = program.getSourceFile(resolved.resolvedFileName);
    if (!ownerSource) throw new Error(`Missing resolved ${ownerModuleSpecifier} source`);
    const ownerModule = program.getTypeChecker().getSymbolAtLocation(ownerSource);
    if (!ownerModule) throw new Error(`Missing ${ownerModuleSpecifier} module symbol`);
    const symbol = program.getTypeChecker().getExportsOfModule(ownerModule)
        .find((candidate) => candidate.name === exportName);
    if (!symbol) {
        throw new Error(`Missing ${exportName} from ${ownerModuleSpecifier}`);
    }
    return canonicalSymbol(program, symbol);
}

function moduleExportNames(program: ts.Program, relativePath: string): readonly string[] {
    return moduleExports(program, relativePath)
        .map((symbol) => symbol.name)
        .sort();
}

function assignedVoiceSdkEntrypoint(publicName: string): string {
    if ([
        'VoiceConversationCapabilities',
        'VoiceConversationProviderRole',
        'VoiceRealtimeJsonValue',
        'VoiceRealtimeToolCall',
        'VoiceRealtimeToolResult',
        'VoiceTranscriptCanonicalEvent',
    ].includes(publicName)) {
        return 'src/voice/client/index.ts';
    }
    if ([
        'VoiceSpeechCatalogDeclaration',
        'VoiceSpeechInputMimeType',
        'VoiceSpeechProviderLimits',
        'VoiceSpeechProviderRole',
    ].includes(publicName)) {
        return 'src/voice/speech/index.ts';
    }
    return 'src/voice/index.ts';
}

describe('Voice package-local publication projection', () => {
    it('projects Voice contracts through their assigned SDK boundaries', () => {
        const program = readSdkProgram();
        for (const projection of PROTOCOL_OWNED_VOICE_PROJECTIONS) {
            const owner = exportedSymbol(
                program,
                assignedVoiceSdkEntrypoint(projection.publicName),
                projection.publicName,
            );
            expect(owner).toBe(protocolOwnerSymbol(
                program,
                projection.ownerModule,
                projection.ownerName,
            ));
        }
    }, 120_000);

    it('keeps the materialization request at the Connected Accounts public owner', () => {
        const program = readSdkProgram();
        expect(exportedSymbol(
            program,
            'src/connectedAccounts.ts',
            'ConnectedAccountMaterializationRequest',
        )).toBe(protocolOwnerSymbol(
            program,
            '@happier-dev/protocol',
            'ConnectedAccountMaterializationRequest',
        ));
    }, 120_000);

    it('contains the approved root /voice projection plus native Mini composition', () => {
        const program = readSdkProgram();
        const approved = [
            ...APPROVED_ROOT_VOICE_PROJECTION_EXPORTS,
            ...VOICE_COMPOSITION_EXPORTS,
        ].sort();

        expect(moduleExportNames(program, 'src/voice/projections.ts')).toEqual(approved);
        const publicApproved = [...approved, 'PluginVoiceProviderDefinition'].sort();
        expect(moduleExportNames(program, 'src/voice/index.ts')).toEqual(publicApproved);
        expect(moduleExportNames(program, 'src/voice/index.public.ts')).toEqual(publicApproved);
    }, 120_000);

    it('directly projects Protocol DTOs and publishes native Mini Voice composition', async () => {
        const [source, publicIndexSource, contracts] = await Promise.all([
            readFile(new URL('./projections.ts', import.meta.url), 'utf8'),
            readFile(new URL('./index.public.ts', import.meta.url), 'utf8'),
            readFile(new URL('./contracts.ts', import.meta.url), 'utf8'),
        ]);
        expect(source).toContain("} from '@happier-dev/protocol/plugins/contributions/voice';");
        expect(source).toContain("} from '@happier-dev/protocol/modelPacks/contributionV1';");
        expect(contracts).toContain("from '@happier-dev/protocol/voice/realtime';");
        expect(contracts).toMatch(
            /import\s+type\s*\{[^}]*ConnectedAccountMaterializationRequest[^}]*\}\s*from\s*['"]@happier-dev\/protocol\/connect\/connected-account-purposes['"]/u,
        );
        expect(source).toMatch(
            /export\s+type\s*\{[^}]*ConnectedAccountHttpHeadersRequest[^}]*\}\s*from\s*['"]\.\.\/connectedAccounts\.js['"]/u,
        );
        expect(source).toContain("import * as z from 'zod/mini';");
        expect(contracts).toContain('export type VoiceSchema<TOutput> = z.ZodMiniType<TOutput>;');
        expect(source).toContain('export function createVoiceRecordSchema');
        expect(source).toContain('export function withVoiceSchemaField');
        expect(publicIndexSource).toContain(
            "export { createVoiceRecordSchema, withVoiceSchemaField } from './projections.js';",
        );
        expect(publicIndexSource).toContain(
            "export { VOICE_SPEECH_OUTPUT_MAX_BYTES } from './projections.js';",
        );
        expect(source).not.toContain('@happier-dev/plugin-sdk/protocol');
        expect(source).toContain(
            'export const VoiceProviderContributionSchema: VoiceSchema<VoiceProviderContribution>',
        );
    });

    it('keeps Voice source companion declarations typed through native Mini', async () => {
        const [projectionsDeclaration, clientDeclaration, contractsDeclaration] = await Promise.all([
            readFile(new URL('../../dist/voice/projections.d.ts', import.meta.url), 'utf8'),
            readFile(new URL('../../dist/voice/client.d.ts', import.meta.url), 'utf8'),
            readFile(new URL('../../dist/voice/contracts.d.ts', import.meta.url), 'utf8'),
        ]);

        expect(contractsDeclaration).toContain("from 'zod/mini';");
        for (const declaration of [projectionsDeclaration, clientDeclaration, contractsDeclaration]) {
            expect(declaration).not.toContain("from 'zod';");
        }
        expect(projectionsDeclaration).toContain("from './contracts.js';");
        expect(clientDeclaration).toContain("from './contracts.js';");
        expect(clientDeclaration).not.toMatch(/\b_zod\b/u);
        expect(projectionsDeclaration).toContain(
            "from '@happier-dev/protocol/plugins/contributions/voice';",
        );
        expect(contractsDeclaration).toContain(
            "from '@happier-dev/protocol/voice/realtime';",
        );
        expect(contractsDeclaration).toContain('VoiceSchema<TOutput> = z.ZodMiniType<TOutput>');
        expect(clientDeclaration).toContain(
            'VoiceRealtimeJsonValueSchema: VoiceSchema<VoiceRealtimeJsonValue>',
        );
    });

    it('uses canonical Voice composition owner instead of provider-local bridges', async () => {
        const productionSources = await Promise.all([
            readFile(new URL('./projections.ts', import.meta.url), 'utf8'),
            readFile(new URL('./index.public.ts', import.meta.url), 'utf8'),
            readFile(new URL('../../../plugins/elevenlabs/src/protocol/voice/index.ts', import.meta.url), 'utf8'),
            readFile(new URL('../../../plugins/openai/src/ui/voice/protocol.ts', import.meta.url), 'utf8'),
        ]);

        for (const source of productionSources) {
            expect(source).not.toContain('@happier-dev/plugin-sdk/protocol-authoring');
            expect(source).not.toMatch(/\b(?:JsonValueZodAdapter|z\.custom)\b/u);
        }
    });

    it('composes canonical Voice records without manufacturing absent fields or a new quota', () => {
        const record = createVoiceRecordSchema(VoiceRealtimeJsonValueSchema);
        const withParameters = withVoiceSchemaField(record, 'parameters', record);
        const maxVoiceString = 'x'.repeat(64 * 1024);

        const absent = withParameters.parse({ kind: 'list' });
        expect(absent).toEqual({ kind: 'list' });
        expect(Object.hasOwn(absent, 'parameters')).toBe(false);
        expect(withParameters.safeParse({
            parameters: { first: maxVoiceString, second: maxVoiceString },
        }).success).toBe(true);
        expect(withParameters.safeParse({
            parameters: { value: 'x'.repeat(64 * 1024 + 1) },
        }).success).toBe(false);
    });

    it('preserves required, optional, forbidden, and absent fields across Voice unions', () => {
        const assertPresenceTyping = (
            base: VoiceSchema<VoiceFieldPresenceBranches>,
            parameters: VoiceSchema<VoiceToolParameters>,
        ): void => {
            const composed = withVoiceSchemaField(base, 'tools', parameters);
            expectTypeOf<IsMutuallyAssignable<
                typeof composed,
                VoiceSchema<
                    | Readonly<{ kind: 'list'; tools?: never }>
                    | Readonly<{ kind: 'create'; tools: VoiceToolParameters }>
                    | Readonly<{ kind: 'response'; response?: unknown }>
                >
            >>().toEqualTypeOf<true>();
        };

        expectTypeOf(assertPresenceTyping).toBeFunction();
    });

    it('preserves canonical runtime identities while keeping author types local', () => {
        expect(VoiceCredentialSlotIdSchema).toBe(ProtocolVoiceCredentialSlotIdSchema);
        expect(VoiceModelPackContributionV1Schema)
            .toBe(ProtocolVoiceModelPackContributionV1Schema);
        expect(VoiceModelPackDirectoryArtifactV1Schema)
            .toBe(ProtocolVoiceModelPackDirectoryArtifactV1Schema);
        expect(VoiceModelPackExecutionHostV1Schema)
            .toBe(ProtocolVoiceModelPackExecutionHostV1Schema);
        expect(VoiceModelPackFileArtifactV1Schema)
            .toBe(ProtocolVoiceModelPackFileArtifactV1Schema);
        expect(VoiceModelPackKokoroArtifactsV1Schema)
            .toBe(ProtocolVoiceModelPackKokoroArtifactsV1Schema);
        expect(VoiceModelPackLicenseV1Schema).toBe(ProtocolVoiceModelPackLicenseV1Schema);
        expect(VoiceModelPackLocalIdV1Schema).toBe(ProtocolVoiceModelPackLocalIdV1Schema);
        expect(VoiceModelPackManifestV1Schema).toBe(ProtocolVoiceModelPackManifestV1Schema);
        expect(VoiceModelPackRuntimeV1Schema).toBe(ProtocolVoiceModelPackRuntimeV1Schema);
        expect(VoiceModelPackSupportArtifactKindV1Schema)
            .toBe(ProtocolVoiceModelPackSupportArtifactKindV1Schema);
        expect(VoiceModelPackSupportArtifactV1Schema)
            .toBe(ProtocolVoiceModelPackSupportArtifactV1Schema);
        expect(VoiceModelPackTransducerArtifactsV1Schema)
            .toBe(ProtocolVoiceModelPackTransducerArtifactsV1Schema);
        expect(VoiceProviderContributionSchema).toBe(ProtocolVoiceProviderContributionSchema);

        const schemaPairs = [
            [VoiceCredentialSlotIdSchema, ProtocolVoiceCredentialSlotIdSchema],
            [VoiceModelPackContributionV1Schema, ProtocolVoiceModelPackContributionV1Schema],
            [VoiceModelPackDirectoryArtifactV1Schema, ProtocolVoiceModelPackDirectoryArtifactV1Schema],
            [VoiceModelPackExecutionHostV1Schema, ProtocolVoiceModelPackExecutionHostV1Schema],
            [VoiceModelPackFileArtifactV1Schema, ProtocolVoiceModelPackFileArtifactV1Schema],
            [VoiceModelPackKokoroArtifactsV1Schema, ProtocolVoiceModelPackKokoroArtifactsV1Schema],
            [VoiceModelPackLicenseV1Schema, ProtocolVoiceModelPackLicenseV1Schema],
            [VoiceModelPackLocalIdV1Schema, ProtocolVoiceModelPackLocalIdV1Schema],
            [VoiceModelPackManifestV1Schema, ProtocolVoiceModelPackManifestV1Schema],
            [VoiceModelPackRuntimeV1Schema, ProtocolVoiceModelPackRuntimeV1Schema],
            [VoiceModelPackSupportArtifactKindV1Schema, ProtocolVoiceModelPackSupportArtifactKindV1Schema],
            [VoiceModelPackSupportArtifactV1Schema, ProtocolVoiceModelPackSupportArtifactV1Schema],
            [VoiceModelPackTransducerArtifactsV1Schema, ProtocolVoiceModelPackTransducerArtifactsV1Schema],
            [VoiceProviderContributionSchema, ProtocolVoiceProviderContributionSchema],
        ] as const;
        for (const [schema, canonical] of schemaPairs) {
            expect(z.optional(schema).parse(undefined)).toBeUndefined();
            expect(z.array(z.optional(schema)).parse([undefined])).toEqual([undefined]);
            expect(z.array(schema).safeParse([undefined]).success).toBe(false);
            for (const value of ['api_key', null, 17, { type: 'file', path: 'model.bin' }]) {
                const expected = canonical.safeParse(value);
                const actual = schema.safeParse(value);
                expect(actual.success).toBe(expected.success);
                if (actual.success && expected.success) expect(actual.data).toEqual(expected.data);
            }
        }

        expectTypeOf<VoiceAvailabilityPlatform>().toEqualTypeOf<'web' | 'ios' | 'android'>();
        expectTypeOf<VoiceConversationProviderRole>().toEqualTypeOf<
            'conversation_stt' | 'conversation_tts' | 'realtime_conversation' | 'turn_control'
        >();
        expectTypeOf<VoiceCredentialAccessPhase>()
            .toEqualTypeOf<'settings' | 'prepare' | 'connection' | 'speech'>();
        expectTypeOf<VoiceModelPackExecutionHostV1>()
            .toEqualTypeOf<'daemon' | 'native_device'>();
        expectTypeOf<VoiceRealtimeJsonValue>().toEqualTypeOf<ProtocolVoiceRealtimeJsonValue>();
        expectTypeOf<keyof VoiceRealtimeToolCall>()
            .toEqualTypeOf<keyof ProtocolVoiceRealtimeToolCallV1>();
        expectTypeOf<VoiceRealtimeToolCall['arguments']>()
            .toEqualTypeOf<VoiceRealtimeJsonValue>();
        expectTypeOf<keyof VoiceRealtimeToolResult>()
            .toEqualTypeOf<keyof ProtocolVoiceRealtimeToolResultV1>();
        expectTypeOf<VoiceRealtimeToolResult['status']>()
            .toEqualTypeOf<ProtocolVoiceRealtimeToolResultV1['status']>();
        expectTypeOf<VoiceRealtimeToolResult['output']>()
            .toEqualTypeOf<VoiceRealtimeJsonValue | undefined>();
        expectTypeOf<VoiceSpeechInputMimeType>().toEqualTypeOf<
            'audio/wav' | 'audio/mpeg' | 'audio/mp4' | 'audio/webm' | 'audio/ogg'
        >();
        expectTypeOf<VoiceSpeechProviderRole>()
            .toEqualTypeOf<'dictation_stt' | 'conversation_stt' | 'conversation_tts'>();
        expectTypeOf<VoiceTranscriptCanonicalEvent>().toMatchTypeOf<
            ProtocolVoiceTranscriptCanonicalEventV1
        >();
        expectTypeOf<VoiceSchema<VoiceRealtimeJsonValue>>()
            .toEqualTypeOf<z.ZodMiniType<VoiceRealtimeJsonValue>>();

        expectTypeOf<VoiceAccountOperationService>()
            .toEqualTypeOf<CurrentVoiceAccountOperationService>();
        expectTypeOf<IsMutuallyAssignable<
            VoiceCredentialAccess<'prepare'>,
            CurrentVoiceCredentialAccess<'prepare'>
        >>().toEqualTypeOf<true>();
        expectTypeOf<IsMutuallyAssignable<
            Parameters<VoiceProvidersRegistrationApi['register']>[1],
            RealtimeVoiceProviderRuntime | SpeechProviderRuntime
        >>().toEqualTypeOf<true>();
        expectTypeOf<IsMutuallyAssignable<
            VoiceProvidersRegistrationApi,
            CurrentVoiceProvidersRegistrationApi
        >>().toEqualTypeOf<true>();
        expectTypeOf<IsMutuallyAssignable<
            RegisteredVoiceProviderRuntime,
            CurrentRegisteredVoiceProviderRuntime
        >>().toEqualTypeOf<true>();
        expectTypeOf<IsMutuallyAssignable<
            VoiceRawCredentialAccess,
            CurrentVoiceRawCredentialAccess
        >>().toEqualTypeOf<true>();
        expectTypeOf<IsMutuallyAssignable<
            VoiceSettingsActionContext,
            CurrentVoiceSettingsActionContext
        >>().toEqualTypeOf<true>();
    });

    it('leaves Connected Account materialization exclusively on /connected-accounts', () => {
        const program = readSdkProgram();
        const projectionNames = new Set(moduleExportNames(program, 'src/voice/projections.ts'));
        const barrelNames = new Set(moduleExportNames(program, 'src/voice/index.ts'));
        const connectedAccountNames = new Set(
            moduleExportNames(program, 'src/connectedAccounts.ts'),
        );

        expect(projectionNames.has('ConnectedAccountMaterialization')).toBe(false);
        expect(barrelNames.has('ConnectedAccountMaterialization')).toBe(false);
        expect(connectedAccountNames.has('ConnectedAccountMaterialization')).toBe(true);
    }, 120_000);
});
