import type { ToolCall } from "../../../messages/messageTypes.js";
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { normalizeToolInputForRendering } from "../normalize/inputNormalization.js";
import { canonicalizeToolNameForRendering } from "../normalize/nameInference.js";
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
    const script = nextName === 'Bash' ? projectHappierToolsRunForRendering(parsedInput, tool.result) : null;
    if (script) return { ...tool, name: 'Script', description: nextDescription, ...script };
    const nextInput = normalizeToolInputForRendering({
        toolName: tool.name,
        canonicalToolName: nextName,
        input: parsedInput,
    });
    const failedResult = tool.state === 'error' ? asRecord(parsedResult) : null;
    const value = failedResult?.value;
    // The CLI stores primitive results under value with underscore-prefixed metadata.
    // Keep structured tool output intact when it carries additional payload fields.
    const wrappedError = failedResult && typeof value === 'string' && value.trim()
        && Object.keys(failedResult).every((key) => key === 'value' || key.startsWith('_'))
        ? value : null;
    const nextResult = wrappedError ?? normalizeToolResultForRendering({ canonicalToolName: nextName, result: parsedResult });

    const nameChanged = nextName !== tool.name;
    const descriptionChanged = nextDescription !== tool.description;
    const inputChanged = nextInput !== tool.input;
    const resultChanged = nextResult !== tool.result;
    if (!nameChanged && !descriptionChanged && !inputChanged && !resultChanged) return tool;
    return { ...tool, name: nextName, description: nextDescription, input: nextInput, result: nextResult };
}
