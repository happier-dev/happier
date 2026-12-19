import type { PluginSearchActivationOutcome } from './pluginSearchProviderSections';

type SearchActivationFailure = Extract<PluginSearchActivationOutcome, { ok: false }>;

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
    activate(): Promise<boolean | null | SearchActivationFailure>;
    /** Contributed commands borrow their current presentation across dismissal. */
    openWithDismissal?(dismiss: () => void): Promise<void>;
    presentFailure(failure?: SearchActivationFailure): void;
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
    let outcome: boolean | null | SearchActivationFailure = false;
    try {
        if (input.openWithDismissal) {
            await input.openWithDismissal(input.dismiss);
            return;
        }
        input.dismiss();
        outcome = await input.activate();
    } catch {
        outcome = false;
    }
    if (outcome === false) input.presentFailure();
    else if (outcome && typeof outcome === 'object') input.presentFailure(outcome);
}
