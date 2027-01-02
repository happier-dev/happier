import { describe, expect, it } from 'vitest';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeToolCallV2, normalizeToolResultV2 } from '../../../../../../cli/src/agent/tools/normalization/index';
import { extractToolResultBlocksFromSdkMessage, extractToolUseBlocksFromSdkMessage } from '../../../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/streamEvents';
import { projectClaudeJsonlLineToDirectMessages } from '../../../../../../../packages/plugins/claude/src/agent/transcripts/projection';
import { createCodexAppServerToolEventProjector } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/projection/toolEvents';

import { isRecord, readHappierActionToolResultCandidates } from './happierActionToolResult';
import { readDesignBuildActionResultReference } from './transcriptToolResultCardModel';
import { isToolCallMessageGroupableInTranscript } from '../toolCalls/isToolCallMessageGroupableInTranscript';
import { resolveToolCallsGroupSummary } from '../toolCalls/resolveToolCallsGroupPresentation';
import { buildLoadedMessageRow } from '../navigation/buildTranscriptNavigationLoadedMessages';
import { deriveTranscriptNavigationEntries } from '../navigation/deriveTranscriptNavigationEntries';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';

function saveCall(result: unknown): ToolCall {
    return {
        name: 'mcp__happier__action_execute',
        state: 'completed',
        createdAt: 1, startedAt: 1, completedAt: 2, description: null,
        input: {
            actionId: formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }),
            input: { designArtifactRef: { serverId: 'home', artifactId: 'design' } },
        },
        result,
    };
}

