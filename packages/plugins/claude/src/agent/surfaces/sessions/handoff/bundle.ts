import { access, lstat, mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { PluginError } from '@happier-dev/plugin-sdk';
import { placeArrivingFile, type ArrivingFileContent, type ArrivingFileState } from '@happier-dev/plugin-sdk/fs';
import type {
    ClaudeHandoffExportDiagnosticV1,
    ClaudeHandoffTargetImportDiagnosticV1,
    HandoffExportSessionMetadata,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { resolveClaudeConfigDir, resolveClaudeConfigDirEnvOverlay } from '../../../environment.js';
import { hasClaudeProviderIdentityValue } from '../../../../protocol/providerIdentity.js';
import {
    classifyClaudeTranscriptLookupError,
    inspectClaudeProjectPath,
    inspectClaudeProjectsRoot,
    isSafeClaudeJsonlPathSegment,
    resolveClaudeLogCompanionPath,
    lookupClaudeJsonlSessionFile,
} from '../external/files.js';
import type { ClaudeExternalSessionSource } from '../external/source.js';
import { getClaudeProjectPath, readClaudeRuntimeConfigDir, resolveClaudeProjectId } from './path.js';
import {
    ClaudeSessionBundleSchema,
    isClaudeHandoffSubagentFileName,
    type ClaudeSubagentHandoffFile,
    type ClaudeSessionBundle,
    type ImportedClaudeSessionHandoffBundle,
} from './types.js';

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (!signal?.aborted) return;
    throw signal.reason instanceof Error
        ? signal.reason
        : new Error('Claude handoff operation was cancelled');
}

/**
 * The linked source as this leaf may act on it: a `claudeConfig` source that
 * actually names a config root and/or a project. A source naming neither is
 * indistinguishable from having no source at all, so it stays on the
 * environment-derived path rather than widening the search across every project
 * of the environment root.
 */
function resolveExternalSessionSource(params: Readonly<{
    metadata: HandoffExportSessionMetadata;
}>): ClaudeExternalSessionSource | null {
    const source = params.metadata.externalSessionSource;
    if (source?.kind !== 'claudeConfig') {
        return null;
    }
    const configDir = typeof source.configDir === 'string' ? source.configDir.trim() : '';
    const projectId = typeof source.projectId === 'string' ? source.projectId.trim() : '';
    if (!configDir && !projectId) {
        return null;
    }
    return {
        kind: 'claudeConfig',
        ...(configDir ? { configDir } : {}),
        ...(projectId ? { projectId } : {}),
    };
}

async function fileExists(path: string): Promise<boolean> {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
}

type ClaudeTranscriptExportRefusalCode = ClaudeHandoffExportDiagnosticV1['code'];
type ClaudeTranscriptExportPathKind = ClaudeHandoffExportDiagnosticV1['details']['pathKind'];

const transcriptRefusalMessages: Record<ClaudeTranscriptExportRefusalCode, string> = {
    transcript_missing: 'Claude could not find the handoff transcript in the selected source',
    root_mismatch: 'Claude refused the handoff transcript location',
    permission_denied: 'Claude handoff could not access the transcript source',
    not_directory: 'Claude handoff expected a transcript directory',
    not_regular_file: 'Claude handoff expected a regular transcript file',
    invalid_session_id: 'Invalid vendor session id for Claude handoff',
    lookup_failed: 'Claude handoff could not inspect the transcript source',
    working_directory_missing: 'Missing Claude working directory for handoff export',
};

export class ClaudeTranscriptExportRefusal extends Error {
    constructor(readonly code: ClaudeTranscriptExportRefusalCode, readonly pathKind: ClaudeTranscriptExportPathKind) {
        super(transcriptRefusalMessages[code]);
    }
}

async function resolveReadableTranscriptPath(params: Readonly<{
    metadata: HandoffExportSessionMetadata;
    remoteSessionId: string;
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal;
}>): Promise<string> {
    if (!isSafeClaudeHandoffRemoteSessionId(params.remoteSessionId)) {
        throw new ClaudeTranscriptExportRefusal('invalid_session_id', 'transcript_file');
    }

    // An explicit linked source is EXCLUSIVE custody, not a ranked preference.
    // The session id alone does not identify bytes: the same id can exist under
    // a second Claude config root, so continuing to the environment-derived
    // project after a linked miss lets an unrelated root's same-id transcript be
    // exported as this session's -- while the bundle still describes the linked
    // source. A linked source that cannot produce the transcript is a typed
    // export failure, never a substituted source. The environment-derived path
    // is the authority only when the session carries no linked source at all.
    const linkedSource = resolveExternalSessionSource(params);
    if (linkedSource) {
        const linked = await lookupClaudeJsonlSessionFile({
            source: linkedSource,
            env: params.env,
            remoteSessionId: params.remoteSessionId,
            ...(params.signal ? { signal: params.signal } : {}),
        });
        if ('filePath' in linked) return linked.filePath;
        throw new ClaudeTranscriptExportRefusal(
            linked.code, linked.pathKind === 'claude_projects_dir' ? 'linked_source_root' : linked.pathKind,
        );
    }

    // The runtime records its effective launch root independently of follow admission.
    const runtimeConfigDir = readClaudeRuntimeConfigDir(params.metadata.runtimeDescriptorV1);
    if (!runtimeConfigDir) {
        const fakeTranscriptLog = [
            params.env.HAPPIER_E2E_FAKE_CLAUDE_LOG,
            params.env.HAPPY_E2E_FAKE_CLAUDE_LOG,
        ].find((value) => typeof value === 'string' && value.trim().length > 0);
        if (typeof fakeTranscriptLog === 'string' && (await fileExists(fakeTranscriptLog))) {
            return fakeTranscriptLog;
        }
    }

    const workingDirectory = typeof params.metadata.path === 'string' ? params.metadata.path.trim() : '';
    if (!workingDirectory) {
        throw new ClaudeTranscriptExportRefusal('working_directory_missing', 'session_dir');
    }
    const derived = await lookupClaudeJsonlSessionFile({
        source: {
            kind: 'claudeConfig',
            configDir: runtimeConfigDir ?? resolveClaudeConfigDir(params.env),
            projectId: resolveClaudeProjectId(workingDirectory),
        },
        env: params.env,
        remoteSessionId: params.remoteSessionId,
        ...(params.signal ? { signal: params.signal } : {}),
    });
    if ('filePath' in derived) return derived.filePath;
    throw new ClaudeTranscriptExportRefusal(derived.code, derived.pathKind);
}

function isSafeClaudeHandoffRemoteSessionId(remoteSessionId: string): boolean {
    // This protects the transcript filename boundary only. It is not identity
    // normalization: every accepted byte is still persisted and resumed exactly.
    return hasClaudeProviderIdentityValue(remoteSessionId) && isSafeClaudeJsonlPathSegment(remoteSessionId);
}

function resolveClaudeTranscriptPath(projectDir: string, remoteSessionId: string): string {
    if (!isSafeClaudeHandoffRemoteSessionId(remoteSessionId)) {
        throw new Error(`Invalid remoteSessionId for Claude handoff: ${remoteSessionId}`);
    }
    return join(projectDir, `${remoteSessionId}.jsonl`);
}

export class ClaudeTranscriptImportConflict extends PluginError {
    readonly diagnostic: ClaudeHandoffTargetImportDiagnosticV1;

    constructor(
        code: ClaudeHandoffTargetImportDiagnosticV1['code'],
        pathKind: ClaudeHandoffTargetImportDiagnosticV1['details']['pathKind'],
    ) {
        super({
            code: 'target_identity_conflict',
            message: 'Claude handoff target conflicts with the existing native session',
            retryable: false,
        });
        this.diagnostic = { code, details: { pathKind } };
    }
}

const refusedTranscriptStates: Partial<Record<ArrivingFileState, ClaudeHandoffTargetImportDiagnosticV1['code']>> = {
    absent: 'transcript_identity_changed',
    not_a_file: 'not_regular_file',
    unreadable: 'lookup_failed',
};

/** Import writes only where reading Claude's Sessions would look: the same two owners decide both. */
async function assertExistingClaudeProjectParentsAreSafe(params: Readonly<{
    configDir: string;
    projectDir: string;
    signal?: AbortSignal;
}>): Promise<void> {
    const root = await inspectClaudeProjectsRoot(params);
    const inspected = 'code' in root ? root
        : await inspectClaudeProjectPath({ projectsRoot: root.projectsRoot, projectPath: params.projectDir, signal: params.signal });
    // A folder that does not exist yet is created by the import.
    if ('code' in inspected && inspected.code !== 'transcript_missing') {
        throw new ClaudeTranscriptImportConflict(inspected.code, inspected.pathKind);
    }
}

async function placeClaudeTranscript(params: Readonly<{
    configDir: string;
    projectDir: string;
    transcriptPath: string;
    transcript: ArrivingFileContent;
    signal?: AbortSignal;
}>): Promise<void> {
    throwIfAborted(params.signal);
    await assertExistingClaudeProjectParentsAreSafe(params);
    throwIfAborted(params.signal);
    await mkdir(params.projectDir, { recursive: true });
    throwIfAborted(params.signal);
    await assertExistingClaudeProjectParentsAreSafe(params);
    const state = await placeArrivingFile({
        path: params.transcriptPath,
        content: params.transcript,
        ...(params.signal ? { signal: params.signal } : {}),
    });
    if (state !== 'same') {
        throw new ClaudeTranscriptImportConflict(refusedTranscriptStates[state] ?? 'transcript_content_mismatch', 'transcript_file');
    }
}

async function readSubagentDirectory(path: string): Promise<boolean> {
    const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    if (!entry) return false;
    if (!entry.isDirectory()) throw new ClaudeTranscriptImportConflict('root_mismatch', 'transcript_file');
    return true;
}

async function exportClaudeSubagents(transcriptPath: string, remoteSessionId: string, signal?: AbortSignal): Promise<
    Pick<ClaudeSessionBundle, 'subagentFiles' | 'subagentFilesIncomplete'>
> {
    const companion = resolveClaudeLogCompanionPath(transcriptPath, remoteSessionId);
    const directory = join(companion, 'subagents');
    try {
        if (!await readSubagentDirectory(companion) || !await readSubagentDirectory(directory)) return {};
        const files: ClaudeSubagentHandoffFile[] = [];
        for (const name of await readdir(directory)) {
            throwIfAborted(signal);
            if (!isClaudeHandoffSubagentFileName(name)) continue;
            const filePath = join(directory, name);
            const entry = await lstat(filePath).catch(() => null);
            files.push({
                name,
                contentFile: entry?.isFile()
                    ? { t: 'happier.handoff.file.v1', filePath, offsetBytes: 0, sizeBytes: entry.size, optionalSnapshot: true }
                    : null,
            });
        }
        return files.length ? { subagentFiles: files } : {};
    } catch {
        throwIfAborted(signal);
        return { subagentFilesIncomplete: true };
    }
}

function equalSubagentMetadata(existing: Uint8Array, arriving: Uint8Array): boolean {
    try {
        const previous: unknown = JSON.parse(Buffer.from(existing).toString('utf8'));
        const incoming: unknown = JSON.parse(Buffer.from(arriving).toString('utf8'));
        return previous !== null && typeof previous === 'object' && !Array.isArray(previous)
            && isDeepStrictEqual(previous, incoming);
    } catch {
        return false;
    }
}

async function importClaudeSubagents(
    bundle: ClaudeSessionBundle,
    transcriptPath: string,
    signal?: AbortSignal,
): Promise<boolean> {
    let incomplete = bundle.subagentFilesIncomplete === true;
    if (!bundle.subagentFiles?.length) return incomplete;
    const companion = resolveClaudeLogCompanionPath(transcriptPath, bundle.remoteSessionId);
    const directory = join(companion, 'subagents');
    try {
        for (const path of [companion, directory]) {
            throwIfAborted(signal);
            if (!await readSubagentDirectory(path)) {
                await mkdir(path, { recursive: true });
                await readSubagentDirectory(path);
            }
        }
    } catch {
        throwIfAborted(signal);
        return true;
    }

    for (const { name, contentFile } of bundle.subagentFiles) {
        throwIfAborted(signal);
        if (!contentFile) {
            incomplete = true;
            continue;
        }
        try {
            const state = await placeArrivingFile({
                path: join(directory, name),
                content: contentFile,
                signal,
                // Claude can reorder the metadata keys when it resumes the same child.
                ...(name.endsWith('.meta.json') ? { equalContent: equalSubagentMetadata } : {}),
            });
            if (state !== 'same') incomplete = true;
        } catch {
            throwIfAborted(signal);
            incomplete = true;
        }
    }
    return incomplete;
}

export async function exportClaudeSessionBundle(params: Readonly<{
    metadata: HandoffExportSessionMetadata;
    remoteSessionId: string;
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal;
}>): Promise<ClaudeSessionBundle> {
    throwIfAborted(params.signal);
    const transcriptPath = await resolveReadableTranscriptPath(params);
    throwIfAborted(params.signal);
    const transcriptStats = await stat(transcriptPath).catch((error: unknown) => {
        throwIfAborted(params.signal);
        const { code, pathKind } = classifyClaudeTranscriptLookupError(error, 'transcript_file');
        throw new ClaudeTranscriptExportRefusal(code, pathKind);
    });
    throwIfAborted(params.signal);
    const subagents = await exportClaudeSubagents(transcriptPath, params.remoteSessionId, params.signal);
    return {
        ...subagents,
        agentId: 'claude',
        remoteSessionId: params.remoteSessionId,
        transcriptFile: {
            t: 'happier.handoff.file.v1',
            filePath: transcriptPath,
            offsetBytes: 0,
            sizeBytes: transcriptStats.size,
        },
    };
}

export async function importClaudeSessionBundle(params: Readonly<{
    bundle: unknown;
    targetPath: string;
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal;
}>): Promise<ImportedClaudeSessionHandoffBundle> {
    throwIfAborted(params.signal);
    const bundle = ClaudeSessionBundleSchema.parse(params.bundle);
    const resolvedClaudeConfigDir = resolveClaudeConfigDir(params.env);
    const projectId = resolveClaudeProjectId(params.targetPath);
    const projectDir = getClaudeProjectPath(params.targetPath, resolvedClaudeConfigDir);
    const transcriptPath = resolveClaudeTranscriptPath(projectDir, bundle.remoteSessionId);

    const transcript = bundle.transcriptFile ?? Buffer.from(bundle.transcriptBase64 ?? '', 'base64');
    await placeClaudeTranscript({
        configDir: resolvedClaudeConfigDir,
        projectDir,
        transcriptPath,
        transcript,
        signal: params.signal,
    });
    const subagentsIncomplete = await importClaudeSubagents(bundle, transcriptPath, params.signal);
    throwIfAborted(params.signal);

    return {
        providerSessionId: bundle.remoteSessionId,
        ...(subagentsIncomplete ? { warning: {
            code: 'native_subagent_files_incomplete',
            message: 'Some of this conversation’s Claude subagent files could not be moved.',
        } } : {}),
        directSource: {
            kind: 'claudeConfig',
            configDir: resolvedClaudeConfigDir,
            projectId,
        },
        launch: {
            directory: params.targetPath,
            environmentVariables: resolveClaudeConfigDirEnvOverlay(params.env),
        },
    };
}
