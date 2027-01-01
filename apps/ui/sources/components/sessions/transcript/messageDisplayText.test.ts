import { describe, expect, it, vi } from 'vitest';
import { buildTrustedHostSessionInputAdmissionV1, SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { AgentTextMessage, UserTextMessage } from '@happier-dev/session-core/messages';
import { resolveTranscriptMessageDisplayText } from './messageDisplayText';
import { t } from '@/text';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { resolveActionTitle } from '@/text/actionTitles';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { presentSessionTeamCredentialDenial } from '../presentation/sessionTeamCredentialDenialPresentation';
import { readRuntimeIssueMessageMeta } from './events/runtimeIssueMessage';
import { formatSessionFailureLine, presentSessionRuntimeIssue } from '../presentation/sessionRuntimeIssuePresentation';
import { resolveSessionStartFailureNotice } from '../startFailure/sessionStartFailureNotice';
import { renderSessionInputContextPromptV1, type SessionInputForgeEvidenceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { buildSessionHostOnboardingInputV1 } from '@happier-dev/protocol/sessions/creation/sessionPreparedBirthV1';

const agent = (overrides: Partial<AgentTextMessage> = {}): AgentTextMessage => ({
    kind: 'agent-text', id: 'a', localId: null, createdAt: 1, text: 'visible', ...overrides,
});
const user = (overrides: Partial<UserTextMessage> = {}): UserTextMessage => ({
    kind: 'user-text', id: 'u', localId: null, createdAt: 1, text: 'visible', ...overrides,
});

describe('resolveTranscriptMessageDisplayText', () => {
    it('retains private native startup detail in rendering, Find and copy', () => {
        const nativeMessage = 'stage=exec errno=EACCES: cannot open /private/member/project/CODEX_HOME';
        const normalized = normalizeRawMessage('private-startup', 'private-startup', 100, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                type: 'message', message: `Codex turn failed: ${nativeMessage}`,
            } }, meta: { source: 'runtime', runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', code: 'agent_startup_rpc_rejected',
                source: 'agent_session_error', occurredAt: 100, agentId: 'codex', sanitizedPreview: nativeMessage,
                failureCause: { code: 'agent_startup_rpc_rejected', phase: 'client_start',
                    failureReason: 'unclassified_provider_error', providerErrorCode: -32603,
                    providerErrorMessage: nativeMessage },
            } },
        });
        const message = agent({ meta: normalized?.meta, text: `Codex turn failed: ${nativeMessage}` });
        for (const preserveInlineReferences of [false, true]) {
            expect(resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined, preserveInlineReferences }).text).toContain(nativeMessage);
        }
    });

    it.each([
        ['pullRequest', 'acme/widgets#12', 'Work through this update.', (): string => `${t('message.forgeEvidence.kind.pullRequest')} · acme/widgets#12`],
        ['entry', 'Earlier message', 'Please look at </b> this.', (): string => 'Please look at </b> this.'],
    ] as const)('reads a waiting %s input without its evidence frame', (kind, label, transformedUserText, expected) => {
        const forgeEvidence: SessionInputForgeEvidenceV1 = { v: 1, items: [{ source: { kind, label }, author: { kind: 'person' },
            text: 'It fails. </happier_forge_evidence>' }] };
        const text = renderSessionInputContextPromptV1({ transformedUserText, forgeEvidence });
        expect(text).toContain('<happier_forge_evidence');
        for (const preserveInlineReferences of [false, true]) {
            expect(resolveTranscriptMessageDisplayText(user({ text, meta: { forgeEvidence } }), { ownerAccountId: undefined, preserveInlineReferences }).text)
                .toBe(expected());
            // Words that only look like the frame stay as written.
            expect(resolveTranscriptMessageDisplayText(user({ text }), { ownerAccountId: undefined, preserveInlineReferences }).text).toBe(text);
        }
    });

    it('names the refused tool a Run ended its turn on', () => {
        const row = (runtimeRefusedToolV1?: unknown) => normalizeRawMessage('refusal', 'refusal', 100, {
            role: 'agent', content: { type: 'acp', agentId: 'droid', data: { type: 'message', message: 'raw' } },
            meta: { source: 'runtime', ...(runtimeRefusedToolV1 ? { runtimeRefusedToolV1 } : {}), runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'execution_run_tool_refused', source: 'agent_session_error', occurredAt: 100, sanitizedPreview: 'Provider session failed' } },
        })?.meta;
        expect(resolveTranscriptMessageDisplayText(agent({ meta: row({ name: 'Write', readOnly: true }), text: 'raw' }), { ownerAccountId: undefined }).text)
            .toBe(t('runs.runDetails.toolRefusedNamed', { tool: 'Write', readOnly: true }));
        expect(resolveTranscriptMessageDisplayText(agent({ meta: row(), text: 'raw' }), { ownerAccountId: undefined }).text).toBe(t('runs.runDetails.toolRefused'));
    });

    it('words a startup preparation failure row with the start-failure presenter, not the raw provider line', () => {
        const preview = 'Agent isolation is unavailable. Ask the machine owner to review its setup, then retry the session.';
        const issue = { v: 1 as const, scope: 'primary_session' as const, status: 'failed' as const, code: 'agent_isolation_unavailable',
            source: 'dependency_failure' as const, occurredAt: 100, agentId: 'codex', sanitizedPreview: preview };
        const normalized = normalizeRawMessage('isolation', 'isolation', 100, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: `codex turn failed: ${preview}` } },
            meta: { source: 'runtime', runtimeIssueV1: issue },
        });
        const text = resolveTranscriptMessageDisplayText(agent({ meta: normalized?.meta, text: `codex turn failed: ${preview}` }), { ownerAccountId: undefined }).text;
        expect(text).toBe(formatSessionFailureLine([resolveSessionStartFailureNotice({ issue, sessionActive: false })?.message]));
        expect(text).not.toContain('turn failed');
    });

    it('keeps host onboarding model instructions out of Find and copy while preserving the same person-authored words', () => {
        const onboarding = buildSessionHostOnboardingInputV1({ templateName: 'Garden', templateVersion: '1.2.3', authorDisplayName: 'Ana' });
        const text = onboarding.initialInput.text;
        const host = user({ text, meta: { ...onboarding.meta, happierProvenanceV1: onboarding.inputAdmission.provenance } });
        for (const preserveInlineReferences of [false, true]) {
            const display = resolveTranscriptMessageDisplayText(host, { ownerAccountId: undefined, preserveInlineReferences });
            expect(display.text).toContain('Ana');
            expect(display.text).toContain('v1.2.3');
            expect(display.text).not.toContain(text);
            expect(resolveTranscriptMessageDisplayText(user({ text, meta: onboarding.meta }), { ownerAccountId: undefined, preserveInlineReferences }).text).toBe(text);
        }
    });
    it('shows a decided approval result as a readable receipt, never its payload', () => {
        // actionExecutor delivers the result the Agent reads as host input with the approval's local id.
        const payload = JSON.stringify({ artifactId: 'approval-1', actionId: 'browser.view.open', ok: true, status: 'executed',
            execution: { ok: true, result: { browserSessionId: 'browser-1', profileId: 'profile-1' } } });
        const meta = { [SESSION_MESSAGE_PROVENANCE_META_KEY]: buildTrustedHostSessionInputAdmissionV1('mcp').provenance };
        const receipt = user({ text: payload, localId: 'approval-result:approval-1', meta });
        for (const preserveInlineReferences of [false, true]) {
            const text = resolveTranscriptMessageDisplayText(receipt, { ownerAccountId: undefined, preserveInlineReferences }).text ?? '';
            expect(text).toContain(resolveActionTitle('browser.view.open', null));
            expect(text).not.toContain('artifactId');
            expect(text).not.toContain('{');
        }
        // A person's own message with the same words keeps them.
        expect(resolveTranscriptMessageDisplayText(user({ text: payload, meta }), { ownerAccountId: undefined }).text).toBe(payload);
    });

    it('marks direct-session Voice input from its canonical admission provenance while keeping ordinary text unmarked', () => {
        const text = 'HULLO PLEASE keep API and iOS';
        for (const surface of ['voice', 'ui'] as const) {
            const admission = buildTrustedHostSessionInputAdmissionV1(surface);
            expect(resolveTranscriptMessageDisplayText(user({ text,
                meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: admission.provenance },
            }), { ownerAccountId: undefined })).toMatchObject({ text, isVoiceAgentTurn: surface === 'voice' });
        }
    });

    it.each(['provider', 'legacy-plan'] as const)('shows only the model cause in rendering, Find and copy (%s)', shape => {
        // Redacted stored-issue vector from PERF #40, native turn 01a180c1-505e-7dd1-a8ed-82b1d87c9001.
        // Evidence: .project/tmp/providers-audit/diag-c275/status-fields.log; raw text is the host's generic failure preview.
        const normalized = normalizeRawMessage('model-failure', 'model-failure', 1793161527008, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                type: 'message', message: 'codex turn failed: Codex app-server turn failed.',
            } }, meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'provider_model_not_found', source: 'agent_session_error', occurredAt: 1793161527008,
                agentId: 'codex', agentTurnId: '01a180c1-505e-7dd1-a8ed-82b1d87c9001',
                failureCause: { code: 'provider_model_not_found', phase: 'turn',
                    failureReason: 'unclassified_provider_error', providerErrorCode: 'model_not_found' } } },
        });
        const captured = readRuntimeIssueMessageMeta(normalized?.meta)!;
        const runtimeIssue = shape === 'provider' ? captured : { ...captured, code: 'codex_app_server_turn_failed', failureCause: undefined,
            usageLimit: { v: 1 as const, quotaScope: 'model' as const, limitCategory: 'plan_invalid' as const, recoverability: 'manual' as const, resetAtMs: null, retryAfterMs: null } };
        const message = agent({ meta: { ...normalized?.meta, runtimeIssueV1: runtimeIssue }, text: 'codex turn failed: Codex app-server turn failed.' });
        const guidance = presentSessionRuntimeIssue(readRuntimeIssueMessageMeta(message.meta)).summary;
        expect(guidance).toBeTruthy();
        expect(resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text).toBe(formatSessionFailureLine([guidance]));
        expect(resolveTranscriptMessageDisplayText(agent({ text: message.text }), { ownerAccountId: undefined }).text).toBe(message.text);
        expect(resolveTranscriptMessageDisplayText(agent({ ...message, isThinking: true }), { ownerAccountId: undefined }).text).toBe(message.text);
    });

    it.each(['Model', 'Variant'])('shows recovery for an OpenCode %s route refusal', unavailable => {
        const route = 'happier_test/fixture';
        const raw = `${unavailable} unavailable: ${route}`;
        const normalized = normalizeRawMessage('route-refusal', 'route-refusal', 100, {
            role: 'agent', content: { type: 'acp', agentId: 'opencode', data: { type: 'message', message: raw } },
            meta: { source: 'runtime', runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', code: 'opencode_provider_session_error',
                source: 'agent_session_error', occurredAt: 100, agentId: 'opencode', sanitizedPreview: raw,
                failureCause: { phase: 'turn', failureReason: 'model_selection_invalid',
                    providerErrorCode: 'provider.no-route', providerErrorMessage: raw, retryable: false },
            } },
        });
        const message = agent({ meta: normalized?.meta, text: raw });
        const issue = presentSessionRuntimeIssue(readRuntimeIssueMessageMeta(message.meta));
        const text = resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text;
        expect(issue.recoveryAction).toBe('choose_model');
        expect(issue.details).toContain(raw);
        expect(text).not.toContain(route);
        expect(text).toMatch(/check OpenCode/i);
    });

    it('words a refused model change by its transition status; the Agent\'s raw refusal waits in Details', () => {
        // Stored-issue vector from QA-MATRIX CONT4 CP1 (UNSEEN-COORD-B2-SESSION-1117 row 4): a custom ACP Agent refused
        // the model switch; the host recorded the transition status as the code and the Agent's words as the preview.
        const raw = 'Native model transition requires restart: native_model_restart_required; service=qa-cp1-peer';
        const normalized = normalizeRawMessage('model-transition', 'model-transition', 1794846630930, {
            role: 'agent', content: { type: 'acp', agentId: 'custom-acp', data: {
                type: 'message', message: `Custom ACP Agent turn failed: ${raw}`,
            } }, meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'session_model_transition_apply_failed', source: 'agent_session_error', occurredAt: 1794846630930,
                agentId: 'custom-acp', sanitizedPreview: raw,
                failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error',
                    providerErrorCode: -32000, providerErrorMessage: raw } } },
        });
        const message = agent({ meta: normalized?.meta, text: `Custom ACP Agent turn failed: ${raw}` });
        const issue = presentSessionRuntimeIssue(readRuntimeIssueMessageMeta(message.meta));
        const text = resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text;
        expect(text).toBe(issue.message);
        expect(text).not.toContain('native_model_restart_required');
        expect(issue.details).toContain(raw);
    });

    it('words a usage-limit failure row like the card\'s cause, with its reset and no native prefix', () => {
        const normalized = normalizeRawMessage('quota-failure', 'quota-failure', 1794000000000, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                type: 'message', message: 'codex turn failed: Usage limit reached',
            } }, meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'usage_limit', source: 'usage_limit', occurredAt: 1794000000000, agentId: 'codex',
                sanitizedPreview: 'Codex usage limit reached. Try another connected account or try again after your limit resets.',
                usageLimit: { v: 1, resetAtMs: 1794056400000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } } },
        });
        const message = agent({ meta: normalized?.meta, text: 'codex turn failed: Usage limit reached' });
        const resetAtMs = 1794056400000;
        const now = vi.spyOn(Date, 'now').mockReturnValue(resetAtMs - 1);
        try {
            const issue = presentSessionRuntimeIssue(readRuntimeIssueMessageMeta(message.meta));
            expect(issue.reset).toBeTruthy();
            const text = resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text;
            expect(text).toBe(formatSessionFailureLine([issue.summary, issue.reset]));
            expect(text).not.toContain('codex turn failed');
            expect(text).not.toContain('Try another connected account');
            now.mockReturnValue(resetAtMs);
            expect(resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text).toBe(formatSessionFailureLine([issue.summary]));
            const stored = agent({ text: 'Usage limit reached · Resets 11:55 AM.' });
            expect(resolveTranscriptMessageDisplayText(stored, { ownerAccountId: undefined }).text).toBe(stored.text);
        } finally {
            now.mockRestore();
        }
    });

    it('gives rendering, Find and copy the same named Team refusal instead of the native fallback', () => {
        const normalized = normalizeRawMessage('failure', 'failure', 1000, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                type: 'message', message: 'Shared Team credential refused the request',
            } }, meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'team_credential', source: 'team_credential', occurredAt: 1000,
                teamCredential: { v: 1, resourceId: 'selected-resource', reasonCode: 'resource_forbidden' } } },
        });
        const message = agent({ meta: normalized?.meta, text: 'Shared Team credential refused the request' });
        const presentation = presentSessionTeamCredentialDenial({ issue: readRuntimeIssueMessageMeta(message.meta),
            resolveResourceDisplayName: () => null });
        expect(presentation).not.toBeNull();
        expect(resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text).toBe(formatSessionFailureLine([presentation?.title, presentation?.body]));
    });

    it('shows a native Agent sign-in requirement as its guidance, and a Provider credential issue as the Provider\'s', () => {
        const issueMeta = (source: 'auth_error' | 'agent_session_error') => ({ source: 'runtime', runtimeIssueV1: {
            v: 1, scope: 'primary_session', status: 'failed', code: 'provider_endpoint_auth_required', source,
            occurredAt: 1000, agentId: 'codex' } }) as AgentTextMessage['meta'];
        const providerText = 'codex turn failed: The Provider endpoint requires a credential. Add a Saved Secret to the Provider connection.';
        expect(resolveTranscriptMessageDisplayText(agent({ meta: issueMeta('auth_error'), text: providerText }), { ownerAccountId: undefined }).text)
            .toMatch(/^Codex .+ · Sign in to Codex or choose an account for Codex\.$/u);
        expect(resolveTranscriptMessageDisplayText(agent({ meta: issueMeta('agent_session_error'), text: providerText }), { ownerAccountId: undefined }).text)
            .toBe(t('session.providerEndpointFailure.authRequired'));
    });

    it.each(['provider_not_enabled_on_machine', 'provider_connection_disabled'] as const)('says %s in words, without its code', code => {
        const text = `codex turn failed: The Provider is off. (${code}) Enable the Provider.`;
        const shown = resolveTranscriptMessageDisplayText(agent({ text, meta: { source: 'runtime', runtimeIssueV1: {
            v: 1, scope: 'primary_session', status: 'failed', code, source: 'agent_session_error', occurredAt: 1000, agentId: 'codex',
            sanitizedPreview: `The Provider is off. (${code}) Enable the Provider.` } } }), { ownerAccountId: undefined }).text;
        const { titleKey, descriptionKey } = presentProviderError(code);
        expect(shown).toBe(formatSessionFailureLine([t(titleKey), t(descriptionKey)]));
        expect(shown).not.toContain(code);
    });

    it('shows readable markers to human readers, but retains tokens for the Markdown chip renderer', () => {
        const token = '[Auth](happier-ref:session:s1)';
        const message = user({
            text: `Compare ${token} and [unbound](happier-ref:session:s2)`,
            meta: { happierStructuredInputV1: { v: 1, mentions: [{ kind: 'happier.session', ref: 'session:s1', token, label: 'Auth' }] } },
        });
        expect(resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text).toBe('Compare @Session "Auth" and unbound');
        expect(resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined, preserveInlineReferences: true }).text).toBe(message.text);
        expect(resolveTranscriptMessageDisplayText(agent({ text: message.text }), { ownerAccountId: undefined }).text).toBe('Compare Auth and unbound');
    });

    it('prepares the exact source input for Markdown rendering rather than hidden message scaffolding', () => {
        expect(resolveTranscriptMessageDisplayText(user({ displayText: '**display override**' }), { ownerAccountId: undefined }).text).toBe('**display override**');
        expect(resolveTranscriptMessageDisplayText(user({
            text: '**visible**\n\nAttachments:\n[attachments]\nprivate suffix\n[/attachments]',
            meta: { happier: { kind: 'attachments.v1', payload: { attachments: [{ name: 'note', path: '/note', sizeBytes: 1 }] } } },
        }), { ownerAccountId: undefined }).text).toBe('**visible**');
        expect(resolveTranscriptMessageDisplayText(agent({ isThinking: true, text: '*Thinking...*\n\n*visible 😀*' }), { ownerAccountId: undefined }).text).toBe('visible 😀');
        expect(resolveTranscriptMessageDisplayText(user({
            text: 'Context updates since your last voice turn:\nprivate context\n\nUser said:\n**visible**',
            meta: { happier: { kind: 'voice_agent_turn.v1', payload: { v: 1, epoch: 3, role: 'user', voiceAgentId: 'mid', ts: 100 } } },
        }), { ownerAccountId: undefined })).toMatchObject({ text: '**visible**', isVoiceAgentTurn: true });
    });

    it('uses canonical visibility and developer diagnostics for thinking and unsupported content', () => {
        expect(resolveTranscriptMessageDisplayText(agent({ isThinking: true }), { ownerAccountId: undefined, thinkingDisplayMode: 'hidden' }).text).toBeNull();
        const unsupported = agent({ text: '  diagnostic payload  ', meta: { happierUnsupportedContentV1: 'unsupported-agent-output' } });
        expect(resolveTranscriptMessageDisplayText(unsupported, { ownerAccountId: undefined }).text).toBeNull();
        expect(resolveTranscriptMessageDisplayText(unsupported, { ownerAccountId: undefined, debugInformationEnabled: true })).toMatchObject({
            text: 'diagnostic payload', unsupportedContentText: 'diagnostic payload',
        });
    });
});

