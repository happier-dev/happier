import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import { resolveVoiceToolResultHumanSummary } from './resolveVoiceToolResultHumanSummary';
import { serializeVoiceActionExecuteResult } from '@/voice/tools/voiceActionResult';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

describe('resolveVoiceToolResultHumanSummary', () => {
    it.each([false, true])('speaks the configured default startup failure and its runnable alternative (envelope=%s)', canonicalResult => {
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
        const alternativeTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const failure = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: 'agent_startup_failed', message: 'Agent startup failed',
                failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error',
                    providerErrorMessage: 'Claude is signed out on the selected machine' } } });
        const toolResult: unknown = JSON.parse(serializeVoiceActionExecuteResult('session.spawn_new', { ok: true, result: failure }, {
            canonicalResult, agentTarget, alternativeAgent: { targetKey: 'agent:codex', label: 'Codex', agentTarget: alternativeTarget },
        }));
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: canonicalResult ? 'action_execute' : 'spawnSession',
            toolInput: canonicalResult ? { actionId: 'session.spawn_new', input: {} } : {},
            toolResult, shareFilePaths: false, shareSessionSummary: false, outcomeOnly: true,
        });
        expect(summary).toContain('Claude is signed out');
        expect(summary).toContain('Codex');
    });

    it.each(['inbox_get', 'action_execute'])('says that a list of Automation runs is not the Inbox (%s)', (toolName) => {
        const list = { status: 'automation_attention', runs: [], nextCursor: null };
        const input = { projection: 'automation_attention' };
        const read = (toolResult: unknown, toolInput: unknown) => resolveVoiceToolResultHumanSummary({ toolName, toolInput, toolResult,
            shareFilePaths: false, shareSessionSummary: false });
        expect(toolName === 'inbox_get' ? read({ ok: true, ...list }, input)
            : read({ ok: true, result: list }, { actionId: 'inbox.get', input })).toBe('These are Automation runs only, not the Inbox.');
        expect(toolName === 'inbox_get' ? read({ ok: true, status: 'ready', items: [] }, {})
            : read({ ok: true, result: { status: 'ready', items: [] } }, { actionId: 'inbox.get', input: {} })).toBeNull();
    });

    it('counts the computers and says which are connected, two of one name included', () => {
        const read = (items: unknown) => resolveVoiceToolResultHumanSummary({ toolName: 'listMachines', toolInput: {},
            toolResult: { ok: true, items }, shareFilePaths: false, shareSessionSummary: false });
        expect(read([{ label: 'Studio', presence: 'online' }, { label: 'Studio', presence: 'offline' }]))
            .toBe('2 computers, 1 connected: Studio (connected), Studio (not connected).');
        expect(read([{ label: 'Studio', presence: 'unknown' }])).toBe('1 computer, 0 connected: Studio (connection unknown).');
        expect(read([])).toBe('0 computers.');
    });

    it('uses the creation owner result through the canonical Action envelope for speech', () => {
        expect(resolveVoiceToolResultHumanSummary({
            toolName: 'action_execute', toolInput: { actionId: 'session.spawn_new', input: {} },
            toolResult: { ok: true, result: { session: { id: 'new-session', title: 'Morning Sun' } } },
            shareFilePaths: false, shareSessionSummary: true, outcomeOnly: true,
        })).toBe('Created Morning Sun.');
    });

    it('keeps discovery results available to the model without making them spoken outcomes', () => {
        const input = { toolName: 'listAgentBackends', toolInput: {},
            toolResult: { ok: true, summary: 'I found the Session creation action.', items: [{ label: 'Codex' }] },
            shareFilePaths: false, shareSessionSummary: true };
        expect(resolveVoiceToolResultHumanSummary(input)).toBe('I found the Session creation action.');
        expect(resolveVoiceToolResultHumanSummary({ ...input, outcomeOnly: true })).toBeNull();
    });

    it.each([false, true])('speaks committed creation, pending and failure dispositions without inventing completion (envelope=%s)', envelope => {
        const summarize = (result: Record<string, unknown>) => resolveVoiceToolResultHumanSummary({
            toolName: envelope ? 'action_execute' : 'spawnSession',
            toolInput: envelope ? { actionId: 'session.spawn_new', input: {} } : {},
            toolResult: envelope ? { ok: true, result } : { ok: true, ...result },
            shareFilePaths: false, shareSessionSummary: false, outcomeOnly: true,
        });
        expect(summarize({ type: 'success', disposition: 'created', sessionId: 'new-session',
            executionTarget: { serverId: 'home', machineId: 'machine' },
            organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
        })).toBe(t('voiceSurface.sessionCreated'));
        expect(summarize({ type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }))
            .toBe(t('voiceSurface.sessionStartUnsure'));
        expect(summarize({ type: 'error', code: 'cancelled', retryable: false }))
            .toBe(t('voiceSurface.actionCanceled'));
        expect(summarize({ type: 'error', code: 'machine_offline', retryable: true }))
            .toBe(t('newSession.daemonRpcUnavailableBody'));
        expect(summarize({ kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.spawn_new' }))
            .toBe(t('voiceSurface.approvalAnswerRequired'));
    });
    it.each([false, true])('keeps canceled approval operations distinct from request cancellation (envelope=%s)', envelope => {
        const input = { artifactId: 'request-1', decision: 'approve' };
        expect(resolveVoiceToolResultHumanSummary({
            toolName: envelope ? 'action_execute' : 'approval_request_decide',
            toolInput: envelope ? { actionId: 'approval.request.decide', input } : input,
            toolResult: { ok: false, errorCode: 'cancelled', error: 'cancelled', summary: 'The request was canceled.' },
            shareFilePaths: true, shareSessionSummary: true,
        })).toBe(t('voiceSurface.actionCanceled'));
    });

    it.each([false, true])('reports a created settings approval as pending rather than completed (envelope=%s)', envelope => {
        const input = { anchor: 'voiceConversations.verbosity', value: 'balanced' };
        const result = { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'settings.set' };
        expect(resolveVoiceToolResultHumanSummary({
            toolName: envelope ? 'action_execute' : 'settings_set',
            toolInput: envelope ? { actionId: 'settings.set', input } : input,
            toolResult: envelope ? { ok: true, result } : { ok: true, ...result },
            shareFilePaths: true, shareSessionSummary: true,
        })).toBe(t('voiceSurface.approvalAnswerRequired'));
    });

    it('mentions when more sessions are available after the current page', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listSessions',
            toolInput: {},
            toolResult: {
                ok: true,
                sessions: [
                    { id: 'sess_alpha', title: 'Voice Target Alpha' },
                    { id: 'sess_beta', title: 'Voice Tracked Beta' },
                ],
                nextCursor: 'cursor:next',
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(summary).toContain('Voice Target Alpha');
        expect(summary).toContain('Voice Tracked Beta');
        expect(summary).toContain('There are more sessions available');
        expect(summary).not.toContain('sess_alpha');
        expect(summary).not.toContain('sess_beta');
    });

    it('keeps duplicate session titles distinguishable with human-readable location labels', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listSessions',
            toolInput: {},
            toolResult: {
                ok: true,
                sessions: [
                    { id: 'sess_a', title: 'leeroy', serverName: 'Leeroys-MBP', locationLabel: '~' },
                    { id: 'sess_b', title: 'leeroy', serverName: 'Leeroys-MacBook-Pro.local', locationLabel: 'voice-agent' },
                ],
                nextCursor: null,
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(summary).toContain('leeroy on Leeroys-MBP');
        expect(summary).toContain('leeroy on Leeroys-MacBook-Pro.local');
        expect(summary).not.toContain('sess_a');
        expect(summary).not.toContain('sess_b');
    });

    it('prefers recent path labels over raw ids', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listRecentPaths',
            toolInput: {},
            toolResult: {
                ok: true,
                items: [
                    { label: 'Payments workspace' },
                    { label: 'Mobile workspace' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(summary).toContain('Payments workspace');
        expect(summary).toContain('Mobile workspace');
    });

    it('keeps duplicate path names distinguishable with path tails', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listRecentPaths',
            toolInput: {},
            toolResult: {
                ok: true,
                items: [
                    { label: 'apps/leeroy — A host' },
                    { label: 'docs/leeroy — A host' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(summary).toContain('apps/leeroy — A host');
        expect(summary).toContain('docs/leeroy — A host');
    });

    it('prefers backend and model labels over raw ids', () => {
        const backendSummary = resolveVoiceToolResultHumanSummary({
            toolName: 'listAgentBackends',
            toolInput: {},
            toolResult: {
                ok: true,
                items: [
                    { agentId: 'claude_internal', label: 'Claude Sonnet' },
                    { agentId: 'codex_internal', label: 'Codex GPT-5' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        const modelSummary = resolveVoiceToolResultHumanSummary({
            toolName: 'listAgentModels',
            toolInput: { agentId: 'claude_internal' },
            toolResult: {
                ok: true,
                items: [
                    { modelId: 'model_alpha', label: 'Sonnet 4.5' },
                    { modelId: 'model_beta', label: 'Haiku 4.5' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(backendSummary).toContain('Claude Sonnet');
        expect(backendSummary).toContain('Codex GPT-5');
        expect(backendSummary).not.toContain('claude_internal');
        expect(backendSummary).not.toContain('codex_internal');

        expect(modelSummary).toContain('Sonnet 4.5');
        expect(modelSummary).toContain('Haiku 4.5');
        expect(modelSummary).not.toContain('model_alpha');
        expect(modelSummary).not.toContain('model_beta');
    });

    it('uses configured ACP backend ids instead of generic customAcp in model summaries', () => {
        const modelSummary = resolveVoiceToolResultHumanSummary({
            toolName: 'listAgentModels',
            toolInput: { backendTargetKey: 'acpBackend:review-bot' },
            toolResult: {
                ok: true,
                agentId: 'customAcp',
                items: [
                    { modelId: 'model_alpha', label: 'Review Alpha' },
                    { modelId: 'model_beta', label: 'Review Beta' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(modelSummary).toContain('Available Review bot models');
        expect(modelSummary).not.toContain('custom Acp');
    });

    it('uses canonical V2 backend target keys instead of generic customAcp in model summaries', () => {
        const modelSummary = resolveVoiceToolResultHumanSummary({
            toolName: 'listAgentModels',
            toolInput: { backendTargetKey: 'backend:review-bot:configured:review-bot' },
            toolResult: {
                ok: true,
                agentId: 'customAcp',
                items: [
                    { modelId: 'model_alpha', label: 'Review Alpha' },
                    { modelId: 'model_beta', label: 'Review Beta' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(modelSummary).toContain('Available Review bot models');
        expect(modelSummary).not.toContain('custom Acp');
    });

    it('prefers server labels over raw ids', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listServers',
            toolInput: {},
            toolResult: {
                ok: true,
                items: [
                    { serverId: 'server-a', label: 'Primary Server' },
                    { serverId: 'server-b', label: 'Review Server' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(summary).toContain('Primary Server');
        expect(summary).toContain('Review Server');
        expect(summary).not.toContain('server-a');
        expect(summary).not.toContain('server-b');
    });

    it('keeps generic server fallback labels human-friendly and id-free', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listServers',
            toolInput: {},
            toolResult: {
                ok: true,
                items: [
                    { serverId: 'server-a', label: 'Current server' },
                    { serverId: 'server-b', label: 'Connected server 1' },
                    { serverId: 'server-c', label: 'Connected server 2' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(summary).toContain('Current server');
        expect(summary).toContain('Connected server 1');
        expect(summary).toContain('Connected server 2');
        expect(summary).not.toContain('server-a');
        expect(summary).not.toContain('server-b');
        expect(summary).not.toContain('server-c');
    });

    it('prefers session titles over ids for session-selection actions', () => {
        const openedSummary = resolveVoiceToolResultHumanSummary({
            toolName: 'openSession',
            toolInput: {},
            toolResult: {
                ok: true,
                sessionId: 'sess_123',
                session: {
                    id: 'sess_123',
                    title: 'Payments bugfix',
                    serverName: 'Server B',
                },
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        const trackedSummary = resolveVoiceToolResultHumanSummary({
            toolName: 'setTrackedSessions',
            toolInput: {},
            toolResult: {
                ok: true,
                sessionIds: ['sess_123', 'sess_456'],
                sessions: [
                    { id: 'sess_123', title: 'Payments bugfix' },
                    { id: 'sess_456', title: 'Mobile release' },
                ],
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(openedSummary).toContain('Payments bugfix');
        expect(openedSummary).toContain('Server B');
        expect(openedSummary).not.toContain('sess_123');

        expect(trackedSummary).toContain('Payments bugfix');
        expect(trackedSummary).toContain('Mobile release');
        expect(trackedSummary).not.toContain('sess_123');
        expect(trackedSummary).not.toContain('sess_456');
    });

    it('describes a partial tracked-set result as incomplete instead of announcing the projection as fully tracked', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'setTrackedSessions',
            toolInput: { sessionIds: ['sess_456'] },
            toolResult: {
                ok: false,
                status: 'partial',
                sessionIds: ['sess_123'],
                sessionAddresses: [{ serverId: 'server-a', sessionId: 'sess_123' }],
                sessions: [{ id: 'sess_123', title: 'Payments bugfix' }],
                error: {
                    code: 'session_follow_partial',
                    message: 'Include in Voice was updated for only some sessions. Retry to finish the requested set.',
                },
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(summary).toBe('Include in Voice was updated for only some sessions. Retry to finish the requested set.');
        expect(summary).not.toContain('Tracking sessions');
    });

    it('redacts repo-relative location labels when shareFilePaths is false', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listSessions',
            toolInput: {},
            toolResult: {
                ok: true,
                sessions: [
                    { id: 'sess_a', title: 'Payments bugfix', serverName: 'Server A', locationLabel: 'apps/ui/sources/voice' },
                    { id: 'sess_b', title: 'Payments bugfix', serverName: 'Server B', locationLabel: 'docs/voice' },
                ],
            },
            shareFilePaths: false,
            shareSessionSummary: true,
        });

        expect(summary).toContain('Payments bugfix');
        expect(summary).toContain('<path_redacted>');
        expect(summary).not.toContain('apps/ui/sources/voice');
    });

    it('redacts recent path labels when shareFilePaths is false', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listRecentPaths',
            toolInput: {},
            toolResult: {
                ok: true,
                items: [
                    { label: 'apps/ui/sources/voice/runVoiceAgentTurnWithTools.ts' },
                ],
            },
            shareFilePaths: false,
            shareSessionSummary: true,
        });

        expect(summary).toContain('<path_redacted>');
        expect(summary).not.toContain('runVoiceAgentTurnWithTools.ts');
    });

    it.each([undefined, null, 'true', 1, {}, []])(
        'fails closed for omitted or malformed shareFilePaths=%p',
        (shareFilePaths) => {
            const params: Record<string, unknown> = {
                toolName: 'listRecentPaths',
                toolInput: {},
                toolResult: {
                    items: [{ label: '/Users/alice/Company/PrivateProject/README.md' }],
                },
                shareSessionSummary: true,
            };
            if (shareFilePaths !== undefined) {
                params.shareFilePaths = shareFilePaths;
            }

            const summary = Reflect.apply(resolveVoiceToolResultHumanSummary, undefined, [params]);
            expect(summary).toContain('<path_redacted>');
            expect(summary).not.toContain('/Users/alice/Company/PrivateProject/README.md');
        },
    );

    it('suppresses session summary titles in listSessions when shareSessionSummary is false', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listSessions',
            toolInput: {},
            toolResult: {
                ok: true,
                sessions: [
                    { id: 'sess_a', title: 'Refactor the payments billing flow', serverName: 'Server A' },
                    { id: 'sess_b', title: 'Investigate the flaky auth test', serverName: 'Server B' },
                ],
                nextCursor: null,
            },
            shareFilePaths: true,
            shareSessionSummary: false,
        });

        expect(summary ?? '').not.toContain('Refactor the payments billing flow');
        expect(summary ?? '').not.toContain('Investigate the flaky auth test');
    });

    it.each([undefined, null, false, 'true', 1, {}, []])(
        'fails closed for disabled, omitted, or malformed shareSessionSummary=%p across every session-summary path',
        (shareSessionSummary) => {
            const invokeFromUntypedBoundary = (params: unknown): string | null => (
                Reflect.apply(resolveVoiceToolResultHumanSummary, undefined, [params])
            );
            const cases = [
                {
                    toolName: 'listSessions',
                    toolResult: { sessions: [{ title: 'Private list title' }] },
                },
                {
                    toolName: 'openSession',
                    toolResult: { session: { title: 'Private open title' } },
                },
                {
                    toolName: 'setPrimaryActionSession',
                    toolResult: { session: { title: 'Private reference title' } },
                },
                {
                    toolName: 'spawnSession',
                    toolResult: {
                        session: { title: 'Private spawned title' },
                        target: { label: 'Allowed target label' },
                    },
                },
                {
                    toolName: 'listSessions',
                    toolResult: { summary: 'Private explicit summary' },
                },
            ] as const;

            for (const testCase of cases) {
                const params: Record<string, unknown> = {
                    ...testCase,
                    toolInput: {},
                    shareFilePaths: true,
                };
                if (shareSessionSummary !== undefined) {
                    params.shareSessionSummary = shareSessionSummary;
                }
                const summary = invokeFromUntypedBoundary(params);
                expect(summary ?? '').not.toContain('Private');
            }
        },
    );

    it('surfaces session titles and explicit summaries only when shareSessionSummary is literally true', () => {
        const sessionSummary = resolveVoiceToolResultHumanSummary({
            toolName: 'listSessions',
            toolInput: {},
            toolResult: {
                ok: true,
                sessions: [{ id: 'sess_a', title: 'Payments bugfix' }],
                nextCursor: null,
            },
            shareFilePaths: true,
            shareSessionSummary: true,
        });
        const explicitSummary = resolveVoiceToolResultHumanSummary({
            toolName: 'listSessions',
            toolInput: {},
            toolResult: { ok: true, summary: 'Done working on the payments session' },
            shareFilePaths: true,
            shareSessionSummary: true,
        });

        expect(sessionSummary).toContain('Payments bugfix');
        expect(explicitSummary).toBe('Done working on the payments session');
    });

    it('gates an explicit result.summary on shareSessionSummary, not just shareFilePaths (X-L1)', () => {
        const summary = resolveVoiceToolResultHumanSummary({
            toolName: 'listSessions',
            toolInput: {},
            toolResult: {
                ok: true,
                summary: 'Working on the secret roadmap planning session',
            },
            shareFilePaths: true,
            shareSessionSummary: false,
        });

        expect(summary).toBeNull();
    });

});
