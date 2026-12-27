import type { MachineLiveStreamRelayCaps, MachineLiveStreamCapsV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';

export function resolveMachineLiveStreamRelayCaps(input: Readonly<{
    requested: MachineLiveStreamCapsV1;
    serverCaps: MachineLiveStreamRelayCaps;
}>): MachineLiveStreamCapsV1 | null {
    const caps: MachineLiveStreamCapsV1 = {};
    for (const key of ['maxBitrateBps', 'maxFramesPerSecond', 'maxFrameBytes', 'maxDurationMs', 'maxTotalBytes'] as const) {
        const requested = input.requested[key];
        const configured = input.serverCaps[key];
        if (requested !== undefined && configured !== undefined && requested > configured) return null;
        const effective = requested ?? configured;
        if (effective !== undefined) caps[key] = effective;
    }
    return caps;
}