describe('failure line anatomy', () => {
    // Every runtime failure row the transcript draws (the /dev/session-states rows plus a native startup refusal
    // carrying its provider text): one line, "what failed · its cause or next step", ending as a sentence.
    const failureRow = (issue: Record<string, unknown>, text = 'codex turn failed: native text') => {
        const normalized = normalizeRawMessage('failure-line', 'failure-line', 1794000000000, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: text } },
            meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                occurredAt: 1794000000000, agentId: 'codex', ...issue } },
        });
        return resolveTranscriptMessageDisplayText(agent({ meta: normalized?.meta, text }), { ownerAccountId: undefined }).text;
    };
    const rows = {
        modelNotFound: failureRow({ code: 'provider_model_not_found', source: 'agent_session_error',
            failureCause: { code: 'provider_model_not_found', phase: 'turn', failureReason: 'unclassified_provider_error',
                providerErrorCode: 'model_not_found' } }),
        namedModel: failureRow({ code: 'provider_model_not_found', source: 'agent_session_error',
            failureCause: { code: 'provider_model_not_found', phase: 'turn', failureReason: 'plan',
                providerErrorCode: 'model_not_found', providerErrorMessage: "The connected account cannot use model 'example-1'." } }),
        modelTransition: failureRow({ code: 'session_model_transition_apply_failed', source: 'agent_session_error',
            sanitizedPreview: 'native_model_restart_required' }),
        teamRefusal: failureRow({ code: 'team_credential', source: 'team_credential',
            teamCredential: { v: 1, resourceId: 'r', reasonCode: 'resource_forbidden' } }),
        teamReconnect: failureRow({ code: 'team_credential', source: 'team_credential',
            teamCredential: { v: 1, resourceId: 'r', reasonCode: 'connected_service_credential_reconnect_required' } }),
        usageLimit: failureRow({ code: 'usage_limit', source: 'usage_limit',
            usageLimit: { v: 1, resetAtMs: 1794056400000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } }),
        agentSignIn: failureRow({ code: 'provider_endpoint_auth_required', source: 'auth_error' }),
        startupRefusal: failureRow({ code: 'agent_startup_rpc_rejected', source: 'agent_session_error',
            failureCause: { code: 'agent_startup_rpc_rejected', phase: 'client_start', failureReason: 'unclassified_provider_error',
                providerErrorCode: -32603, providerErrorMessage: 'stage=exec errno=EACCES' } }),
        unexplained: failureRow({ code: 'agent_session_error', source: 'agent_session_error', sanitizedPreview: 'exit 1' }),
    };

    it('names the refused model when the Agent said which one it was', () => {
        expect(rows.namedModel).toContain("'example-1'");
    });

    it.each(Object.entries(rows))('%s reads as one line ending as a sentence', (_name, text) => {
        expect(text).toBeTruthy();
        expect(text).not.toContain('\n');
        expect(text).toMatch(/[.!?。！？]$/u);
        // One capitalisation rule: every part Happier words after " · " starts as a sentence does ("· Resets Wed …");
        // the Agent's own quoted words stay as written (startupRefusal's "stage=exec …").
        if (_name !== 'startupRefusal') for (const part of text!.split(' · ').slice(1)) expect(part[0]).toBe(part[0]!.toLocaleUpperCase());
    });

    it('puts what failed before its cause on the same line', () => {
        // UISYS accepted fix 1: the model row states its cause; its actions carry the step.
        expect(rows.modelNotFound?.split(' · ')).toHaveLength(1);
        expect(rows.modelTransition?.split(' · ')).toHaveLength(2);
        // A sign-in refusal says what failed too, not only the step that fixes it (WAVE-ACCEPT-1117C).
        expect(rows.agentSignIn?.split(' · ')).toHaveLength(2);
        expect(rows.startupRefusal).toContain(' · stage=exec errno=EACCES');
    });
});

