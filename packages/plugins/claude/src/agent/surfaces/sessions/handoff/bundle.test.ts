import { existsSync, readdirSync } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AgentRuntimeHandoffSurface } from '@happier-dev/plugin-sdk/agents/runtime';
import { ClaudeHandoffTargetImportDiagnosticV1Schema } from '@happier-dev/protocol/sessions/control/handoff/handoffStatus';

import { exportClaudeSessionBundle, importClaudeSessionBundle } from './bundle.js';
import { getClaudeProjectPath, resolveClaudeProjectId } from './path.js';
import { claudeHandoffSurface } from './providerOps.js';
import { validateClaudeExternalSessionSource } from '../external/source.js';

const fsBoundary = vi.hoisted(() => ({ path: '', code: 'EACCES' }));
vi.mock('node:fs/promises', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...fs,
        lstat: (path: Parameters<typeof fs.lstat>[0], options?: Parameters<typeof fs.lstat>[1]) => {
            if (path === fsBoundary.path) {
                throw Object.assign(new Error(`${fsBoundary.code}: ${path}`), { code: fsBoundary.code });
            }
            return fs.lstat(path, options);
        },
    };
});

function handoffContext(): import('@happier-dev/plugin-sdk').PluginInvocationContext {
    return { signal: new AbortController().signal } as import('@happier-dev/plugin-sdk').PluginInvocationContext;
}

async function readExportedClaudeTranscript(
    bundle: Awaited<ReturnType<typeof exportClaudeSessionBundle>>,
): Promise<string> {
    if (!bundle.transcriptFile) throw new Error('Expected a file-backed Claude handoff export');
    return await readFile(bundle.transcriptFile.filePath, 'utf8');
}

