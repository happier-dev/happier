/**
 * A first connect during a read gives that read one more chance if it fails.
 * A successful read consumes the wake without another request.
 */
export function createHomeReadRecovery(retry: () => void) {
    let state: 'reading' | 'connectedWhileReading' | 'failed' | 'ready' = 'reading';

    return {
        onFirstConnect() {
            if (state === 'reading') state = 'connectedWhileReading';
            else if (state === 'failed') retry();
        },
        beginRead() { state = 'reading'; },
        settle(result: 'failed' | 'ready') {
            const retryAfterFailure = result === 'failed' && state === 'connectedWhileReading';
            state = result;
            if (retryAfterFailure) retry();
        },
    };
}
