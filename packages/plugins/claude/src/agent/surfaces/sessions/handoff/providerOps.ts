import type {
    AgentRuntimeHandoffSurface,
    AgentTerminalSessionStateUpdate,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { canonicalizePathSync } from '@happier-dev/plugin-sdk/fs';

import {
    ClaudeTranscriptExportRefusal,
    ClaudeTranscriptImportConflict,
    exportClaudeSessionBundle,
    importClaudeSessionBundle,
} from './bundle.js';
import { ClaudeSessionBundleSchema } from './types.js';
import { readClaudeRuntimeConfigDir, resolveClaudeProjectId } from './path.js';
import { readClaudeProviderIdentityValue } from '../../../../protocol/providerIdentity.js';
import { resolveClaudeJsonlSessionFile } from '../external/files.js';
import { resolveClaudeConfigDir, resolveClaudeConfigDirEnvOverlay } from '../../../environment.js';

/** Canonicalizes the Happier-owned directory facts below; never a vendor id. */
function readNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export const claudeHandoffSurface = {
    resolveNativeTranscriptPathCandidate: async ({ identity, runtimeDescriptorV1 }, context) => {
        const remoteSessionId = readClaudeProviderIdentityValue(identity.vendorResumeId);
        const configDir = readClaudeRuntimeConfigDir(runtimeDescriptorV1);
        if (!remoteSessionId || !configDir) return null;
        const file = await resolveClaudeJsonlSessionFile({
            source: { kind: 'claudeConfig', configDir }, env: process.env, remoteSessionId,
            signal: context.signal,
        });
        return file ? { path: file.filePath, containmentRoot: configDir } : null;
    },

    evaluateAvailability: ({ sessionId }) => readClaudeProviderIdentityValue(sessionId)
        ? { available: true as const }
        : { available: false as const, reasonCode: 'missing_metadata' as const },
    buildRuntimeLocalMetadata: ({ identity, runtimeDescriptorV1 }) => {
        if (
            identity.transcriptStorage !== 'direct'
            || runtimeDescriptorV1.agentId !== 'claude'
        ) return null;
        const configDir = readClaudeRuntimeConfigDir(runtimeDescriptorV1);
        const workingDirectory = readNonEmptyString(identity.workingDirectory);
        if (!configDir && !workingDirectory) return null;
        return {
            externalSessionSource: {
                kind: 'claudeConfig',
                ...(configDir ? { configDir } : {}),
                ...(workingDirectory
                    ? { projectId: resolveClaudeProjectId(workingDirectory) }
                    : {}),
            },
        };
    },
    resolveExistingState: async (params, context) => {
        context.signal.throwIfAborted();
        const providerSessionId = readClaudeProviderIdentityValue(params.sessionId);
        if (!providerSessionId) {
            return { ok: false, code: 'existing_session_state_unavailable', message: 'Claude session state is not available on the target' };
        }
        const env = params.environmentVariables ?? process.env;
        const configDir = canonicalizePathSync(resolveClaudeConfigDir(env));
        const file = await resolveClaudeJsonlSessionFile({
            source: { kind: 'claudeConfig', configDir },
            env,
            remoteSessionId: providerSessionId,
            signal: context.signal,
        });
        context.signal.throwIfAborted();
        if (!file) {
            return { ok: false, code: 'existing_session_state_unavailable', message: 'Claude session state is not available on the target' };
        }
        return {
            ok: true,
            value: {
                providerSessionId,
                source: { kind: 'claudeConfig', configDir, projectId: file.projectId },
                launch: {
                    directory: params.targetDirectory,
                    environmentVariables: resolveClaudeConfigDirEnvOverlay(env),
                    sessionStateUpdates: [{ fieldId: 'identity.providerSessionId', value: providerSessionId }],
                },
            },
        };
    },
    exportBundle: async (params, context) => {
        // The bundle records this id and the successor resumes it; rewriting the
        // bytes exports a sibling transcript under an id Claude never minted.
        const remoteSessionId = readClaudeProviderIdentityValue(params.sessionId);
        if (!remoteSessionId) {
            return { ok: false, code: 'bundle_invalid', message: 'Claude handoff export requires a vendor session id' };
        }
        try {
            const bundle = await exportClaudeSessionBundle({
                metadata: params.metadata,
                remoteSessionId,
                env: params.environmentVariables ?? process.env,
                signal: context.signal,
            });
            return { ok: true, value: { bundle } };
        } catch (error) {
            return {
                ok: false,
                code: 'handoff_failed',
                message: error instanceof Error ? error.message : 'Claude handoff export failed',
                ...(error instanceof ClaudeTranscriptExportRefusal ? {
                    diagnostics: [{ code: error.code, details: { pathKind: error.pathKind } }],
                } : {}),
            };
        }
    },
    importBundle: async (params, context) => {
        const parsedBundle = ClaudeSessionBundleSchema.safeParse(params.bundle);
        if (!parsedBundle.success) {
            return { ok: false, code: 'bundle_invalid', message: 'Invalid Claude session handoff bundle' };
        }
        try {
            const imported = await importClaudeSessionBundle({
                bundle: parsedBundle.data,
                targetPath: params.targetDirectory,
                env: params.environmentVariables ?? process.env,
                signal: context.signal,
            });
            const sessionStateUpdates: AgentTerminalSessionStateUpdate[] = [
                {
                    fieldId: 'identity.providerSessionId',
                    value: imported.providerSessionId,
                },
            ];
            return {
                ok: true,
                value: {
                    providerSessionId: imported.providerSessionId,
                    source: imported.directSource,
                    ...(imported.warning ? { warning: imported.warning } : {}),
                    launch: {
                        ...imported.launch,
                        sessionStateUpdates,
                    },
                },
            };
        } catch (error) {
            if (error instanceof ClaudeTranscriptImportConflict) {
                return {
                    ok: false,
                    code: 'target_identity_conflict',
                    message: error.message,
                    retryable: error.retryable,
                    diagnostics: [error.diagnostic],
                };
            }
            return {
                ok: false,
                code: 'target_import_failed',
                message: error instanceof Error ? error.message : 'Claude handoff import failed',
            };
        }
    },
} satisfies AgentRuntimeHandoffSurface;