describe('Claude handoff bundle leaf', () => {
    afterEach(() => {
        fsBoundary.path = '';
        vi.unstubAllEnvs();
    });

    it.each([
        { fixture: 'missing transcript', linked: true, code: 'transcript_missing', pathKind: 'transcript_file' },
        { fixture: 'missing project', linked: false, code: 'transcript_missing', pathKind: 'session_dir' },
        { fixture: 'missing root', linked: false, code: 'transcript_missing', pathKind: 'claude_projects_dir' },
        { fixture: 'missing root', linked: true, code: 'transcript_missing', pathKind: 'linked_source_root' },
        { fixture: 'denied lookup', linked: false, code: 'permission_denied', pathKind: 'transcript_file' },
        { fixture: 'failed I/O', linked: false, code: 'lookup_failed', pathKind: 'transcript_file' },
        { fixture: 'non-directory project', linked: true, code: 'not_directory', pathKind: 'session_dir' },
        { fixture: 'non-regular transcript', linked: true, code: 'not_regular_file', pathKind: 'transcript_file' },
        { fixture: 'missing working directory', linked: false, code: 'working_directory_missing', pathKind: 'session_dir' },
    ])('reports $fixture at $pathKind through the Claude export surface', async ({ fixture, linked, code, pathKind }) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-export-refusal-'));
        try {
            const configDir = join(await realpath(root), '.claude');
            const workspace = join(root, 'workspace');
            const projectId = resolveClaudeProjectId(workspace);
            const projectDir = join(configDir, 'projects', projectId);
            const transcriptPath = join(projectDir, 'private-session.jsonl');
            if (fixture !== 'missing root') {
                const projectsDir = join(configDir, 'projects');
                await mkdir(fixture === 'missing project' || fixture === 'non-directory project' ? projectsDir : projectDir, { recursive: true });
            }
            if (fixture === 'denied lookup' || fixture === 'failed I/O') {
                await writeFile(transcriptPath, '{}\n');
                fsBoundary.path = transcriptPath;
                fsBoundary.code = fixture === 'denied lookup' ? 'EACCES' : 'EIO';
            }
            if (fixture === 'non-directory project') await writeFile(projectDir, '');
            if (fixture === 'non-regular transcript') await mkdir(transcriptPath);
            vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
            const result = await claudeHandoffSurface.exportBundle({
                sessionId: 'private-session',
                metadata: {
                    ...(fixture === 'missing working directory' ? {} : { path: workspace }),
                    ...(linked ? { externalSessionSource: { kind: 'claudeConfig', configDir, projectId } } : {}),
                },
                directory: root,
            }, handoffContext());

            expect(result).toMatchObject({ ok: false, code: 'handoff_failed', diagnostics: [{ code, details: { pathKind } }] });
            expect(JSON.stringify(result)).not.toContain(configDir);
            expect(JSON.stringify(result)).not.toContain('private-session');
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('moves only native subagent files for this conversation and brings appended messages back', async ({ onTestFinished }) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-child-handoff-'));
        onTestFinished(() => rm(root, { recursive: true, force: true }));
        const workspace = join(root, 'workspace');
        const remoteSessionId = 'private-session';
        const sourceEnv = { CLAUDE_CONFIG_DIR: join(root, 'source') };
        const targetEnv = { CLAUDE_CONFIG_DIR: join(root, 'target') };
        const sourceProject = getClaudeProjectPath(workspace, sourceEnv.CLAUDE_CONFIG_DIR);
        const targetProject = getClaudeProjectPath(workspace, targetEnv.CLAUDE_CONFIG_DIR);
        const source = join(sourceProject, remoteSessionId, 'subagents');
        const target = join(targetProject, remoteSessionId, 'subagents');
        await mkdir(source, { recursive: true });
        await mkdir(join(sourceProject, 'other-session', 'subagents'), { recursive: true });
        await writeFile(join(sourceProject, `${remoteSessionId}.jsonl`), '{"type":"user"}\n');
        await writeFile(join(source, 'agent-a8bf.jsonl'), '{"type":"assistant"}\n');
        await writeFile(join(source, 'agent-a8bf.meta.json'), '{"agentType":"general-purpose","finished":true}');
        await writeFile(join(source, 'attachment.jsonl'), 'keep on the source');
        await writeFile(join(sourceProject, 'other-session', 'subagents', 'agent-f00.jsonl'), 'foreign');
        await symlink(join(sourceProject, 'other-session', 'subagents', 'agent-f00.jsonl'), join(source, 'agent-f00.jsonl'));

        const exported = await exportClaudeSessionBundle({ metadata: { path: workspace }, remoteSessionId, env: sourceEnv });
        const imported = await importClaudeSessionBundle({ bundle: exported, targetPath: workspace, env: targetEnv });
        expect(imported).toMatchObject({ providerSessionId: remoteSessionId, warning: { code: 'native_subagent_files_incomplete' } });
        expect((await readdir(target)).sort()).toEqual(['agent-a8bf.jsonl', 'agent-a8bf.meta.json']);
        expect(await readFile(join(target, 'agent-a8bf.meta.json'), 'utf8')).toBe('{"agentType":"general-purpose","finished":true}');
        expect(existsSync(join(targetProject, 'other-session'))).toBe(false);

        const grown = '{"type":"assistant"}\n{"type":"user"}\n';
        await writeFile(join(target, 'agent-a8bf.jsonl'), grown);
        // Claude may reorder keys when it writes the metadata after resuming the child.
        await writeFile(join(target, 'agent-a8bf.meta.json'), '{"finished":true,"agentType":"general-purpose"}');
        const returning = await exportClaudeSessionBundle({ metadata: { path: workspace }, remoteSessionId, env: targetEnv });
        const returned = await importClaudeSessionBundle({ bundle: returning, targetPath: workspace, env: sourceEnv });
        expect(returned.warning).toBeUndefined();
        expect(await readFile(join(source, 'agent-a8bf.jsonl'), 'utf8')).toBe(grown);
        expect(await readFile(join(source, 'agent-a8bf.meta.json'), 'utf8'))
            .toBe('{"agentType":"general-purpose","finished":true}');
    });

    it.each(['transcript', 'metadata'] as const)('warns about a conflicting child %s and moves the remaining files', async (kind) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-child-conflict-'));
        onTestFinished(() => rm(root, { recursive: true, force: true }));
        const workspace = join(root, 'workspace');
        const remoteSessionId = 'private-session';
        const sourceEnv = { CLAUDE_CONFIG_DIR: join(root, 'source') };
        const targetEnv = { CLAUDE_CONFIG_DIR: join(root, 'target') };
        const sourceProject = getClaudeProjectPath(workspace, sourceEnv.CLAUDE_CONFIG_DIR);
        const targetProject = getClaudeProjectPath(workspace, targetEnv.CLAUDE_CONFIG_DIR);
        const source = join(sourceProject, remoteSessionId, 'subagents');
        const target = join(targetProject, remoteSessionId, 'subagents');
        const leadTranscript = '{"type":"user"}\n';
        const transcriptName = 'agent-a8bf.jsonl';
        const metadataName = 'agent-a8bf.meta.json';
        const conflictName = kind === 'transcript' ? transcriptName : metadataName;
        const existing = kind === 'transcript' ? '{"type":"user","content":"elsewhere"}\n' : '{"finished":false}';
        await mkdir(source, { recursive: true });
        await mkdir(target, { recursive: true });
        await writeFile(join(sourceProject, `${remoteSessionId}.jsonl`), leadTranscript);
        await writeFile(join(source, transcriptName), '{"type":"assistant"}\n');
        await writeFile(join(source, metadataName), '{"finished":true}');
        await writeFile(join(source, 'agent-b914.jsonl'), '{"type":"assistant","content":"other child"}\n');
        await writeFile(join(target, conflictName), existing);

        const bundle = await exportClaudeSessionBundle({ metadata: { path: workspace }, remoteSessionId, env: sourceEnv });
        const imported = await importClaudeSessionBundle({ bundle, targetPath: workspace, env: targetEnv });
        expect(imported).toMatchObject({ providerSessionId: remoteSessionId, warning: { code: 'native_subagent_files_incomplete' } });
        expect(await readFile(join(targetProject, `${remoteSessionId}.jsonl`), 'utf8')).toBe(leadTranscript);
        expect(await readFile(join(target, conflictName), 'utf8')).toBe(existing);
        const remainingName = kind === 'transcript' ? metadataName : transcriptName;
        expect(await readFile(join(target, remainingName), 'utf8')).toBe(await readFile(join(source, remainingName), 'utf8'));
        expect(await readFile(join(target, 'agent-b914.jsonl'), 'utf8')).toBe('{"type":"assistant","content":"other child"}\n');
    });

    it.each(['symbolic link', 'file'] as const)('warns when the target subagents folder is a %s and still moves the lead transcript', async (kind) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-child-folder-'));
        onTestFinished(() => rm(root, { recursive: true, force: true }));
        const workspace = join(root, 'workspace');
        const remoteSessionId = 'private-session';
        const sourceEnv = { CLAUDE_CONFIG_DIR: join(root, 'source') };
        const targetEnv = { CLAUDE_CONFIG_DIR: join(root, 'target') };
        const sourceProject = getClaudeProjectPath(workspace, sourceEnv.CLAUDE_CONFIG_DIR);
        const targetProject = getClaudeProjectPath(workspace, targetEnv.CLAUDE_CONFIG_DIR);
        const source = join(sourceProject, remoteSessionId, 'subagents');
        const target = join(targetProject, remoteSessionId, 'subagents');
        const foreign = join(root, 'foreign');
        const leadTranscript = '{"type":"user"}\n';
        await mkdir(source, { recursive: true });
        await mkdir(join(targetProject, remoteSessionId), { recursive: true });
        await writeFile(join(sourceProject, `${remoteSessionId}.jsonl`), leadTranscript);
        await writeFile(join(source, 'agent-a8bf.jsonl'), '{"type":"assistant"}\n');
        if (kind === 'symbolic link') {
            await mkdir(foreign);
            await symlink(foreign, target, 'junction');
        } else {
            await writeFile(target, 'foreign file');
        }

        const bundle = await exportClaudeSessionBundle({ metadata: { path: workspace }, remoteSessionId, env: sourceEnv });
        const imported = await importClaudeSessionBundle({ bundle, targetPath: workspace, env: targetEnv });
        expect(imported).toMatchObject({ providerSessionId: remoteSessionId, warning: { code: 'native_subagent_files_incomplete' } });
        expect(await readFile(join(targetProject, `${remoteSessionId}.jsonl`), 'utf8')).toBe(leadTranscript);
        if (kind === 'symbolic link') {
            expect((await lstat(target)).isSymbolicLink()).toBe(true);
            expect(await readdir(foreign)).toEqual([]);
        } else {
            expect(await readFile(target, 'utf8')).toBe('foreign file');
        }
    });

    it('derives project paths from the Happier config root when it is the only override', () => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', '');
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/tmp/claude-happier-only');

        expect(getClaudeProjectPath('/tmp/workspace')).toBe(join(
            '/tmp/claude-happier-only',
            'projects',
            resolveClaudeProjectId('/tmp/workspace'),
        ));
    });

    it('projects a direct Claude source from bounded identity and its canonical descriptor only', async () => {
        const result = await claudeHandoffSurface.buildRuntimeLocalMetadata?.({
            identity: {
                machineId: 'machine-1',
                workingDirectory: '/repo/project',
                transcriptStorage: 'direct',
                vendorResumeId: 'claude-session-1',
            },
            runtimeDescriptorV1: {
                v: 1,
                agentId: 'claude',
                agent: {
                    configDir: '/tmp/native-claude',
                },
            },
        });

        expect(result).toEqual({
            externalSessionSource: {
                kind: 'claudeConfig',
                configDir: '/tmp/native-claude',
                projectId: '-repo-project',
            },
        });
    });

    it.each([
        {
            name: 'persisted transcript storage',
            identity: {
                machineId: 'machine-1',
                workingDirectory: '/repo/project',
                transcriptStorage: 'persisted' as const,
                vendorResumeId: 'claude-session-1',
            },
            runtimeDescriptorV1: {
                v: 1 as const,
                agentId: 'claude',
                agent: { configDir: '/tmp/native-claude' },
            },
        },
        {
            name: 'a descriptor for another Agent',
            identity: {
                machineId: 'machine-1',
                workingDirectory: '/repo/project',
                transcriptStorage: 'direct' as const,
                vendorResumeId: 'claude-session-1',
            },
            runtimeDescriptorV1: {
                v: 1 as const,
                agentId: 'codex',
                agent: { configDir: '/tmp/native-claude' },
            },
        },
    ])('does not project a source for $name', ({ identity, runtimeDescriptorV1 }) => {
        expect(claudeHandoffSurface.buildRuntimeLocalMetadata?.({
            identity,
            runtimeDescriptorV1,
        })).toBeNull();
    });

    it('exports the exact host-admitted Session id instead of a stale generic metadata id', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-handoff-provider-export-id-'));
        const workspace = join(root, 'workspace');
        const configDir = join(root, '.claude');
        const projectId = resolveClaudeProjectId(workspace);
        const transcriptPath = join(configDir, 'projects', projectId, 'current-session.jsonl');
        await mkdir(join(configDir, 'projects', projectId), { recursive: true });
        await writeFile(transcriptPath, '{"type":"assistant","text":"current"}\n', 'utf8');
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

        const metadata = { path: workspace, providerSessionId: 'stale-other-agent-session' };
        const result = await claudeHandoffSurface.exportBundle({
            sessionId: 'current-session',
            metadata,
            directory: '/active-server',
        }, handoffContext());

        expect(result).toMatchObject({
            ok: true,
            value: {
                bundle: {
                    agentId: 'claude',
                    remoteSessionId: 'current-session',
                },
            },
        });
    });

    it('exports from the linked external-session source before stale transcript metadata', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-export-'));
        const staleTranscriptPath = join(root, 'stale.jsonl');
        const configDir = join(root, '.claude');
        const liveTranscriptPath = join(configDir, 'projects', 'project-live', 'session-1.jsonl');
        await mkdir(join(configDir, 'projects', 'project-live'), { recursive: true });
        await writeFile(staleTranscriptPath, '{"type":"assistant","text":"stale"}\n', 'utf8');
        await writeFile(liveTranscriptPath, '{"type":"assistant","text":"live"}\n', 'utf8');

        const metadata = {
            path: join(root, 'workspace'),
            claudeTranscriptPath: staleTranscriptPath,
            externalSessionSource: { kind: 'claudeConfig' as const, configDir, projectId: 'project-live' },
        };
        const bundle = await exportClaudeSessionBundle({
            metadata,
            remoteSessionId: 'session-1',
            env: {},
        });

        expect(bundle).toMatchObject({
            agentId: 'claude',
            remoteSessionId: 'session-1',
        });
        await expect(readExportedClaudeTranscript(bundle)).resolves.toBe('{"type":"assistant","text":"live"}\n');
    });

    it.each(['linked source', 'derived path'] as const)(
        'rejects a transcript-name symlink outside the Claude projects root for the %s export',
        async (sourceKind) => {
            const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-export-symlink-'));
            const workspace = join(root, 'workspace');
            const configDir = join(root, '.claude');
            const projectId = sourceKind === 'linked source'
                ? 'project-linked'
                : resolveClaudeProjectId(workspace);
            const remoteSessionId = 'session-symlink';
            const transcriptPath = join(configDir, 'projects', projectId, `${remoteSessionId}.jsonl`);
            const sentinelPath = join(root, 'outside-sentinel.jsonl');
            const sentinel = '{"type":"assistant","text":"outside-sentinel"}\n';
            await mkdir(join(configDir, 'projects', projectId), { recursive: true });
            await writeFile(sentinelPath, sentinel, 'utf8');
            await symlink(sentinelPath, transcriptPath, 'file');

            vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
            await expect(claudeHandoffSurface.exportBundle({
                metadata: {
                    path: workspace,
                    ...(sourceKind === 'linked source'
                        ? {
                            externalSessionSource: {
                                kind: 'claudeConfig' as const,
                                configDir,
                                projectId,
                            },
                        }
                        : {}),
                },
                sessionId: remoteSessionId,
                directory: root,
            }, handoffContext())).resolves.toMatchObject({
                ok: false,
                code: 'handoff_failed',
                diagnostics: [{ code: 'root_mismatch', details: { pathKind: 'transcript_file' } }],
            });
        },
    );

    it('does not read raw owner metadata when selecting a transcript source', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-compat-'));
        const workspace = join(root, 'workspace');
        const configDir = join(root, '.claude');
        const linkedProjectId = 'project-linked';
        const fallbackProjectId = resolveClaudeProjectId(workspace);
        await mkdir(join(configDir, 'projects', linkedProjectId), { recursive: true });
        await mkdir(join(configDir, 'projects', fallbackProjectId), { recursive: true });
        await writeFile(
            join(configDir, 'projects', linkedProjectId, 'session-owner-private.jsonl'),
            '{"type":"assistant","text":"owner-private"}\n',
            'utf8',
        );
        await writeFile(
            join(configDir, 'projects', fallbackProjectId, 'session-owner-private.jsonl'),
            '{"type":"assistant","text":"fallback-public"}\n',
            'utf8',
        );

        const rawOwnerMetadata = {
            path: workspace,
            externalSessionV1: {
                v: 1,
                agentId: 'claude',
                machineId: 'machine-1',
                remoteSessionId: 'session-owner-private',
                source: { kind: 'claudeConfig', configDir, projectId: linkedProjectId },
            },
        };
        const bundle = await exportClaudeSessionBundle({
            metadata: rawOwnerMetadata,
            remoteSessionId: 'session-owner-private',
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        });
        await expect(readExportedClaudeTranscript(bundle)).resolves.toContain('fallback-public');
    });

    it('derives the transcript from the working directory instead of public transcript-path metadata', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-derived-'));
        const workspace = join(root, 'workspace');
        const configDir = join(root, '.claude');
        const projectId = resolveClaudeProjectId(workspace);
        const derivedTranscriptPath = join(configDir, 'projects', projectId, 'session-derived.jsonl');
        const staleTranscriptPath = join(root, 'stale.jsonl');
        await mkdir(join(configDir, 'projects', projectId), { recursive: true });
        await writeFile(derivedTranscriptPath, '{"type":"assistant","text":"derived"}\n', 'utf8');
        await writeFile(staleTranscriptPath, '{"type":"assistant","text":"stale"}\n', 'utf8');

        const metadata = { path: workspace, claudeTranscriptPath: staleTranscriptPath };
        const bundle = await exportClaudeSessionBundle({
            metadata,
            remoteSessionId: 'session-derived',
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        });

        await expect(readExportedClaudeTranscript(bundle)).resolves.toBe('{"type":"assistant","text":"derived"}\n');
    });

    it('imports into the Claude project path and returns direct external-session source metadata', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-import-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        await mkdir(targetPath, { recursive: true });

        const result = await importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-2',
                transcriptBase64: Buffer.from('{"type":"assistant","text":"imported"}\n', 'utf8').toString('base64'),
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        });

        const projectId = resolveClaudeProjectId(targetPath);
        expect(result.directSource).toEqual({
            kind: 'claudeConfig',
            configDir,
            projectId,
        });
        expect(result).toMatchObject({
            providerSessionId: 'session-2',
            launch: {
            directory: targetPath,
                environmentVariables: { CLAUDE_CONFIG_DIR: configDir },
            },
        });
        expect(result).not.toHaveProperty('resume');

        await expect(readFile(join(configDir, 'projects', projectId, 'session-2.jsonl'), 'utf8')).resolves.toBe(
            '{"type":"assistant","text":"imported"}\n',
        );
    });

    it('streams a large file-backed transcript into the target Claude project', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-import-file-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const sourcePath = join(root, 'transcript-source.jsonl');
        const transcript = Buffer.from(
            JSON.stringify({ type: 'assistant', text: 'x'.repeat(5 * 1024 * 1024) }) + '\n',
            'utf8',
        );
        await writeFile(sourcePath, transcript);

        await importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-file-large',
                transcriptFile: {
                    t: 'happier.handoff.file.v1',
                    filePath: sourcePath,
                    offsetBytes: 0,
                    sizeBytes: transcript.length,
                },
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        });

        const projectId = resolveClaudeProjectId(targetPath);
        const importedTranscript = await readFile(join(
            configDir,
            'projects',
            projectId,
            'session-file-large.jsonl',
        ));
        expect(importedTranscript.equals(transcript)).toBe(true);
    });

    it('persists a direct source that the external-session reader accepts when both config vars differ', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-config-precedence-'));
        const targetPath = join(root, 'workspace');
        const claudeConfigDir = join(root, '.claude-explicit');
        const happierConfigDir = join(root, '.claude-happier');
        const env = {
            CLAUDE_CONFIG_DIR: claudeConfigDir,
            HAPPIER_CLAUDE_CONFIG_DIR: happierConfigDir,
        };
        await mkdir(targetPath, { recursive: true });

        const imported = await importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-config-precedence',
                transcriptBase64: Buffer.from('{"type":"assistant","text":"imported"}\n', 'utf8').toString('base64'),
            },
            targetPath,
            env,
        });

        expect(imported.directSource.configDir).toBe(claudeConfigDir);
        const validation = validateClaudeExternalSessionSource({
            source: imported.directSource,
            env,
        });
        expect(validation.ok).toBe(true);
        if (!validation.ok) throw new Error(validation.error);
        await expect(realpath(validation.source.configDir!)).resolves.toBe(
            await realpath(claudeConfigDir),
        );
    });

    it('imports into an empty Claude config root and returns the public launch hints', async ({ onTestFinished }) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-adapter-'));
        onTestFinished(() => rm(root, { recursive: true, force: true }));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        await Promise.all([mkdir(targetPath), mkdir(configDir)]);
        vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
        const transcript = '{"type":"assistant","text":"imported"}\n';
        const projectId = resolveClaudeProjectId(targetPath);

        const result = await claudeHandoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-adapter',
                transcriptBase64: Buffer.from(transcript, 'utf8').toString('base64'),
            },
            targetDirectory: targetPath,
        }, handoffContext());

        expect(result).toEqual({
            ok: true,
            value: {
                providerSessionId: 'session-adapter',
                source: {
                    kind: 'claudeConfig',
                    configDir,
                    projectId,
                },
                launch: {
                    directory: targetPath,
                    environmentVariables: { CLAUDE_CONFIG_DIR: configDir },
                    sessionStateUpdates: [{
                        fieldId: 'identity.providerSessionId',
                        value: 'session-adapter',
                    }],
                },
            },
        });
        await expect(readFile(join(configDir, 'projects', projectId, 'session-adapter.jsonl'), 'utf8'))
            .resolves.toBe(transcript);
    });

    it('preserves a regular file at the Claude projects path and returns a typed conflict', async ({ onTestFinished }) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-projects-file-'));
        onTestFinished(() => rm(root, { recursive: true, force: true }));
        const configDir = join(root, '.claude-target');
        const projectsPath = join(configDir, 'projects');
        await mkdir(configDir);
        await writeFile(projectsPath, 'preserve', 'utf8');
        vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);

        const result = await claudeHandoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-projects-file',
                transcriptBase64: Buffer.from('{}\n', 'utf8').toString('base64'),
            },
            targetDirectory: root,
        }, handoffContext());

        expect(result).toMatchObject({
            ok: false,
            code: 'target_identity_conflict',
            retryable: false,
            diagnostics: [{ code: 'not_directory', details: { pathKind: 'claude_projects_dir' } }],
        });
        await expect(readFile(projectsPath, 'utf8')).resolves.toBe('preserve');
    });

    it('preserves nonblank vendor session ids exactly while rejecting unsafe or absent identities', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-exact-import-id-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const exactProviderSessionId = '  padded-session\n  ';
        const strippedSiblingSessionId = 'padded-session';
        await mkdir(targetPath, { recursive: true });
        const projectId = resolveClaudeProjectId(targetPath);
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

        const exactResult = await claudeHandoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: exactProviderSessionId,
                transcriptBase64: Buffer.from('{"identity":"exact"}\n', 'utf8').toString('base64'),
            },
            targetDirectory: targetPath,
        }, handoffContext());
        expect(exactResult).toMatchObject({
            ok: true,
            value: {
                providerSessionId: exactProviderSessionId,
                launch: {
                    sessionStateUpdates: [{
                        fieldId: 'identity.providerSessionId',
                        value: exactProviderSessionId,
                    }],
                },
            },
        });

        const siblingResult = await claudeHandoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: strippedSiblingSessionId,
                transcriptBase64: Buffer.from('{"identity":"sibling"}\n', 'utf8').toString('base64'),
            },
            targetDirectory: targetPath,
        }, handoffContext());
        expect(siblingResult).toMatchObject({
            ok: true,
            value: { providerSessionId: strippedSiblingSessionId },
        });
        await expect(readFile(
            join(configDir, 'projects', projectId, `${exactProviderSessionId}.jsonl`),
            'utf8',
        )).resolves.toBe('{"identity":"exact"}\n');
        await expect(readFile(
            join(configDir, 'projects', projectId, `${strippedSiblingSessionId}.jsonl`),
            'utf8',
        )).resolves.toBe('{"identity":"sibling"}\n');

        const blankResult = await claudeHandoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: '  \n ',
                transcriptBase64: Buffer.from('{}\n', 'utf8').toString('base64'),
            },
            targetDirectory: targetPath,
        }, handoffContext());
        expect(blankResult).toMatchObject({ ok: false, code: 'bundle_invalid' });

        for (const unsafeProviderSessionId of ['slash/session', 'backslash\\session']) {
            const unsafeResult = await claudeHandoffSurface.importBundle({
                bundle: {
                    agentId: 'claude',
                    remoteSessionId: unsafeProviderSessionId,
                    transcriptBase64: Buffer.from('{}\n', 'utf8').toString('base64'),
                },
                targetDirectory: targetPath,
            }, handoffContext());
            expect(unsafeResult).toMatchObject({
                ok: false,
                code: 'target_import_failed',
                message: expect.stringMatching(/Invalid remoteSessionId/),
            });
        }
    });

    it('does not write the native transcript after its runtime generation retires mid-import', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-retired-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const projectId = resolveClaudeProjectId(targetPath);
        const projectDir = join(configDir, 'projects', projectId);
        const transcriptPath = join(configDir, 'projects', projectId, 'session-retired.jsonl');
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
        const retirementReason = new Error('runtime generation retired');
        let observedTemporaryFile = false;
        const signal = {
            get aborted() {
                if (existsSync(projectDir)) {
                    observedTemporaryFile ||= readdirSync(projectDir).some((entry) => (
                        entry.startsWith('.happier-import-')
                    ));
                }
                return observedTemporaryFile;
            },
            reason: retirementReason,
            throwIfAborted() {
                if (this.aborted) throw this.reason;
            },
        } as AbortSignal;

        const handoffSurface: AgentRuntimeHandoffSurface = claudeHandoffSurface;
        const result = await handoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-retired',
                transcriptBase64: Buffer.from('{"type":"assistant","text":"imported"}\n', 'utf8').toString('base64'),
            },
            targetDirectory: targetPath,
        }, { signal } as import('@happier-dev/plugin-sdk').PluginInvocationContext);

        expect(observedTemporaryFile).toBe(true);
        expect(result).toMatchObject({
            ok: false,
            code: 'target_import_failed',
            message: 'runtime generation retired',
        });
        await expect(access(transcriptPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('accepts an existing byte-identical native target without rewriting it', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-identical-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const projectId = resolveClaudeProjectId(targetPath);
        const transcriptPath = join(configDir, 'projects', projectId, 'session-identical.jsonl');
        const transcript = '{"type":"assistant","text":"identical"}\n';
        await mkdir(join(configDir, 'projects', projectId), { recursive: true });
        await writeFile(transcriptPath, transcript, 'utf8');
        const preservedTimestamp = new Date('2001-02-03T04:05:06.000Z');
        await utimes(transcriptPath, preservedTimestamp, preservedTimestamp);
        const before = await stat(transcriptPath);

        await expect(importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-identical',
                transcriptBase64: Buffer.from(transcript, 'utf8').toString('base64'),
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        })).resolves.toMatchObject({
            providerSessionId: 'session-identical',
        });

        const after = await stat(transcriptPath);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        await expect(readFile(transcriptPath, 'utf8')).resolves.toBe(transcript);
    });

    it('continues here what was written on the other computer after the first move', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-back-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const projectDir = join(configDir, 'projects', resolveClaudeProjectId(targetPath));
        const transcriptPath = join(projectDir, 'session-back.jsonl');
        const before = '{"type":"user","text":"first"}\n';
        const after = `${before}{"type":"assistant","text":"written on the other computer"}\n`;
        const moveHere = (transcript: string) => importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-back',
                transcriptBase64: Buffer.from(transcript, 'utf8').toString('base64'),
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        });
        await moveHere(before);

        await expect(moveHere(after)).resolves.toMatchObject({ providerSessionId: 'session-back' });

        await expect(readFile(transcriptPath, 'utf8')).resolves.toBe(after);
        expect(readdirSync(projectDir)).toEqual(['session-back.jsonl']);
        // The other way round this computer has the newer messages: nothing here is replaced.
        await expect(moveHere(before)).rejects.toMatchObject({ code: 'target_identity_conflict' });
        await expect(readFile(transcriptPath, 'utf8')).resolves.toBe(after);
    });

    it('returns a typed identity conflict and preserves a divergent native target', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-conflict-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const projectId = resolveClaudeProjectId(targetPath);
        const transcriptPath = join(configDir, 'projects', projectId, 'session-conflict.jsonl');
        const existingTranscript = '{"type":"assistant","text":"existing"}\n';
        await mkdir(join(configDir, 'projects', projectId), { recursive: true });
        await writeFile(transcriptPath, existingTranscript, 'utf8');
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

        const result = await claudeHandoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-conflict',
                transcriptBase64: Buffer.from('{"type":"assistant","text":"incoming"}\n', 'utf8').toString('base64'),
            },
            targetDirectory: targetPath,
        }, handoffContext());

        expect(result).toMatchObject({
            ok: false,
            code: 'target_identity_conflict',
            retryable: false,
            diagnostics: [{ code: 'transcript_content_mismatch', details: { pathKind: 'transcript_file' } }],
        });
        if (result.ok) throw new Error('Expected a native target conflict');
        for (const diagnostic of result.diagnostics ?? []) {
            expect(ClaudeHandoffTargetImportDiagnosticV1Schema.parse(diagnostic)).toEqual(diagnostic);
        }
        await expect(readFile(transcriptPath, 'utf8')).resolves.toBe(existingTranscript);
    });

    it('fails typed without mutation when the native target identity cannot be read as a transcript', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-unprovable-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const projectId = resolveClaudeProjectId(targetPath);
        const transcriptPath = join(configDir, 'projects', projectId, 'session-unprovable.jsonl');
        const sentinelPath = join(transcriptPath, 'sentinel');
        await mkdir(transcriptPath, { recursive: true });
        await writeFile(sentinelPath, 'preserve', 'utf8');
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

        const result = await claudeHandoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-unprovable',
                transcriptBase64: Buffer.from('{"type":"assistant","text":"incoming"}\n', 'utf8').toString('base64'),
            },
            targetDirectory: targetPath,
        }, handoffContext());

        expect(result).toMatchObject({
            ok: false,
            code: 'target_identity_conflict',
            retryable: false,
            diagnostics: [{ code: 'not_regular_file', details: { pathKind: 'transcript_file' } }],
        });
        await expect(readFile(sentinelPath, 'utf8')).resolves.toBe('preserve');
    });

    it('writes into the folder the person linked as the Claude projects folder', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-linked-projects-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const linkedProjects = join(root, 'dotfiles', 'claude-projects');
        await mkdir(configDir, { recursive: true });
        await mkdir(linkedProjects, { recursive: true });
        await symlink(linkedProjects, join(configDir, 'projects'), 'dir');
        const transcript = '{"type":"assistant","text":"incoming"}\n';
        const importOnce = () => importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-linked-projects',
                transcriptBase64: Buffer.from(transcript, 'utf8').toString('base64'),
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        });

        await expect(importOnce()).resolves.toMatchObject({ providerSessionId: 'session-linked-projects' });
        // The second move finds the first one's file through the same link.
        await expect(importOnce()).resolves.toMatchObject({ providerSessionId: 'session-linked-projects' });

        await expect(readFile(join(linkedProjects, resolveClaudeProjectId(targetPath), 'session-linked-projects.jsonl'), 'utf8'))
            .resolves.toBe(transcript);
        expect((await lstat(join(configDir, 'projects'))).isSymbolicLink()).toBe(true);
    });

    it('rejects a symlinked Claude project directory before writing outside the config tree', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-parent-symlink-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const projectId = resolveClaudeProjectId(targetPath);
        const projectsDir = join(configDir, 'projects');
        const projectDir = join(projectsDir, projectId);
        const outsideDir = join(root, 'outside');
        const outsideTranscriptPath = join(outsideDir, 'session-parent-symlink.jsonl');
        await mkdir(projectsDir, { recursive: true });
        await mkdir(outsideDir, { recursive: true });
        await symlink(outsideDir, projectDir, 'dir');
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);

        const result = await claudeHandoffSurface.importBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-parent-symlink',
                transcriptBase64: Buffer.from('{"type":"assistant","text":"incoming"}\n', 'utf8').toString('base64'),
            },
            targetDirectory: targetPath,
        }, handoffContext());

        expect(result).toMatchObject({
            ok: false,
            code: 'target_identity_conflict',
            retryable: false,
            diagnostics: [{ code: 'root_mismatch', details: { pathKind: 'session_dir' } }],
        });
        await expect(access(outsideTranscriptPath)).rejects.toMatchObject({ code: 'ENOENT' });
        expect((await lstat(projectDir)).isSymbolicLink()).toBe(true);
    });

    it('rejects an equal-byte transcript symlink as unproven native identity', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-target-symlink-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const projectId = resolveClaudeProjectId(targetPath);
        const projectDir = join(configDir, 'projects', projectId);
        const transcriptPath = join(projectDir, 'session-target-symlink.jsonl');
        const outsideTranscriptPath = join(root, 'outside-session.jsonl');
        const transcript = '{"type":"assistant","text":"identical"}\n';
        await mkdir(projectDir, { recursive: true });
        await writeFile(outsideTranscriptPath, transcript, 'utf8');
        await symlink(outsideTranscriptPath, transcriptPath, 'file');

        await expect(importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-target-symlink',
                transcriptBase64: Buffer.from(transcript, 'utf8').toString('base64'),
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        })).rejects.toMatchObject({
            name: 'PluginError',
            code: 'target_identity_conflict',
            retryable: false,
        });

        expect((await lstat(transcriptPath)).isSymbolicLink()).toBe(true);
        await expect(readFile(outsideTranscriptPath, 'utf8')).resolves.toBe(transcript);
    });

    it('uses exclusive creation so racing divergent imports cannot overwrite each other', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-race-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const remoteSessionId = 'session-race';
        const transcripts = [
            '{"type":"assistant","text":"first"}\n',
            '{"type":"assistant","text":"second"}\n',
        ] as const;

        const results = await Promise.allSettled(transcripts.map((transcript) => importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId,
                transcriptBase64: Buffer.from(transcript, 'utf8').toString('base64'),
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        })));

        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find((result) => result.status === 'rejected');
        expect(rejected).toMatchObject({
            status: 'rejected',
            reason: {
                name: 'PluginError',
                code: 'target_identity_conflict',
                retryable: false,
            },
        });
        const projectId = resolveClaudeProjectId(targetPath);
        const persisted = await readFile(
            join(configDir, 'projects', projectId, `${remoteSessionId}.jsonl`),
            'utf8',
        );
        expect(transcripts).toContain(persisted);
    });

    it('converges racing identical imports through exclusive creation and regular-file revalidation', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-identical-race-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        const remoteSessionId = 'session-identical-race';
        const transcript = JSON.stringify({
            type: 'assistant',
            text: `same-${'x'.repeat(8 * 1024 * 1024)}`,
        }) + '\n';
        const params = {
            bundle: {
                agentId: 'claude' as const,
                remoteSessionId,
                transcriptBase64: Buffer.from(transcript, 'utf8').toString('base64'),
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        };

        const results = await Promise.allSettled([
            importClaudeSessionBundle(params),
            importClaudeSessionBundle(params),
        ]);

        expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
        const projectId = resolveClaudeProjectId(targetPath);
        await expect(readFile(
            join(configDir, 'projects', projectId, `${remoteSessionId}.jsonl`),
            'utf8',
        )).resolves.toBe(transcript);
    });

    it('rejects remote session ids with path separators', async () => {
        await expect(exportClaudeSessionBundle({
            metadata: { path: '/tmp/workspace' },
            remoteSessionId: '../escape',
            env: {},
        })).rejects.toMatchObject({ code: 'invalid_session_id', pathKind: 'transcript_file' });

        await expect(importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: '../escape',
                transcriptBase64: Buffer.from('{}\n', 'utf8').toString('base64'),
            },
            targetPath: '/tmp/workspace',
            env: {},
        })).rejects.toThrow(/remoteSessionId|session id|path/i);
    });

    it('rejects malformed bundles before creating target directories', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-plugin-handoff-invalid-'));
        const targetPath = join(root, 'workspace');
        const configDir = join(root, '.claude-target');
        await mkdir(targetPath, { recursive: true });

        await expect(importClaudeSessionBundle({
            bundle: {
                agentId: 'claude',
                remoteSessionId: 'session-missing-transcript',
            },
            targetPath,
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
        })).rejects.toThrow(/bundle|transcript/i);

        await expect(access(join(configDir, 'projects'))).rejects.toThrow();
    });
    it('refuses to export a same-id transcript from the environment config root when the linked project holds none', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-handoff-export-exclusive-project-'));
        const workspace = join(root, 'workspace');
        const linkedConfigDir = join(root, 'linked-claude');
        const environmentConfigDir = join(root, 'environment-claude');
        const environmentProjectId = resolveClaudeProjectId(workspace);

        // The linked project exists but holds no transcript for this id, while the
        // caller environment root holds a different session that shares it.
        await mkdir(join(linkedConfigDir, 'projects', 'project-linked'), { recursive: true });
        await mkdir(join(environmentConfigDir, 'projects', environmentProjectId), { recursive: true });
        await writeFile(
            join(environmentConfigDir, 'projects', environmentProjectId, 'session-shared-id.jsonl'),
            '{"type":"assistant","text":"other-root-bytes"}\n',
            'utf8',
        );

        await expect(exportClaudeSessionBundle({
            metadata: {
                path: workspace,
                externalSessionSource: {
                    kind: 'claudeConfig',
                    configDir: linkedConfigDir,
                    projectId: 'project-linked',
                },
            },
            remoteSessionId: 'session-shared-id',
            env: { HAPPIER_CLAUDE_CONFIG_DIR: environmentConfigDir },
        })).rejects.toMatchObject({ code: 'transcript_missing', pathKind: 'transcript_file' });
    });

    it('treats a linked source that names only a config root as exclusive custody', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-handoff-export-exclusive-configdir-'));
        const workspace = join(root, 'workspace');
        const linkedConfigDir = join(root, 'linked-claude');
        const environmentConfigDir = join(root, 'environment-claude');
        const environmentProjectId = resolveClaudeProjectId(workspace);

        await mkdir(join(linkedConfigDir, 'projects', 'project-linked'), { recursive: true });
        await mkdir(join(environmentConfigDir, 'projects', environmentProjectId), { recursive: true });
        await writeFile(
            join(environmentConfigDir, 'projects', environmentProjectId, 'session-config-only.jsonl'),
            '{"type":"assistant","text":"other-root-bytes"}\n',
            'utf8',
        );

        await expect(exportClaudeSessionBundle({
            metadata: {
                path: workspace,
                externalSessionSource: { kind: 'claudeConfig', configDir: linkedConfigDir },
            },
            remoteSessionId: 'session-config-only',
            env: { HAPPIER_CLAUDE_CONFIG_DIR: environmentConfigDir },
        })).rejects.toMatchObject({ code: 'transcript_missing', pathKind: 'transcript_file' });
    });

    it('exports from a linked source that names only a config root when that root holds the transcript', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-handoff-export-configdir-positive-'));
        const workspace = join(root, 'workspace');
        const linkedConfigDir = join(root, 'linked-claude');
        const environmentConfigDir = join(root, 'environment-claude');
        const transcript = '{"type":"assistant","text":"linked-root-bytes"}\n';
        await mkdir(join(linkedConfigDir, 'projects', 'project-linked'), { recursive: true });
        await mkdir(join(environmentConfigDir, 'projects', resolveClaudeProjectId(workspace)), { recursive: true });
        await writeFile(
            join(linkedConfigDir, 'projects', 'project-linked', 'session-config-only-ok.jsonl'),
            transcript,
            'utf8',
        );
        await writeFile(
            join(environmentConfigDir, 'projects', resolveClaudeProjectId(workspace), 'session-config-only-ok.jsonl'),
            '{"type":"assistant","text":"other-root-bytes"}\n',
            'utf8',
        );

        const bundle = await exportClaudeSessionBundle({
            metadata: {
                path: workspace,
                externalSessionSource: { kind: 'claudeConfig', configDir: linkedConfigDir },
            },
            remoteSessionId: 'session-config-only-ok',
            env: { HAPPIER_CLAUDE_CONFIG_DIR: environmentConfigDir },
        });
        expect(bundle).toMatchObject({
            agentId: 'claude',
            remoteSessionId: 'session-config-only-ok',
        });
        await expect(readExportedClaudeTranscript(bundle)).resolves.toBe(transcript);
    });
});
