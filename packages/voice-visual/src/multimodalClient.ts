import type {
    MountedVoiceVisualTurn,
    MountedVoiceVisualTurnPorts,
    VoiceMediaInput,
    VoiceVisualFeatureHost,
    VoiceVisualMediaResult as MediaResult,
    VoiceVisualMediaRoute as VisualRoute,
    VoiceVisualMediaSource as VisualSource,
    VoiceVisualMediaTurn as TurnInput,
    VoiceVisualObservation,
    VoiceVisualSelection,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

export type { VoiceMediaInput } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

function refuse(code: Extract<MediaResult<never>, { status: 'refused' }>['code']): MediaResult<never> {
    return { status: 'refused', code };
}

/** Bind to the admitted attempt's Home/provider, including Global Voice without a coding Session. */
export function createMultimodalClient<Result>(
    host: Pick<VoiceVisualFeatureHost, 'signal' | 'mergeSignals'> & {
        send(input: VoiceMediaInput, signal: AbortSignal): Promise<Result>;
    },
    attemptScope: VoiceVisualSelection['accountScope'],
    readRoute: (scope: VoiceVisualSelection['accountScope']) => VisualRoute,
) {
    const route = readRoute(attemptScope);
    const observations = new WeakMap<VoiceVisualObservation, VisualSource>();

    function reviewObservation(turnId: string, source: VisualSource) {
        if (route.kind === 'text' || host.signal.aborted || source.signal.aborted) return null;
        return {
            disclosure: { source: source.label, destination: route.destination },
            // The person-facing confirmation binds this source and processing destination to one turn.
            attach(): VoiceVisualObservation {
                const observation = Object.freeze({ turnId });
                observations.set(observation, source);
                return observation;
            },
        };
    }

    async function send(input: TurnInput): Promise<MediaResult<Result>> {
        const source = input.observation && observations.get(input.observation);
        if (input.observation && (!source || input.observation.turnId !== input.turnId)) {
            return refuse('observation_not_approved');
        }
        if (input.audio && !route.audio) return refuse('audio_unavailable');

        const merged = source && host.mergeSignals([host.signal, source.signal]);
        const signal = merged?.signal ?? host.signal;
        try {
            if (signal.aborted) return refuse('tool_cancelled');
            const parts: Array<VoiceMediaInput['parts'][number]> = input.audio ? [input.audio] : [];
            if (source && route.kind !== 'text') {
                const image = await source.readImage(signal);
                if (signal.aborted) return refuse('tool_cancelled');
                if (!image) return refuse('observation_unavailable');
                parts.push(route.kind === 'native' ? image : {
                    kind: 'image_description', text: await route.describeImage(image, signal),
                });
            }
            if (signal.aborted) return refuse('tool_cancelled');
            const result = await host.send({ turnId: input.turnId, text: input.text, parts }, signal);
            return signal.aborted ? refuse('tool_cancelled') : { status: 'sent', result };
        } catch (error) {
            if (signal.aborted) return refuse('tool_cancelled');
            throw error;
        } finally {
            merged?.dispose();
        }
    }

    return { reviewObservation, send };
}

export async function prepareMountedVoiceVisualTurn<Result>(
    host: VoiceVisualFeatureHost, input: MountedVoiceVisualTurn, ports: MountedVoiceVisualTurnPorts<Result>,
): Promise<MediaResult<Result>> {
    const lifetime = host.mergeSignals([host.signal, input.source.signal]);
    try {
        if (lifetime.signal.aborted) return { status: 'refused', code: 'tool_cancelled' };
        const scope = host.readAccountScope();
        if (!scope || !host.accountScopesEqual(scope, input.accountScope)) {
            return { status: 'refused', code: 'observation_unavailable' };
        }
        const audio = ports.audio === true;
        const helper = input.helper;
        const route: VisualRoute = ports.native
            ? { kind: 'native', destination: ports.native, audio }
            : helper?.destination.trim() && host.accountScopesEqual(scope, helper.accountScope)
                ? { kind: 'helper', destination: helper.destination, describeImage: helper.describeImage, audio }
                : { kind: 'text', audio };
        const client = createMultimodalClient({
            signal: host.signal, mergeSignals: host.mergeSignals,
            send: async (media, signal) => ports.prepare(media, signal),
        }, scope, () => route);
        const review = client.reviewObservation(input.turnId, input.source);
        if (!review) return { status: 'refused', code: 'observation_unavailable' };
        const confirmed = await input.confirm(review.disclosure, lifetime.signal);
        if (lifetime.signal.aborted) return { status: 'refused', code: 'tool_cancelled' };
        if (!confirmed) return { status: 'refused', code: 'observation_not_approved' };
        return await client.send({
            turnId: input.turnId, text: input.text, ...(input.audio ? { audio: input.audio } : {}), observation: review.attach(),
        });
    } catch (error) {
        if (lifetime.signal.aborted) return { status: 'refused', code: 'tool_cancelled' };
        throw error;
    } finally {
        lifetime.dispose();
    }
}