describe('Design Build transcript result', () => {
    it.each(['qualified', 'action.invoke'])('recognizes the Restricted CLI refusal through %s', format => {
        const input = {
            designArtifactRef: { serverId: 'home', artifactId: 'design' },
            requestId: 'f86876b8-2fa5-44bc-8cb3-c1d938d59f18', sessionId: 'requester-session',
            selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
            views: [{ id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light',
                missing: { reference: 'Restricted', built: 'Capture unavailable' } }],
        };
        const refusal = refuseAgentActionWithoutRequesterSignInV1();
        const mcp = (result: unknown) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result });
        const tool = saveCall(mcp(refusal));
        const invoked = format === 'qualified' ? { ...tool.input as object, input } : {
            actionId: 'action.invoke', input: { action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }, input },
        };
        expect(readDesignBuildActionResultReference({ ...tool, input: invoked })).toEqual({
            kind: 'waiting', designArtifactRef: input.designArtifactRef, input,
        });
        expect(readDesignBuildActionResultReference({ ...tool, input: invoked,
            result: mcp({ ...refusal, effectAttempted: true }) })).toBeNull();
        expect(readDesignBuildActionResultReference({ ...tool, input: invoked,
            result: mcp({ ...refusal, failureCause: { nativeErrorReason: 'requester_sign_in_required' } }) })).toBeNull();
    });

    it.each([
        ['handed to the person', refuseAgentActionWithoutRequesterSignInV1(), 0],
        ['really failed', { ok: false, errorCode: 'plugin_action_unavailable', error: 'Unexpected tool failure', effectAttempted: false }, 1],
    ] as const)('counts a save that was %s the same in its row, its group and its turn', (_name, refusal, failed) => {
        const tool: ToolCall = { ...saveCall({ isError: true, content: [{ type: 'text', text: JSON.stringify(refusal) }], structuredContent: refusal }),
            state: 'error' };
        tool.input = { actionId: formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }), input: {
            designArtifactRef: { serverId: 'home', artifactId: 'design' },
            requestId: 'f86876b8-2fa5-44bc-8cb3-c1d938d59f18', sessionId: 'requester-session',
            selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
            views: [{ id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light',
                missing: { reference: 'Restricted', built: 'Capture unavailable' } }],
        } };
        const message = createToolCallMessageFixture({ tool });

        expect(resolveToolStatusIndicatorKind(tool) === 'error').toBe(failed === 1);
        expect(resolveToolActionFailure(tool) !== null).toBe(failed === 1);
        expect(resolveToolCallsGroupSummary({ toolMessages: [message] })).toMatchObject({
            status: failed ? 'error' : 'completed', failed, refused: 0,
        });
        const question: Message = { kind: 'user-text', id: 'question', localId: null, seq: 1, createdAt: 1, text: 'Save the built picture' };
        const [turn] = deriveTranscriptNavigationEntries({ sessionId: 'requester-session', mode: 'all', remoteMessages: [], pins: [],
            loadedMessages: [question, { ...message, seq: 2 }].map(row => buildLoadedMessageRow('requester-session', row, undefined, undefined, undefined)) });
        expect(turn?.facts).toMatchObject({ toolCount: 1, failedCount: failed, lastToolFailed: failed === 1 });
    });

    it('recognizes a completed built/save from the recorded action envelope', () => {
        const tool = saveCall({ ok: true, result: { number: 7 } });
        expect(readDesignBuildActionResultReference(tool)).toEqual({
            designArtifactRef: { serverId: 'home', artifactId: 'design' }, number: 7,
        });
        expect(readDesignBuildActionResultReference({ ...tool, state: 'running' })).toBeNull();
    });

    it.each([
        ['Claude SDK', 'qualified'],
        ['Claude SDK', 'action.invoke'],
        ['Claude JSONL', 'qualified'],
        ['Codex', 'qualified'],
    ] as const)('keeps the %s %s save in the reply column through approval and completion', (carrier, form) => {
        const agentId = carrier === 'Codex' ? 'codex' : 'claude';
        const name = 'mcp__happier__action_execute';
        const callId = 'save-build';
        const designArtifactRef = { kind: 'artifact', serverId: 'home', artifactId: 'design' };
        const action = { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave };
        const qualifiedActionId = formatQualifiedPluginActionId(action);
        const saveInput = {
            designArtifactRef, requestId: '4bf71235-4550-4514-a798-36cb2ad66038', sessionId: 'build-session',
            selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, views: [],
        };
        // LIVE4.native-save.json: native Claude called action.invoke and returned one MCP text block with { number: 1 }.
        const input = form === 'action.invoke'
            ? { actionId: form, input: { action, input: saveInput } }
            : { actionId: qualifiedActionId, input: saveInput };
        const source = { protocol: 'native', agent: { pluginId: `happier.${agentId}`, localId: agentId } } as const;

        const transcript = (result: object) => {
            const content = [{ type: 'text', text: JSON.stringify(result) }];
            const assistant = { type: 'assistant', uuid: 'native-call', message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name, input }] } };
            const user = { type: 'user', uuid: 'native-result', message: { role: 'user', content: [
                { type: 'tool_result', tool_use_id: callId, content, is_error: false },
            ] } };
            const jsonl = (lineValue: unknown, lineStartOffsetBytes: number) => {
                const [item] = projectClaudeJsonlLineToDirectMessages({ fileRelPath: 'session.jsonl', lineStartOffsetBytes, lineValue });
                const raw = item?.raw;
                if (raw?.role !== 'agent' || !isRecord(raw.content) || raw.content.type !== 'acp') return null;
                return isRecord(raw.content.data) ? raw.content.data : null;
            };
            const codex = createCodexAppServerToolEventProjector();
            const codexItem = { type: 'mcpToolCall', id: callId, server: 'happier', tool: 'action_execute', arguments: input };
            const nativeCall = carrier === 'Claude JSONL' ? jsonl(assistant, 1)
                : carrier === 'Claude SDK' ? extractToolUseBlocksFromSdkMessage(assistant)[0]
                    : codex.project({ scopeId: 'turn', method: 'item/started', notificationParams: { item: { ...codexItem, status: 'inProgress' } } })
                        .find(event => event.type === 'tool-call');
            const nativeResult = carrier === 'Claude JSONL' ? jsonl(user, 1024)
                : carrier === 'Claude SDK' ? extractToolResultBlocksFromSdkMessage({ ...user, tool_use_result: content })[0]
                    : codex.project({ scopeId: 'turn', method: 'item/completed', notificationParams: {
                        item: { ...codexItem, status: 'completed', result: { Ok: { content } } },
                    } }).find(event => event.type === 'tool-result');
            if (!nativeCall || !('name' in nativeCall) || typeof nativeCall.name !== 'string' || !('input' in nativeCall)
                || !nativeResult || !('output' in nativeResult)) throw new Error('Expected the projected save call and result');
            const normalized = normalizeToolCallV2({ source, toolName: nativeCall.name, rawInput: nativeCall.input, callId });
            const raw = (id: string, seq: number, data: object) => {
                const row = normalizeRawMessage(id, null, seq, { role: 'agent', content: { type: 'acp', agentId, data } }, { seq });
                if (!row) throw new Error('Expected a transcript row');
                return row;
            };
            const state = createReducer();
            const call = raw('call', 1, { type: 'tool-call', id: 'call', callId, name: normalized.canonicalToolName, input: normalized.input });
            const running = reducer(state, [call]).messages.find(message => message.kind === 'tool-call');
            const output = normalizeToolResultV2({ source, rawToolName: nativeCall.name, canonicalToolName: normalized.canonicalToolName,
                rawOutput: nativeResult.output });
            const completed = reducer(state, [raw('result', 2, { type: 'tool-result', id: 'result', callId, output })])
                .messages.find(message => message.kind === 'tool-call');
            if (!running || !completed) throw new Error('Expected both transcript states');
            return { running, completed };
        };

        // The MCP request may pause at approval, then the native replay of the save can produce the build.
        const receipt = { kind: 'approval_request_created', artifactId: 'approval', actionId: qualifiedActionId };
        const approval = transcript(receipt);
        const saved = transcript({ number: 1 });
        expect.soft(isToolCallMessageGroupableInTranscript(approval.running)).toBe(false);
        expect.soft(isToolCallMessageGroupableInTranscript(approval.completed)).toBe(false);
        expect.soft(readHappierActionToolResultCandidates(approval.completed.tool.result)).toContainEqual(receipt);
        expect.soft(readDesignBuildActionResultReference(approval.completed.tool)).toBeNull();
        expect.soft(readHappierActionToolResultCandidates(saved.completed.tool.result, saved.completed.tool.input)).toContainEqual({ number: 1 });
        expect.soft(isToolCallMessageGroupableInTranscript(saved.completed)).toBe(false);
        expect(readDesignBuildActionResultReference(saved.completed.tool)).toEqual({ designArtifactRef, number: 1 });
    });

    it('shows no Build card for a refused invocation or another plugin using built/save', () => {
        const tool = saveCall({ ok: true, result: { number: 1 } });
        const input = {
            actionId: 'action.invoke',
            input: { action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }, input: { designArtifactRef: { serverId: 'home', artifactId: 'design' } } },
        };
        expect(readDesignBuildActionResultReference({ ...tool, input, result: { ok: false, errorCode: 'forbidden' } })).toBeNull();
        expect(readDesignBuildActionResultReference({ ...tool, input: {
            ...input, input: { ...input.input, action: { ...input.input.action, pluginId: 'acme.other' } },
        } })).toBeNull();
    });

    it('keeps the original failed-look words from the saved row', () => {
        const failedLook = { title: 'The site did not open', reason: 'The route returned 404', viewIds: ['phone'] };
        const tool = saveCall({ structuredContent: { ok: true, result: { failedLook } } });
        expect(readDesignBuildActionResultReference(tool)).toEqual({
            designArtifactRef: { serverId: 'home', artifactId: 'design' }, failedLook,
        });
        expect(readDesignBuildActionResultReference(saveCall({ ok: false, errorCode: 'artifact_design_build_input_invalid' }))).toBeNull();
    });
});
