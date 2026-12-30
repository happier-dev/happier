export type TrackedCopyInput = Readonly<{
    before: ArrayBuffer;
    after: ArrayBuffer;
    author: string | undefined;
}>;

export type TrackedCopyFailure = 'could_not_load' | 'could_not_compare';
export type TrackedCopyResult = Readonly<{ bytes: ArrayBuffer } | { code: TrackedCopyFailure }>;

export type TrackedCopy = (
    input: TrackedCopyInput,
    options: Readonly<{ signal: AbortSignal }>,
) => Promise<TrackedCopyResult>;
