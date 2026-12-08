export const DEMO_UNAVAILABLE = 'demo_unavailable';

export function demoUnavailableError(operation: string): Error & { code: typeof DEMO_UNAVAILABLE; retryable: false } {
    return Object.assign(new Error(`Demo unavailable: ${operation}`), { code: DEMO_UNAVAILABLE, retryable: false } as const);
}

export function demoUnavailableResult() {
    return { ok: false as const, errorCode: DEMO_UNAVAILABLE, error: DEMO_UNAVAILABLE };
}

export function isDemoUnavailable(value: unknown): boolean {
    if (typeof value === 'string') return value === DEMO_UNAVAILABLE;
    if (!value || typeof value !== 'object') return false;
    return ('code' in value && value.code === DEMO_UNAVAILABLE)
        || ('errorCode' in value && value.errorCode === DEMO_UNAVAILABLE);
}
