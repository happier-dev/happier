type NativeOutputStream = 'stdout' | 'stderr';
type NativeOutputSink = (stream: NativeOutputStream, chunk: Uint8Array) => void;

const resourcePrefixes = [Buffer.from(' Network '), Buffer.from(' Volume ')];
const containerPrefix = Buffer.from(' Container ');

export const nativeComposeActivationPhases = {
    build: 'Build images',
    pull: 'Acquire images',
    create: 'Create containers',
    start: 'Start containers',
    health: 'Check health',
} as const;
export type NativeComposeActivationPhase = keyof typeof nativeComposeActivationPhases;
export const nativeComposeActivationPhaseOrder = Object.keys(nativeComposeActivationPhases) as NativeComposeActivationPhase[];
export type NativeComposeActivationStepState = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled' | 'outcome_unknown';
export type NativeComposeActivationStep = { id: string; label: string; state: NativeComposeActivationStepState };
export type NativeComposeActivationProgress = (phase: NativeComposeActivationPhase) => void;

/** A deploy has one step for its images: building them when something is built, otherwise acquiring them. */
export function readNativeComposeImagePhase(steps: readonly { id: string }[]): 'build' | 'pull' {
    return steps.some(step => step.id === 'build') ? 'build' : 'pull';
}

/** The step a finished, failed or cancelled run was in takes that outcome; the steps after it stay pending. */
export function settleRunningDeploymentSteps<T extends { state: string }>(
    steps: readonly T[],
    state: Exclude<NativeComposeActivationStepState, 'pending' | 'running'>,
): Array<T | (Omit<T, 'state'> & { state: typeof state })> {
    return steps.map(step => step.state === 'running' ? { ...step, state } : step);
}

/** A missing healthcheck settles Check health as not applicable (skipped), never failed or unknown. */
export function settleNativeComposeActivationPhaseState(
    phase: NativeComposeActivationPhase,
    health: 'healthy' | 'unverified',
): 'succeeded' | 'skipped' {
    return phase === 'health' && health === 'unverified' ? 'skipped' : 'succeeded';
}

/**
 * Build the full planned Compose step rail so UIs render upcoming phases as `pending`
 * from deploy start instead of growing the strip one step at a time.
 */
export function planNativeComposeActivationSteps<T extends { id: string; label: string; state: string }>(
    existing: readonly T[],
    activePhase?: NativeComposeActivationPhase,
    activeState: NativeComposeActivationStepState = 'running',
): Array<T | NativeComposeActivationStep> {
    const planned = new Map<string, T | NativeComposeActivationStep>(existing.map(step => [step.id, step]));
    const imagePhase = activePhase === 'build' ? 'build' : readNativeComposeImagePhase(existing);
    for (const phase of nativeComposeActivationPhaseOrder) {
        if ((phase === 'build' || phase === 'pull') && phase !== imagePhase) continue;
        if (phase === activePhase) {
            planned.set(phase, { id: phase, label: nativeComposeActivationPhases[phase], state: activeState });
        } else if (!planned.has(phase)) {
            planned.set(phase, { id: phase, label: nativeComposeActivationPhases[phase], state: 'pending' });
        }
    }
    return [...planned.values()];
}

/** Settle the active Compose phase and any remaining pending planned phases once activation completes. */
export function settleNativeComposeActivationSteps<T extends { id: string; label: string; state: string }>(
    existing: readonly T[],
    activePhase: NativeComposeActivationPhase | undefined,
    health: 'healthy' | 'unverified',
): Array<T | NativeComposeActivationStep> {
    const planned = new Map<string, T | NativeComposeActivationStep>(existing.map(step => [step.id, step]));
    if (activePhase) {
        planned.set(activePhase, {
            id: activePhase,
            label: nativeComposeActivationPhases[activePhase],
            state: settleNativeComposeActivationPhaseState(activePhase, health),
        });
    }
    for (const phase of nativeComposeActivationPhaseOrder) {
        const current = planned.get(phase);
        if (current?.state === 'pending') {
            planned.set(phase, {
                id: phase,
                label: nativeComposeActivationPhases[phase],
                state: settleNativeComposeActivationPhaseState(phase, health),
            });
        }
    }
    return [...planned.values()];
}

const containerPhases = new Map<string, NativeComposeActivationPhase>([
    ['Creating', 'create'], ['Created', 'create'], ['Recreating', 'create'], ['Recreated', 'create'],
    ['Starting', 'start'], ['Started', 'start'], ['Waiting', 'health'], ['Healthy', 'health'],
]);

/** Compose 5.6.0 repeats resource progress notifications even with JSON progress.
 * Normalize those events at the native adapter, before the byte-preserving log
 * writer. State belongs to one command; diagnostics and application bytes pass
 * through unchanged, including repeated lines.
 */
export function createNativeComposeProgressOutput(append: NativeOutputSink, onPhase?: NativeComposeActivationProgress) {
    const prefixes = onPhase ? [...resourcePrefixes, containerPrefix] : resourcePrefixes;
    const transitions = new Map<string, string>();
    let pending = Buffer.alloc(0);
    let passthrough = false;
    const emitLine = (line: Buffer) => {
        const text = line.toString('utf8');
        if (onPhase) {
            const container = /^ Container \S+ (\w+)[ \t]*(?:\r?\n)?$/u.exec(text);
            const phase = container ? containerPhases.get(container[1]) : undefined;
            if (phase) onPhase(phase);
        }
        const event = /^ (Network|Volume) (\S+) (Creating|Created|Removing|Removed)[ \t]*(?:\r?\n)?$/u.exec(text);
        if (event) {
            const resource = `${event[1]} ${event[2]}`;
            if (transitions.get(resource) === event[3]) return;
            transitions.set(resource, event[3]);
        }
        append('stderr', line);
    };
    return {
        onChunk(stream: NativeOutputStream, chunk: Uint8Array): void {
            if (stream === 'stdout') { append(stream, chunk); return; }
            let offset = 0;
            while (offset < chunk.length) {
                const newline = chunk.indexOf(10, offset);
                const complete = newline !== -1;
                const end = complete ? newline + 1 : chunk.length;
                const part = chunk.subarray(offset, end);
                offset = end;
                if (passthrough) {
                    append(stream, part);
                    passthrough = !complete;
                    continue;
                }
                const line = pending.length ? Buffer.concat([pending, part]) : Buffer.from(part);
                pending = Buffer.alloc(0);
                const candidate = prefixes.some(prefix => {
                    const length = Math.min(prefix.length, line.length);
                    return prefix.subarray(0, length).equals(line.subarray(0, length));
                });
                if (!candidate) {
                    // Do not buffer newline-free application diagnostics.
                    append(stream, line);
                    passthrough = !complete;
                } else if (complete) emitLine(line);
                else pending = line;
            }
        },
        finish(): void {
            if (pending.length) { emitLine(pending); pending = Buffer.alloc(0); }
        },
    };
}
