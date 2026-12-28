import { readFileSync } from 'node:fs';
import { normalizeToolCallForRendering } from '@happier-dev/session-core';
import { canonicalizeCodexRolloutToolName } from '../../../../../../packages/plugins/codex/src/agent/rollout/projection/toolInvocation';
import { buildGeminiAcpToolNameResolver } from '../../../../../../packages/plugins/gemini/src/agent/acp/toolNames';
import { describe, expect, it } from 'vitest';

import { normalizeAntigravityToolName } from '../../../../../../packages/plugins/antigravity/src/agent/normalize/toolNames';
import { normalizeToolCallV2, normalizeToolResultV2 } from './index';
import { asRecord, firstFixtureEvent, loadToolTraceFixture, toolNormalizationSource, toolNormalizationSourceForTrace } from './fixtures.v1.testkit';

describe('tool normalization fixtures (v1): catalog coverage', () => {
  it('uses the same tool families when recording and rendering Antigravity transcript calls', () => {
    const records = readFileSync(new URL(
      '../../../../../../packages/plugins/antigravity/src/agent/cliPrint/transcript/__fixtures__/transcript_full.semantic.sanitized.jsonl',
      import.meta.url,
    ), 'utf8').trim().split('\n').map((line): unknown => JSON.parse(line));
    const calls = records.flatMap((record) => {
      const tools = asRecord(record)?.tool_calls;
      return Array.isArray(tools) ? tools.flatMap((tool) => {
        const call = asRecord(tool);
        return typeof call?.name === 'string' ? [{ name: call.name, args: call.args }] : [];
      }) : [];
    });
    const emitted = calls.map(({ name, args }) => ({
      recorded: normalizeToolCallV2({
        source: toolNormalizationSource('acp', 'antigravity'), toolName: name, rawInput: args,
      }).canonicalToolName,
      rendered: normalizeToolCallForRendering({ name, input: args, state: 'running', createdAt: 0,
        startedAt: null, completedAt: null, description: null }).name,
    }));
    expect(emitted).toEqual([
      { recorded: 'LS', rendered: 'LS' },
      { recorded: 'Read', rendered: 'Read' },
    ]);
  });

  it('uses the Antigravity edit alias for both individual edits and retained batch changes', () => {
    const name = normalizeAntigravityToolName({ sourceName: 'file_action', input: { action: 'replace' } });
    for (const [input, expected] of [
      [{ path: '/repo/file.ts', action: 'replace' }, 'Edit'],
      [{ changes: { '/repo/file.ts': { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b' } } }, 'Patch'],
    ] as const) {
      expect(normalizeToolCallV2({
        source: toolNormalizationSource('acp', 'antigravity'), toolName: name, rawInput: input,
      }).canonicalToolName).toBe(expected);
      expect(normalizeToolCallForRendering({ name, input, state: 'running', createdAt: 0,
        startedAt: null, completedAt: null, description: null }).name).toBe(expected);
    }
  });

  it('includes baseline coverage across protocols/providers', () => {
    const fixtures = loadToolTraceFixture();
    const keys = Object.keys(fixtures.examples);

    expect(keys).toEqual(expect.arrayContaining([
      'acp/auggie/tool-call/Bash',
      'acp/opencode/tool-call/execute',
      'acp/gemini/permission-request/edit',
      'acp/codex/tool-call/execute',
      'codex/codex/tool-call/CodexBash',
      'claude/claude/tool-call/Bash',
    ]));
  });

  it('applies key canonical tool-call transformations (execute→Bash, CodexDiff→Diff, CodexPatch→Patch, GeminiReasoning→Reasoning)', () => {
    const fixtures = loadToolTraceFixture();

    const exec = firstFixtureEvent(fixtures, 'acp/opencode/tool-call/execute');
    expect(exec).toBeTruthy();
    const execPayload = asRecord(exec?.payload) ?? {};
    const execNorm = normalizeToolCallV2({
      source: toolNormalizationSource('acp', 'opencode'),
      toolName: String(execPayload.name ?? ''),
      rawInput: execPayload.input,
      callId: typeof execPayload.callId === 'string' ? execPayload.callId : undefined,
    });
    expect(execNorm.canonicalToolName).toBe('Bash');

    const codexBash = firstFixtureEvent(fixtures, 'codex/codex/tool-call/CodexBash');
    expect(codexBash).toBeTruthy();
    const codexBashPayload = asRecord(codexBash?.payload) ?? {};
    const codexBashNorm = normalizeToolCallV2({
      source: toolNormalizationSource('codex', 'codex'),
      toolName: String(codexBashPayload.name ?? ''),
      rawInput: codexBashPayload.input,
      callId: typeof codexBashPayload.callId === 'string' ? codexBashPayload.callId : undefined,
    });
    expect(codexBashNorm.canonicalToolName).toBe('Bash');
    expect(typeof asRecord(codexBashNorm.input)?.command).toBe('string');

    const codexDiff = firstFixtureEvent(fixtures, 'codex/codex/tool-call/CodexDiff');
    expect(codexDiff).toBeTruthy();
    const codexDiffPayload = asRecord(codexDiff?.payload) ?? {};
    const codexDiffNorm = normalizeToolCallV2({
      source: toolNormalizationSource('codex', 'codex'),
      toolName: canonicalizeCodexRolloutToolName(String(codexDiffPayload.name ?? '')).canonicalToolName,
      rawInput: codexDiffPayload.input,
      callId: typeof codexDiffPayload.callId === 'string' ? codexDiffPayload.callId : undefined,
    });
    expect(codexDiffNorm.canonicalToolName).toBe('Diff');
    expect(typeof asRecord(codexDiffNorm.input)?.unified_diff).toBe('string');

    const codexPatch = firstFixtureEvent(fixtures, 'codex/codex/tool-call/CodexPatch');
    expect(codexPatch).toBeTruthy();
    const codexPatchPayload = asRecord(codexPatch?.payload) ?? {};
    const codexPatchNorm = normalizeToolCallV2({
      source: toolNormalizationSource('codex', 'codex'),
      toolName: canonicalizeCodexRolloutToolName(String(codexPatchPayload.name ?? '')).canonicalToolName,
      rawInput: codexPatchPayload.input,
      callId: typeof codexPatchPayload.callId === 'string' ? codexPatchPayload.callId : undefined,
    });
    expect(codexPatchNorm.canonicalToolName).toBe('Patch');
    expect(asRecord(asRecord(codexPatchNorm.input)?.changes)).toBeTruthy();

    const reasoning = firstFixtureEvent(fixtures, 'acp/gemini/tool-call/GeminiReasoning');
    expect(reasoning).toBeTruthy();
    const reasoningPayload = asRecord(reasoning?.payload) ?? {};
    const reasoningNorm = normalizeToolCallV2({
      source: toolNormalizationSource('acp', 'gemini'),
      toolName: String(buildGeminiAcpToolNameResolver({})({ toolName: String(reasoningPayload.name ?? ''), toolCallId: 'reasoning', input: {}, context: { toolCallCountSincePrompt: 0 } })),
      rawInput: reasoningPayload.input,
      callId: typeof reasoningPayload.callId === 'string' ? reasoningPayload.callId : undefined,
    });
    expect(reasoningNorm.canonicalToolName).toBe('Reasoning');
  });

  it('canonicalizes ACP lowercase tool names into canonical families (including heuristics for edit/write/fetch)', () => {
    const fixtures = loadToolTraceFixture();

    const normalizeFirst = (key: string, index = 0) => {
      const event = fixtures.examples[key]?.[index];
      if (!event) throw new Error(`Missing fixture: ${key}`);
      const payload = asRecord(event.payload) ?? {};
      return normalizeToolCallV2({
        source: toolNormalizationSourceForTrace(event),
        toolName: String(payload.name ?? ''),
        rawInput: payload.input,
        callId: typeof payload.callId === 'string' ? payload.callId : undefined,
      });
    };

    expect(normalizeFirst('acp/opencode/tool-call/execute').canonicalToolName).toBe('Bash');
    expect(normalizeFirst('acp/codex/tool-call/execute').canonicalToolName).toBe('Bash');
    expect(normalizeFirst('acp/gemini/tool-call/execute').canonicalToolName).toBe('Bash');

    expect(normalizeFirst('acp/opencode/tool-call/read').canonicalToolName).toBe('Read');
    expect(normalizeFirst('acp/codex/tool-call/read').canonicalToolName).toBe('Read');
    expect(normalizeFirst('acp/gemini/tool-call/read').canonicalToolName).toBe('Read');

    expect(normalizeFirst('acp/gemini/tool-call/glob').canonicalToolName).toBe('Glob');
    expect(normalizeFirst('claude/claude/tool-call/Glob').canonicalToolName).toBe('Glob');

    expect(normalizeFirst('acp/opencode/tool-call/search').canonicalToolName).toBe('CodeSearch');
    expect(normalizeFirst('acp/codex/tool-call/search').canonicalToolName).toBe('CodeSearch');
    expect(normalizeFirst('acp/gemini/tool-call/search').canonicalToolName).toBe('CodeSearch');
    expect(normalizeFirst('acp/auggie/tool-call/search').canonicalToolName).toBe('CodeSearch');

    expect(normalizeFirst('acp/opencode/tool-call/edit', 0).canonicalToolName).toBe('Write');
    expect(normalizeFirst('acp/opencode/tool-call/edit', 1).canonicalToolName).toBe('Edit');
    expect(normalizeFirst('acp/codex/tool-call/edit', 0).canonicalToolName).toBe('Patch');

    expect(normalizeFirst('acp/gemini/tool-call/write', 0).canonicalToolName).toBe('Write');
    expect(normalizeFirst('acp/gemini/tool-call/write', 1).canonicalToolName).toBe('TodoWrite');

    expect(normalizeFirst('acp/auggie/tool-call/fetch', 0).canonicalToolName).toBe('WebSearch');
    expect(normalizeFirst('acp/auggie/tool-call/fetch', 1).canonicalToolName).toBe('WebFetch');
  });

  it('normalizes MCP generic tools into a stable safe-display shape (title/subtitle + canonical fields)', () => {
    const fixtures = loadToolTraceFixture();
    const call = firstFixtureEvent(fixtures, 'codex/codex/tool-call/mcp__happier__change_title');
    expect(call).toBeTruthy();
    const callPayload = asRecord(call?.payload) ?? {};
    const callNorm = normalizeToolCallV2({
      source: toolNormalizationSource('codex', 'codex'),
      toolName: String(callPayload.name ?? ''),
      rawInput: callPayload.input,
      callId: typeof callPayload.callId === 'string' ? callPayload.callId : undefined,
    });
    expect(callNorm.canonicalToolName).toBe('change_title');
    const input = asRecord(callNorm.input);
    expect(typeof input?.title).toBe('string');

    const result = firstFixtureEvent(fixtures, 'codex/codex/tool-call-result/mcp__happier__change_title');
    expect(result).toBeTruthy();
    const resultPayload = asRecord(result?.payload) ?? {};
    const resultNorm = normalizeToolResultV2({
      source: toolNormalizationSource('codex', 'codex'),
      rawToolName: String(callPayload.name ?? ''),
      canonicalToolName: callNorm.canonicalToolName,
      rawOutput: resultPayload.output,
    });
    const out = asRecord(resultNorm);
    expect(typeof out?.title).toBe('string');
  });

  it('promotes Happier shell-bridge tool calls to the underlying built-in or MCP tool', () => {
    const bridgeChangeTitle = normalizeToolCallV2({
      source: toolNormalizationSource('acp', 'pi'),
      toolName: 'execute',
      callId: 'run_shell_command-1',
      rawInput: {
        command:
          `happier tools call --source happier --tool change_title --args-json '{"title":"Pi Tools Proof 2026-03-06"}' --json`,
        happierToolsShellBridge: {
          kind: 'call',
          rawCommand:
            `happier tools call --source happier --tool change_title --args-json '{"title":"Pi Tools Proof 2026-03-06"}' --json`,
          sessionId: null,
          directory: null,
          source: 'happier',
          tool: 'change_title',
          argsJson: '{"title":"Pi Tools Proof 2026-03-06"}',
          args: { title: 'Pi Tools Proof 2026-03-06' },
          json: true,
        },
      },
    });
    expect(bridgeChangeTitle.canonicalToolName).toBe('change_title');
    expect(asRecord(bridgeChangeTitle.input)).toMatchObject({ title: 'Pi Tools Proof 2026-03-06' });

    const changeTitleResult = normalizeToolResultV2({
      source: toolNormalizationSource('acp', 'pi'),
      rawToolName: 'execute',
      canonicalToolName: 'change_title',
      rawOutput: { stdout: 'Successfully changed chat title to: "Pi Tools Proof 2026-03-06"', exit_code: 0 },
    });
    expect(asRecord(changeTitleResult)).toMatchObject({ title: 'Pi Tools Proof 2026-03-06' });

    const toolsCallEnvelope = {
      v: 1,
      ok: true,
      kind: 'tools_call',
      data: {
        source: 'happier',
        tool: 'change_title',
        isError: false,
        output: { success: true, title: 'Pi Tools Proof 2026-03-06' },
      },
    };
    const toolsCallText = JSON.stringify(toolsCallEnvelope);

    const toolsCallJsonStdout = normalizeToolResultV2({
      source: toolNormalizationSource('acp', 'pi'),
      rawToolName: 'execute',
      canonicalToolName: 'change_title',
      rawOutput: { stdout: toolsCallText, exit_code: 0 },
    });
    expect(asRecord(toolsCallJsonStdout)).toMatchObject({ title: 'Pi Tools Proof 2026-03-06' });

    const toolsCallJsonContent = normalizeToolResultV2({
      source: toolNormalizationSource('acp', 'pi'),
      rawToolName: 'execute',
      canonicalToolName: 'change_title',
      rawOutput: { content: [{ type: 'text', text: toolsCallText }], isError: false },
    });
    expect(asRecord(toolsCallJsonContent)).toMatchObject({ title: 'Pi Tools Proof 2026-03-06' });

    const bridgeCustomMcp = normalizeToolCallV2({
      source: toolNormalizationSource('acp', 'auggie'),
      toolName: 'execute',
      callId: 'run_shell_command-2',
      rawInput: {
        command:
          `happier tools call --source qa_marker_stdio_20260306 --tool get_marker --args-json '{}' --json`,
        happierToolsShellBridge: {
          kind: 'call',
          rawCommand:
            `happier tools call --source qa_marker_stdio_20260306 --tool get_marker --args-json '{}' --json`,
          sessionId: null,
          directory: null,
          source: 'qa_marker_stdio_20260306',
          tool: 'get_marker',
          argsJson: '{}',
          args: {},
          json: true,
        },
      },
    });
    expect(bridgeCustomMcp.canonicalToolName).toBe('mcp__qa_marker_stdio_20260306__get_marker');
    expect(asRecord(bridgeCustomMcp.input)?._mcp).toBeTruthy();

    const customMcpResult = normalizeToolResultV2({
      source: toolNormalizationSource('acp', 'auggie'),
      rawToolName: 'execute',
      canonicalToolName: 'mcp__qa_marker_stdio_20260306__get_marker',
      rawOutput: { stdout: '{"renamed":true,"marker":"qa-marker-stdio-20260306"}', exit_code: 0 },
    });
    // MSG-REDUCE-2: previews read the kept stream rather than a stored text mirror.
    expect(asRecord(customMcpResult)).toMatchObject({ stdout: '{"renamed":true,"marker":"qa-marker-stdio-20260306"}' });
  });
});
