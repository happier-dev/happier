import {
    extractHappierToolsShellBridgeCommand as extractBridgeCommand,
    parseHappierToolsRunCommand,
    type HappierToolsShellBridgeCommand,
} from '@happier-dev/protocol/tools/happierToolsShellBridge';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import type { ScriptToolInputV2, ScriptToolResultV2 } from '@happier-dev/protocol/tools/v2';

import { extractStdStreams } from './stdStreams.js';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

export function extractHappierToolsShellBridgeCommand(input: unknown): HappierToolsShellBridgeCommand | null {
    return extractBridgeCommand(input, extractShellCommand);
}

function projectScriptRunnerReceipt(output: unknown): Pick<ScriptToolResultV2, 'output' | 'error' | 'calls'> {
    const receipt = asRecord(output);
    if (!receipt || typeof receipt.ok !== 'boolean' || !Array.isArray(receipt.calls)) {
        return output === undefined ? {} : { output };
    }
    const failure = receipt.ok ? null : asRecord(receipt.error);
    const calls: NonNullable<ScriptToolResultV2['calls']>[number][] = [];
    for (const value of receipt.calls) {
        const call = asRecord(value);
        if (!call || typeof call.operation !== 'string') continue;
        const cause = call.ok === false ? ActionFailureCauseV1Schema.safeParse(call.failureCause) : null;
        calls.push({
            tool: typeof call.tool === 'string' ? call.tool : call.operation,
            ...(typeof call.source === 'string' ? { source: call.source } : {}),
            status: call.ok === true ? 'completed' : call.ok === false ? 'error' : 'running',
            ...(cause?.success ? { refusalCause: cause.data } : {}),
        });
    }
    return {
        ...(receipt.ok ? { output: receipt.result } : {}),
        ...(typeof failure?.message === 'string' ? { error: failure.message } : {}),
        calls,
    };
}

/** Stored history keeps a native command item as text. Any other text is the script's own output. */
function readShellResult(result: unknown): unknown {
    const item = asRecord(maybeParseJson(result));
    return item?.type === 'commandExecution' ? { ...item, ...extractStdStreams(item) } : result;
}

export function projectHappierToolsRunForRendering(input: unknown, rawResult: unknown, toolFailed = false): {
    input: ScriptToolInputV2;
    result: ScriptToolResultV2 | null | undefined;
} | null {
    const command = extractShellCommand(input);
    const script = command ? parseHappierToolsRunCommand(command) : null;
    if (!script) return null;

    const result = readShellResult(rawResult);
    const record = asRecord(result);
    const stdout = typeof record?.stdout === 'string' ? record.stdout : typeof result === 'string' ? result : undefined;
    const stderr = typeof record?.stderr === 'string' ? record.stderr : undefined;
    const error = typeof record?.error === 'string' ? record.error
        : typeof record?.errorMessage === 'string' ? record.errorMessage : undefined;
    let output = record?.output;
    const outputText = stdout ?? (typeof output === 'string' ? output : undefined);
    if (outputText !== undefined) {
        try { output = JSON.parse(outputText); } catch { /* Keep raw shell output. */ }
    }
    const failed = toolFailed || (record !== null && (extractStdStreams(record)?.exitCode ?? 0) !== 0);
    const receipt = script.raw && !failed && output !== undefined ? { output } : projectScriptRunnerReceipt(output);

    return {
        input: { code: script.code, origin: 'cli' },
        result: result == null ? result : {
            ...(stdout === undefined ? {} : { stdout }),
            ...(stderr === undefined ? {} : { stderr }),
            ...(error === undefined ? {} : { error }),
            ...receipt,
        },
    };
}
