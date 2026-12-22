export function reportVercelD2ReplayOutcome(replay: 'passed' | 'failed', cleanupFailures: readonly string[]): 0 | 1 {
    console.log(JSON.stringify({
        stage: 'replay result',
        replay,
        cleanup: { status: cleanupFailures.length ? 'failed' : 'passed', failures: cleanupFailures },
    }));
    return replay === 'failed' ? 1 : 0;
}
