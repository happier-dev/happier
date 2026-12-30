import { actionSearchText, readCachedActionSpecSearchText } from '@happier-dev/protocol/actions/actionCatalog';
import { findActionSpec, PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import { readCompleteActionSpecV1 } from '@happier-dev/protocol/actions/actionSpecSections';
import { normalizeToolSearchQueryV1, scoreToolSearchMatchV1 } from '@happier-dev/protocol/tools/toolCatalogSearchV1';
import { formatCompactToolSignatureV1 } from '@happier-dev/protocol/tools/formatCompactToolSignatureV1';
import { REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1 } from '@happier-dev/protocol/reviews/reviewApplyV1';
import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps } from '@happier-dev/protocol';

import { isSessionToolsBootstrapAction } from '@/agent/tools/happierTools/actionToolCatalog';
import type { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import type { SessionMcpCustomToolsBridge } from './sessionMcpToolsBridge';

/** A broad word matches hundreds of tools; the same default as `action.spec.search`. */
const DEFAULT_QUERY_MATCHES = 20;

type Execute = ReturnType<typeof createActionToolExecutorBridge>['executeActionByToolName'];
type SessionToolActions = Required<Pick<ActionExecutorDeps, 'sessionToolsSearch' | 'sessionToolsDescribe' | 'sessionToolsCall'>>;
type ToolCallResult = ActionExecuteResult & Readonly<{ signInMessage?: string }>;
type CallTool = (...args: Parameters<SessionToolActions['sessionToolsCall']>) => Promise<ToolCallResult>;

function projectSessionToolCallResult(outcome: ToolCallResult) {
  if (outcome.ok) return { ok: true as const, result: outcome.result ?? null };
  return { ok: false as const, errorCode: outcome.errorCode,
    ...(outcome.signInMessage ? { signInMessage: outcome.signInMessage } : {}),
    ...(outcome.failureCause ? { refusalCause: outcome.failureCause } : {}),
  };
}

/** Project an MCP invocation through the same tools.call result contract in every host. */
export async function projectSessionMcpToolCallResult(invoke: () => ReturnType<SessionMcpCustomToolsBridge['call']>) {
  return projectSessionToolCallResult(await invoke());
}

function summary(source: string, tool: string, description?: string | null) {
  return {
    id: source === 'happier' ? tool : `${source}/${tool}`, source, tool,
    ...(description ? { description } : {}),
  };
}

export function projectSessionToolSearch(
  input: Parameters<SessionToolActions['sessionToolsSearch']>[0],
  actionResult: unknown,
  custom: Awaited<ReturnType<SessionMcpCustomToolsBridge['list']>>,
) {
  const actionSpecs = actionResult === undefined ? []
    : PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.search'].parse(actionResult).actionSpecs;
  const normalized = normalizeToolSearchQueryV1(input.query ?? '');
  const scored = [
    ...actionSpecs
      .filter(action => !isSessionToolsBootstrapAction(action.id))
      .map(action => {
        const item = summary('happier', action.id, action.description);
        const hostSpec = findActionSpec(action.id);
        const match = scoreToolSearchMatchV1({
          id: item.id,
          title: action.title,
          searchText: hostSpec ? readCachedActionSpecSearchText(hostSpec) : actionSearchText(action),
        }, normalized);
        // `action.spec.search` already matched this Action against full daemon/plugin metadata.
        return { item, title: action.title, score: match.score > 0 ? match.score : 1, matchesAllTokens: match.matchesAllTokens };
      }),
    ...custom.tools.flatMap(tool => {
      const item = summary(tool.source, tool.name, tool.description);
      const match = scoreToolSearchMatchV1({
        id: item.id,
        title: tool.name,
        searchText: `${tool.source} ${tool.description ?? ''}`,
      }, normalized);
      return match.score > 0 ? [{ item, title: tool.name, ...match }] : [];
    }),
  ].sort((left, right) => {
    if (left.matchesAllTokens !== right.matchesAllTokens) return left.matchesAllTokens ? -1 : 1;
    return right.score - left.score || left.title.localeCompare(right.title);
  });
  const limit = input.limit === undefined && normalized.text ? DEFAULT_QUERY_MATCHES : input.limit ?? scored.length;
  const more = scored.length - limit;
  return {
    tools: scored.slice(0, limit).map(match => match.item),
    ...(more > 0 ? { more } : {}),
    ...(custom.warnings.length > 0 ? { warnings: [...custom.warnings] } : {}),
  };
}

export async function describeSessionTool(
  input: Parameters<SessionToolActions['sessionToolsDescribe']>[0],
  params: Readonly<{
    signal?: AbortSignal;
    readAction: Parameters<typeof readCompleteActionSpecV1>[0]['read'];
    describeCustom?: SessionMcpCustomToolsBridge['describe'];
  }>,
) {
  const { source, tool } = input;
  const description = source === 'happier' && !isSessionToolsBootstrapAction(tool)
    ? await readCompleteActionSpecV1({
        actionId: tool, signal: params.signal, includeOutputSchema: false, read: params.readAction,
      })
    : await params.describeCustom?.(source, tool, params.signal);
  if (!description) throw Object.assign(new Error('Tool unavailable.'), { code: 'unknown_tool' });
  const inputSchema = description.inputSchema ?? { type: 'object' };
  return { ...summary(source, tool, description.description), inputSchema, signature: formatCompactToolSignatureV1(tool, inputSchema) };
}

export function bindSessionToolActions(params: Readonly<{
  bridge: SessionMcpCustomToolsBridge;
  sessionId?: string;
  execute: Execute;
}>): SessionToolActions & { callTool: CallTool } {
  const callTool: CallTool = async (input, ctx) => {
    const { source, tool, args = {} } = input;
    if (source !== 'happier') {
      const outcome = await params.bridge.call({ source, toolName: tool, args,
        ...(ctx.approvalOrigin?.kind === 'transcript_tool_call' ? { toolCallId: ctx.approvalOrigin.toolCallId } : {}),
      }, ctx.signal);
      // A third-party MCP error can contain private text. Only surface the host's sign-in guidance.
      return outcome.ok ? { ok: true, result: outcome.result ?? null }
        : { ...outcome, error: outcome.signInMessage ?? outcome.errorCode };
    }
    if (isSessionToolsBootstrapAction(tool)) return { ok: false, errorCode: 'unknown_tool', error: 'unknown_tool' };
    const outcome = await params.execute('action_execute', { actionId: tool, input: args }, params.sessionId, {
      signal: ctx.signal, approvalOrigin: ctx.approvalOrigin,
    });
    return outcome.ok ? { ok: true, result: outcome.result ?? null }
      : { ok: false, errorCode: outcome.errorCode, error: outcome.error,
        ...(outcome.failureCause ? { failureCause: outcome.failureCause } : {}),
      };
  };
  return {
    async sessionToolsSearch(input, ctx) {
      const [actions, custom] = await Promise.all([
        params.execute('action_execute', {
          actionId: 'action.spec.search',
          input: { ...input, limit: null },
        }, params.sessionId, { signal: ctx.signal }),
        params.bridge.list(ctx.signal),
      ]);
      if (!actions.ok) throw createActionExecuteFailureError(actions);
      return projectSessionToolSearch(input, actions.result, custom);
    },
    async sessionToolsDescribe(input, ctx) {
      return await describeSessionTool(input, {
        signal: ctx.signal,
        readAction: async args => {
          const result = await params.execute('action_execute', { actionId: 'action.spec.get', input: args },
            params.sessionId, { signal: ctx.signal });
          if (!result.ok) throw createActionExecuteFailureError(result);
          return result.result;
        },
        describeCustom: params.bridge.describe,
      });
    },
    callTool,
    async sessionToolsCall(input, ctx) {
      const outcome = await callTool(input, ctx);
      if (input.source === 'happier' && !outcome.ok && outcome.errorCode === REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1) {
        throw createActionExecuteFailureError(outcome);
      }
      return projectSessionToolCallResult(outcome);
    },
  };
}
