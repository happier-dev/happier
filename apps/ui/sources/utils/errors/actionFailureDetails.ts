import { ActionRefusalDiagnosticV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

export type ActionFailureContext = Readonly<Record<string, string | number | boolean | null>>;

/**
 * Technical details admit safe reference fields and the protocol's closed refusal reason.
 * Arbitrary producer prose, filesystem paths, tokens and nested payloads stay private.
 */
const SAFE_FAILURE_DETAIL_KEYS = ['reason', 'reasonCode', 'status', 'retryable', 'busySource', 'errorCode', 'kind'] as const;
const SAFE_FAILURE_CODE = /^[a-z][a-z0-9_]*$/;
const SAFE_RPC_FAILURE_CODES: ReadonlySet<string> = new Set([...Object.values(RPC_ERROR_CODES), MACHINE_RPC_TIMEOUT_ERROR_CODE]);

/**
 * Validator paths and codes describe the rejected shape. Never reveal issue
 * messages, accepted values or any submitted value in Technical details.
 */
export function readRejectedInputFields(details: unknown): readonly Readonly<{ index: number; path: readonly (string | number)[]; code: string }>[] {
    const issues = typeof details === 'object' && details !== null && 'issues' in details ? details.issues : null;
    if (!Array.isArray(issues)) return [];
    return issues.flatMap((issue: unknown, index: number) => {
        if (!issue || typeof issue !== 'object' || Array.isArray(issue)) return [];
        const { path, code } = issue as Record<string, unknown>;
        if (typeof code !== 'string' || !SAFE_FAILURE_CODE.test(code) || !Array.isArray(path)
            || !path.every(part => typeof part === 'string' || typeof part === 'number' && Number.isFinite(part))) return [];
        return [{ index, path, code }];
    });
}

export function readSafeFailureDetails(details: unknown): ActionFailureContext {
    if (typeof details !== 'object' || details === null || Array.isArray(details)) return {};
    const record = details as Record<string, unknown>;
    const safe: Record<string, string | boolean> = {};
    for (const key of SAFE_FAILURE_DETAIL_KEYS) {
        const value = record[key];
        if (typeof value === 'boolean' || (typeof value === 'string'
            && (SAFE_FAILURE_CODE.test(value) || SAFE_RPC_FAILURE_CODES.has(value)))) safe[key] = value;
    }
    const diagnostic = ActionRefusalDiagnosticV1Schema.safeParse(record.diagnostic);
    if (diagnostic.success) safe.reason = diagnostic.data.reason;
    for (const { index, path, code } of readRejectedInputFields(record)) {
        safe[`issues.${index}.path`] = JSON.stringify(path);
        safe[`issues.${index}.code`] = code;
    }
    return safe;
}
