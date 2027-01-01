import { vi } from 'vitest';

const waitFor = vi.waitFor;
vi.waitFor = (callback, options) => waitFor(
    callback,
    typeof options === 'number' || options?.timeout !== undefined
        ? options
        : { ...options, timeout: 15_000 },
);
