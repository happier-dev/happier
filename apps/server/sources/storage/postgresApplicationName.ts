import { readRuntimeHomeBaseEnv } from "@/app/home/settings/runtimeHomeBaseEnv";

// PostgreSQL reserves one byte of NAMEDATALEN for the terminator.
const MAX_APPLICATION_NAME_BYTES = 63;
const SAFE_STACK_NAME_RE = /^[a-z0-9-]+$/;
const SAFE_TRANSACTION_CLASS_RE = /^[a-zA-Z0-9._-]+$/;

let cachedFrozenEnv: Readonly<NodeJS.ProcessEnv> | null = null;
let cachedFrozenPid = -1;
let cachedFrozenApplicationName: string | null = null;

function computePostgresServerApplicationName(rawStack: string | undefined, pid: number): string {
    const stack = rawStack?.trim();
    const name = stack && SAFE_STACK_NAME_RE.test(stack) ? stack : "happier-server";
    const pidSuffix = `:${pid}`;
    const maxNameLength = MAX_APPLICATION_NAME_BYTES - pidSuffix.length;
    return (name.length > maxNameLength ? name.slice(0, maxNameLength) : name) + pidSuffix;
}

export function resolvePostgresServerApplicationName(): string {
    const frozenBase = readRuntimeHomeBaseEnv();
    const pid = process.pid;
    if (frozenBase !== null) {
        if (frozenBase === cachedFrozenEnv && pid === cachedFrozenPid && cachedFrozenApplicationName !== null) {
            return cachedFrozenApplicationName;
        }
        const computed = computePostgresServerApplicationName(frozenBase.HAPPIER_STACK_STACK, pid);
        cachedFrozenEnv = frozenBase;
        cachedFrozenPid = pid;
        cachedFrozenApplicationName = computed;
        return computed;
    }
    if (cachedFrozenEnv !== null) {
        cachedFrozenEnv = null;
        cachedFrozenPid = -1;
        cachedFrozenApplicationName = null;
    }
    return computePostgresServerApplicationName(process.env.HAPPIER_STACK_STACK, pid);
}

/** Preserve the stack and PID even when a write adds its narrower attribution. */
export function formatPostgresTransactionApplicationName(transactionClass: string, validatedRequestId?: string): string {
    const identity = resolvePostgresServerApplicationName();
    const remaining = MAX_APPLICATION_NAME_BYTES - identity.length;
    if (remaining <= 1) return identity;

    const requestId = validatedRequestId ?? "unattributed";
    if (requestId.length >= remaining - 1) return `${identity}:${requestId.slice(1 - remaining)}`;

    const safeClass = SAFE_TRANSACTION_CLASS_RE.test(transactionClass) ? transactionClass : "unspecified";
    const maxClassLen = remaining - requestId.length - 2;
    const boundedClass = safeClass.length > maxClassLen ? safeClass.slice(0, maxClassLen) : safeClass;
    return `${identity}:${boundedClass}:${requestId}`;
}
