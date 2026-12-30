import * as React from 'react';

/** A focused composer's first deliberate edit withdraws its current warning. */
export function useSessionGuardDraftActivity(input: Readonly<{
    warningKey: string | null;
    active?: Readonly<{ get: () => boolean }>;
    keepRunning(): void;
}>): () => void {
    const { warningKey, active, keepRunning } = input;
    const keptWarning = React.useRef<string | null>(null);
    return React.useCallback(() => {
        if (!warningKey || keptWarning.current === warningKey || active?.get() === false) return;
        keptWarning.current = warningKey;
        keepRunning();
    }, [active, warningKey, keepRunning]);
}
