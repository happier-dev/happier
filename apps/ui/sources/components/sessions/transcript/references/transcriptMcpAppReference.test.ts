import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MCP_APP_TOOL_ITEM_META_KEY } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeToolCallForRendering } from '@happier-dev/session-core/tools';
import { expect, it, vi } from 'vitest';

import { readTranscriptToolResultCardKind } from './transcriptToolResultCardModel';

it('projects shell and ACP MCP Apps once while preserving ordinary and foreign results', () => {
    const mcpToolName = getActionSpec(SESSION_TOOLS_CALL_ACTION_ID_V1).bindings?.mcpToolName;
    const priorResult = { content: [{ type: 'text', text: 'Ready' }] };
    const appRef = '75cc6f26-4d8c-4813-a3f7-257ae8827d1d';
    const appResult = { ...priorResult, _meta: { [MCP_APP_TOOL_ITEM_META_KEY]: appRef } };
    const managedName = `mcp__happier__${mcpToolName}`;
    const managedInput = { source: 'mcp/source', tool: 'forecast', args: { location: 'Paris' } };
    const plainJson = JSON.stringify({ ok: true, result: priorResult });
    const acpJson = JSON.stringify({ ok: true, result: { ok: true, result: appResult } });
    const shellJson = JSON.stringify({ v: 1, kind: 'tools_call', ok: true,
        data: { source: 'source', tool: 'forecast', isError: false, output: appResult } });
    const shellInput = {
        location: 'Paris',
        _happier: { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'Bash', canonicalToolName: 'mcp__source__forecast' },
        happierToolsShellBridge: { kind: 'call', source: 'source', tool: 'forecast', rawCommand: 'happier tools call',
            sessionId: null, directory: null, argsJson: '{"location":"Paris"}', args: { location: 'Paris' }, json: true, agentBridge: true },
    };
    const state = createReducer();
    const parse = vi.spyOn(JSON, 'parse');
    let payloadParses: readonly unknown[];
    try {
        for (const [id, name, input, content, expected] of [
            ['ordinary', managedName, managedInput, { content: plainJson }, false],
            ['foreign', 'OtherTool', managedInput, { content: acpJson }, false],
            ['acp', managedName, managedInput, { content: acpJson }, true],
            ['shell', 'mcp__source__forecast', shellInput, { stdout: shellJson }, true],
            ['direct', 'mcp__source__forecast', { location: 'Paris', _mcp: { title: 'Forecast' } }, appResult, true],
        ] as const) {
            const message = (suffix: string, block: NonNullable<Extract<Parameters<typeof reducer>[1][number], { role: 'agent' }>['content']>[number]) => ({
                id: `${id}-${suffix}`, role: 'agent' as const, localId: null, createdAt: 1, isSidechain: false, content: [block],
            });
            reducer(state, [message('call', {
                type: 'tool-call', id, name, input, description: null, uuid: `${id}-call`, parentUUID: null,
            })]);
            const updated = reducer(state, [message('result', {
                type: 'tool-result', tool_use_id: id, content, is_error: false, uuid: `${id}-result`, parentUUID: null,
            })]).messages.find((row) => row.kind === 'tool-call');
            expect(updated?.tool.result).toEqual(content);
            expect(updated?.tool).toBeDefined();
            if (!updated) throw new Error('Expected the published tool call');
            expect(updated.tool).toMatchObject(expected ? {
                mcpApp: { appRef, title: 'forecast', input: { location: 'Paris' }, result: priorResult },
            } : { result: content });
            expect(readTranscriptToolResultCardKind(updated.tool)).toBe(expected ? 'mcp-app' : null);
            const renderTool = normalizeToolCallForRendering(updated.tool);
            expect(readTranscriptToolResultCardKind(renderTool)).toBe(expected ? 'mcp-app' : null);
            expect(renderTool.mcpApp).toBe(updated.tool.mcpApp);
        }
        payloadParses = parse.mock.calls.flatMap(([input]) => input === acpJson || input === shellJson || input === plainJson ? [input] : []);
    } finally {
        parse.mockRestore();
    }
    expect(payloadParses).toEqual([plainJson, acpJson, shellJson]);
});