describe('native conversation missing from the Agent history', () => {
    it.each(['codex_continuation_unreachable', 'AGENT_RESUME_PROVIDER_STATE_MISSING'])('uses Resume dialog copy for %s', (code) => {
        const text = `Codex turn failed: ${code}`;
        const normalized = normalizeRawMessage('continuation', 'continuation', 100, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: text } },
            meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code, source: 'agent_session_error', occurredAt: 100, agentId: 'codex' } },
        });
        const message = agent({ meta: normalized?.meta, text });
        const shown = resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text;
        expect(shown).toBe(t('session.resumeConversationUnavailable'));
    });
});

describe('rows about what the provider refused', () => {
    it('shows a private native startup refusal when the public issue only carries its code', () => {
        const reason = 'Could not load [REDACTED_PATH]: unclosed array';
        const text = `Codex turn failed: ${reason}`;
        const meta: AgentTextMessage['meta'] = { source: 'runtime', runtimeIssueHasNativeReason: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'agent_startup_transport_failed',
                source: 'agent_session_error', occurredAt: 100, agentId: 'codex',
                failureCause: { code: 'agent_startup_transport_failed', phase: 'thread_open', failureReason: 'unknown' } } };
        expect(resolveTranscriptMessageDisplayText(agent({ meta, text }), { ownerAccountId: undefined }).text).toContain(reason);
    });

    it('says how to recover from a provider authentication refusal in a Run transcript', () => {
        const text = 'Provider turn failed: Authentication failed';
        const meta: AgentTextMessage['meta'] = { source: 'runtime', runtimeIssueHasNativeReason: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'opencode_provider_session_error',
                source: 'auth_error', occurredAt: 100, agentId: 'opencode', sanitizedPreview: 'Authentication failed',
                failureCause: { phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401,
                    providerErrorMessage: 'Authentication failed' } } };
        expect(resolveTranscriptMessageDisplayText(agent({ meta, text }), { ownerAccountId: undefined }).text)
            .toBe(t('session.providerEndpointFailure.unauthorized'));
    });
    it('keeps the host-projected reason from a Grok hook denial', () => {
        const reason = 'QA policy: BLOCKME prompts are not allowed';
        const text = `Grok turn failed: ${reason}`;
        const meta: AgentTextMessage['meta'] = { source: 'runtime', runtimeIssueHasNativeReason: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'acp_turn_failed',
                source: 'agent_session_error', occurredAt: 100, agentId: 'grok', sanitizedPreview: 'Provider session failed' } };
        expect(resolveTranscriptMessageDisplayText(agent({ meta, text }), { ownerAccountId: undefined }).text).toContain(reason);
    });

    it('shows model overload even when the provider supplied no display text', () => {
        const meta: AgentTextMessage['meta'] = { source: 'runtime',
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'claude_server_error',
                source: 'agent_status_error', occurredAt: 100, agentId: 'claude',
                usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'provider', recoverability: 'wait',
                    limitCategory: 'capacity', providerLimitId: 'server_overloaded', utilization: null, planType: null } } };
        expect(resolveTranscriptMessageDisplayText(agent({ meta, text: 'Claude turn failed: claude_server_error' }), { ownerAccountId: undefined }).text)
            .toContain(t('session.usageLimitRecovery.overloadTitle'));
    });

    it.each([
        { httpStatus: 403 },
        { inputRejected: true },
    ])('shows the specific reason in a refusal row (%j)', ({ httpStatus, inputRejected }) => {
        const reason = 'A Workspace administrator locked this turn.';
        const normalized = normalizeRawMessage('refused', 'refused', 100, {
            role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'message', message: reason } },
            meta: { source: 'runtime', runtimeIssueHasNativeReason: true,
                runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                    code: 'agent_session_error', source: 'agent_session_error', occurredAt: 100, agentId: 'claude', inputRejected,
                    failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus } } },
        });
        expect(resolveTranscriptMessageDisplayText(agent({ meta: normalized?.meta, text: reason }), { ownerAccountId: undefined }).text).toContain(reason);
    });

    it.each([
        ['billing', { code: 'claude_billing_error', failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 400 } }, 'Provider session failed'],
        ['the request', { code: 'claude_permission_error', failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 403 } }, 'The provider refused this request.'],
    ])('says %s in the App\'s own words, not the line the computer stored', (_name, issue, stored) => {
        const text = `Claude turn failed: ${stored}`;
        const normalized = normalizeRawMessage('refused', 'refused', 100, {
            role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'message', message: text } },
            meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                occurredAt: 100, agentId: 'claude', sanitizedPreview: stored, ...issue } },
        });
        const message = agent({ meta: normalized?.meta, text });
        const { summary, unexplained } = presentSessionRuntimeIssue(readRuntimeIssueMessageMeta(message.meta));
        expect(unexplained).toBe(false);
        expect(resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text).toBe(summary);
    });
});

describe('unexplained runtime failure rows', () => {
    it('reads as the plain cause, not the Agent line with its raw diagnostic', () => {
        const raw = 'Claude Agent SDK process exited before emitting a result (exitCode=1): Error: Invalid MCP configuration: MCP config file not found: /tmp/happier-1000/happier-claude-mcp-config-28V9LT/payload.json';
        const normalized = normalizeRawMessage('rejected', 'rejected', 100, {
            role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'message', message: `Claude input rejected: ${raw}` } },
            meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'agent_session_error',
                source: 'agent_session_error', occurredAt: 100, agentId: 'claude', sanitizedPreview: raw } },
        });
        const message = agent({ meta: normalized?.meta, text: `Claude input rejected: ${raw}` });
        const text = resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text;
        expect(text).toBe(presentSessionRuntimeIssue(readRuntimeIssueMessageMeta(message.meta)).summary);
        expect(text).not.toContain('/tmp/');
    });
});
