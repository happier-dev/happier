import type { ToolCall } from "../../../messages/messageTypes.js";
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { resolveToolEnvelopeMeta } from '@happier-dev/protocol/tools/v2/meta';
import { normalizeToolInputForRendering } from "../normalize/inputNormalization.js";
import { canonicalizeToolNameForRendering } from "../normalize/nameInference.js";
import { isNativeCommandDeclined } from "../../toolStatusIndicatorKind.js";
import { asRecord } from "../normalize/_shared.js";
import { normalizeToolResultForRendering } from "../normalize/resultNormalization.js";
import { projectHappierToolsRunForRendering } from "../parse/happierToolsShellBridge.js";

function inferDescriptionFromInput(input: unknown): string | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const raw = (input as Record<string, unknown>).description;
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

export function normalizeToolCallForRendering(tool: ToolCall): ToolCall {
    const parsedInput = maybeParseJson(tool.input);
    const parsedResult = maybeParseJson(tool.result);

    const nextName = canonicalizeToolNameForRendering(tool.name, parsedInput, tool.description);
    const nextDescription =
        typeof tool.description === 'string' && tool.description.trim().length > 0
            ? tool.description
            : inferDescriptionFromInput(parsedInput);
    // A declined command never ran, so it stays the command the person declined.
    const script = nextName === 'Bash' && !isNativeCommandDeclined(parsedResult)
        ? projectHappierToolsRunForRendering(parsedInput, tool.result, tool.state === 'error')
        : null;
    if (script) return { ...tool, name: 'Script', description: nextDescription, ...script };
    const nextInput = normalizeToolInputForRendering({
        toolName: tool.name,
        canonicalToolName: nextName,
        input: parsedInput,
    });
    const terminalResult = tool.state === 'error' || tool.state === 'completed' ? asRecord(parsedResult) : null;
    const value = terminalResult?.value;
    let wrappedText: string | null = null;
    if (terminalResult && typeof value === 'string' && value.trim()) {
        const keys = Object.keys(terminalResult);
        if (tool.state === 'error' && keys.every((key) => key === 'value' || key.startsWith('_'))) {
            wrappedText = value;
        } else if (tool.state === 'completed'
            // The MCP normalizer cannot distinguish a native { value } result from a wrapped string.
            && keys.every((key) => key === 'value' || key === '_acp' || key === '_happier' || key === '_happy' || key === '_raw')
            && (asRecord(terminalResult._acp) || resolveToolEnvelopeMeta(terminalResult))) {
            wrappedText = value;
        }
    }
    const nextResult = wrappedText ?? normalizeToolResultForRendering({ canonicalToolName: nextName, result: parsedResult });

    const nameChanged = nextName !== tool.name;
    const descriptionChanged = nextDescription !== tool.description;
    const inputChanged = nextInput !== tool.input;
    const resultChanged = nextResult !== tool.result;
    if (!nameChanged && !descriptionChanged && !inputChanged && !resultChanged) return tool;
    return { ...tool, name: nextName, description: nextDescription, input: nextInput, result: nextResult };
}
