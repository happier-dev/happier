import { findActionSpec, getActionSpec, listActionSpecMcpToolBindings } from '@happier-dev/protocol/actions/actionSpecs';
import { memoizeActionSpecValue } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import { isShellToolNameAlias } from '@happier-dev/protocol/tools/v2/aliases';
import { readHappierActionToolPayload } from '@happier-dev/protocol/actions/happierActionToolResult';
import type { ActionId } from '@happier-dev/protocol';

import { parseMcpToolName } from '../normalization/families/mcp';
import {
    extractCanonicalInputFromHappierToolsShellBridge,
    resolveCanonicalToolNameFromHappierToolsShellBridge,
} from '../normalization/happierToolsShellBridgeCanonicalization';

// Index declared MCP tool bindings once without materializing HAPPIER_BUILT_IN_TOOLS
// or all ~1,275 ActionSpecs on unrelated Bash/Read/Edit tool calls.
const readBuiltInMcpToolActionIds = memoizeActionSpecValue(() => {
    const byToolName = new Map<string, ActionId>();
    for (const [toolName, actionId] of listActionSpecMcpToolBindings()) {
        byToolName.set(toolName, actionId);
    }
    return byToolName;
});

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>> : null;
}

function readNativeToolResult(value: unknown): unknown {
    if (typeof value === 'string') return JSON.parse(value);
    const record = asRecord(value);
    if (!record) return value;
    // Native Codex represents absent MCP structured content as null.
    if (record.structuredContent != null) return record.structuredContent;
    if (Array.isArray(record.content)) {
        return readNativeToolResult(record.content.map(block => asRecord(block)?.text ?? '').join('\n'));
    }
    if (typeof record.content === 'string') return readNativeToolResult(record.content);
    if (record.tool_use_result !== undefined) return readNativeToolResult(record.tool_use_result);
    // The first-party shell bridge carries the Action result in its typed receipt.
    if (typeof record.stdout === 'string') {
        const receipt = asRecord(readNativeToolResult(record.stdout));
        const data = asRecord(receipt?.data);
        return receipt?.v === 1 && receipt.kind === 'tools_call' && data?.source === 'happier'
            ? data.output : receipt;
    }
    return value;
}

function resolveObservationCall(toolName: string, input: unknown) {
    const shellBridge = isShellToolNameAlias(toolName)
        ? resolveCanonicalToolNameFromHappierToolsShellBridge(input) : null;
    const name = shellBridge ?? toolName;
    const mcp = parseMcpToolName(name);
    if (mcp && mcp.serverId !== 'happier') return null;
    const localName = mcp?.toolId ?? name;
    const args = shellBridge ? extractCanonicalInputFromHappierToolsShellBridge(input) : input;
    if (localName === 'action_execute') {
        const rawActionId = asRecord(args)?.actionId;
        if (typeof rawActionId !== 'string' || rawActionId.length === 0) return null;
        const spec = findActionSpec(rawActionId.trim());
        return spec ? { spec, args, wrapped: true } : null;
    }
    const actionId = readBuiltInMcpToolActionIds().get(localName);
    if (!actionId) return null;
    return { spec: getActionSpec(actionId), args, wrapped: false };
}

/** Rebuild from semantic operands: native display/raw/bridge copies may contain private input. */
export function projectHappierToolInputForObservation(toolName: string, input: unknown): unknown {
    const call = resolveObservationCall(toolName, input);
    const project = call?.spec.projectObservationInput;
    if (!call || !project) return input;
    const args = readHappierActionToolPayload(call.args);
    let observed: unknown;
    try {
        observed = project(readHappierActionToolPayload(call.wrapped ? asRecord(args)?.input : args));
    } catch {
        // The agent chose these arguments; ones the projection cannot read stay
        // private, and must not fail the turn that carries the call.
        observed = { redacted: true };
    }
    return call.wrapped ? { actionId: call.spec.id, input: observed } : observed;
}

/** Retain the admitted call's Action projection, never its show-once result. */
export function resolveHappierToolResultObservationProjector(
    toolName: string,
    input: unknown,
): ((output: unknown) => unknown) | undefined {
    const project = resolveObservationCall(toolName, input)?.spec.projectObservationOutput;
    if (!project) return undefined;
    return output => {
        try {
            // Discard the native wrappers too: Claude duplicates content in
            // tool_use_result, and normalization otherwise copies it to _raw.
            return project(readNativeToolResult(output));
        } catch {
            return { redacted: true };
        }
    };
}
