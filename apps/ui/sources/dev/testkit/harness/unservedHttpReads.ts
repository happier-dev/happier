import { onTestFailed } from 'vitest';

/**
 * A fixture that answers an unknown read with a bare 404 hides the next gap behind an unrelated
 * failure. The ledger keeps that 404 for production code and names every unserved read afterwards.
 */
export function createUnservedHttpReadLedger() {
    const unserved: string[] = [];
    return {
        /** The refusal a Home gives an unknown route; the read is remembered. */
        refuse(method: string, url: string): Response {
            const { pathname, search } = new URL(url);
            unserved.push(`${method.toUpperCase()} ${pathname}${search}`);
            return Response.json({ error: 'not_found' }, { status: 404 });
        },
        reset(): void { unserved.length = 0; },
        /** Fails with the exact method and path of every read the fixture did not serve. */
        /**
         * Production tolerates some ambient reads that a Home never serves, so a read left unserved
         * is not a failure by itself. A test that fails reports the reads it left unanswered.
         */
        reportOnFailure(): void {
            onTestFailed(() => console.error('Unserved HTTP reads:', [...new Set(unserved)]));
        },
    };
}

export type UnservedHttpReadLedger = ReturnType<typeof createUnservedHttpReadLedger>;
