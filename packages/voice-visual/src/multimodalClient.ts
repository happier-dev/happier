import type {
    MountedVoiceVisualTurn,
    MountedVoiceVisualTurnPorts,
    VoiceMediaInput,
    VoiceVisualFeatureHost,
    VoiceVisualMediaResult as MediaResult,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

function refuse(code: Extract<MediaResult<never>, { status: 'refused' }>['code']): MediaResult<never> {
    return { status: 'refused', code };
}

/**
 * One turn with the picture its source shares now. Sharing named the processor to the person, so the turn
 * asks nothing again: it goes to this attempt's provider or to the visual helper of the same Home.
 */
export async function prepareMountedVoiceVisualTurn<Result>(
    host: VoiceVisualFeatureHost, input: MountedVoiceVisualTurn, ports: MountedVoiceVisualTurnPorts<Result>,
): Promise<MediaResult<Result>> {
    const lifetime = host.mergeSignals([host.signal, input.source.signal]);
    const { signal } = lifetime;
    try {
        if (signal.aborted) return refuse('tool_cancelled');
        const scope = host.readAccountScope();
        if (!scope || !host.accountScopesEqual(scope, input.accountScope)) return refuse('observation_unavailable');
        const helper = input.helper?.destination.trim() && host.accountScopesEqual(scope, input.helper.accountScope)
            ? input.helper : null;
        if (!ports.native && !helper) return refuse('observation_unavailable');
        if (input.audio && ports.audio !== true) return refuse('audio_unavailable');

        const parts: Array<VoiceMediaInput['parts'][number]> = input.audio ? [input.audio] : [];
        const image = await input.source.readImage(signal);
        if (signal.aborted) return refuse('tool_cancelled');
        if (!image) return refuse('observation_unavailable');
        if ('status' in image) return image;
        parts.push(ports.native || !helper ? image
            : { kind: 'image_description', text: await helper.describeImage(image, signal) });
        if (signal.aborted) return refuse('tool_cancelled');
        const result = await ports.prepare({ turnId: input.turnId, text: input.text, parts }, signal);
        return signal.aborted ? refuse('tool_cancelled') : { status: 'sent', result };
    } catch (error) {
        if (signal.aborted) return refuse('tool_cancelled');
        throw error;
    } finally {
        lifetime.dispose();
    }
}
