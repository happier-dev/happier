/**
 * The single surface-level activation order: commit happens in the option
 * callback, this helper validates that committed identity, then dismisses the
 * host before awaiting the exact owner action. Keeping it explicit makes
 * currentness, focus restoration and error custody order testable without
 * mounting either platform host.
 */
export async function runUniversalSearchActivation(input: Readonly<{
    /** Query, close and workspace changes cancel preparation before custody passes to the destination. */
    isCurrent?(): boolean;
    prepare?(): boolean | Promise<boolean>;
    dismiss(): void;
    /** Null is a declined navigation, not a failed search. */
    activate(): Promise<boolean | null>;
    /** Contributed commands borrow their current presentation across dismissal. */
    openWithDismissal?(dismiss: () => void): Promise<void>;
    presentFailure(): void;
}>): Promise<void> {
    if (input.isCurrent?.() === false) return;
    try {
        const prepared = input.prepare ? await input.prepare() : true;
        if (input.isCurrent?.() === false) return;
        if (!prepared) {
            input.presentFailure();
            return;
        }
    } catch {
        if (input.isCurrent?.() === false) return;
        input.presentFailure();
        return;
    }
    let succeeded: boolean | null = false;
    try {
        if (input.openWithDismissal) {
            await input.openWithDismissal(input.dismiss);
            return;
        }
        input.dismiss();
        succeeded = await input.activate();
    } catch {
        succeeded = false;
    }
    if (succeeded === false) input.presentFailure();
}
