const SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = 512;
const QUIET_SAMPLES = 0.6 * SAMPLE_RATE;
const CONTEXT_SAMPLES = 0.28 * SAMPLE_RATE;
const TOKEN_MARGIN_SAMPLES = 3 * FRAME_SAMPLES;
// The room fixture's quiet frames peak more than 24 dB below speech.
const QUIET_POWER_RATIO = 1 / 256;
const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u;

type SpeechRange = Readonly<{ start: number; end: number }>;
type TimedToken = Readonly<{ sample: number; offset: number }>;

export type OfflineSpeechResult = Readonly<{
    text?: string | null;
    timestamps?: readonly number[];
    tokens?: readonly string[];
}>;

function lexicalTokenTimes(result: OfflineSpeechResult, text: string): TimedToken[] | null {
    if (!text) return [];
    const { tokens, timestamps } = result;
    if (!Array.isArray(tokens) || !Array.isArray(timestamps) || tokens.length !== timestamps.length) return null;

    // Parakeet returns space-prefixed wordpieces alongside the finished text.
    // Require that correspondence before using token offsets to splice text.
    const tokenText = tokens.join('');
    if (tokenText.trim() !== text) return null;
    const lexicalTokens: TimedToken[] = [];
    let offset = tokenText.trimStart().length - tokenText.length;
    let previousTime = 0;
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        const time = timestamps[index];
        if (!Number.isFinite(time) || time < previousTime) return null;
        const letter = token.search(WORD_CHARACTER);
        if (letter >= 0) {
            lexicalTokens.push({ sample: time * SAMPLE_RATE, offset: offset + letter });
        }
        offset += token.length;
        previousTime = time;
    }
    return lexicalTokens;
}

function readFramePowers(samples: Float32Array): Float64Array {
    const powers = new Float64Array(Math.ceil(samples.length / FRAME_SAMPLES));
    for (let frame = 0; frame < powers.length; frame += 1) {
        const start = frame * FRAME_SAMPLES;
        const end = Math.min(start + FRAME_SAMPLES, samples.length);
        let squareSum = 0;
        for (let sample = start; sample < end; sample += 1) {
            squareSum += samples[sample] * samples[sample];
        }
        powers[frame] = squareSum / (end - start);
    }
    return powers;
}

function* separatedSpeechRanges(powers: Float64Array, quietPower: number, sampleCount: number): Generator<SpeechRange> {
    let start = -1;
    let end = 0;
    for (let frame = 0; frame < powers.length; frame += 1) {
        if (powers[frame] <= quietPower) continue;
        const frameStart = frame * FRAME_SAMPLES;
        if (start >= 0 && frameStart - end >= QUIET_SAMPLES) {
            yield { start, end };
            start = -1;
        }
        if (start < 0) start = frameStart;
        end = Math.min(frameStart + FRAME_SAMPLES, sampleCount);
    }
    if (start >= 0 && (start >= QUIET_SAMPLES || sampleCount - end >= QUIET_SAMPLES)) {
        yield { start, end };
    }
}

function hasVoicedAudio(samples: Float32Array, range: SpeechRange, powers: Float64Array, quietPower: number): boolean {
    let voicedFrames = 0;
    for (let start = range.start; start + FRAME_SAMPLES <= range.end; start += FRAME_SAMPLES) {
        if (powers[start / FRAME_SAMPLES] <= quietPower) continue;
        const end = start + FRAME_SAMPLES;
        // Test periodicity over the human speaking pitch range. Differences
        // between samples suppress steady low-frequency energy from room tone.
        for (let lag = 32; lag <= 228; lag += 4) {
            let dot = 0;
            let currentPower = 0;
            let delayedPower = 0;
            for (let index = start + lag + 4; index < end; index += 4) {
                const current = samples[index] - samples[index - 4];
                const delayed = samples[index - lag] - samples[index - lag - 4];
                dot += current * delayed;
                currentPower += current * current;
                delayedPower += delayed * delayed;
            }
            if (dot > 0 && dot * dot > 0.65 ** 2 * currentPower * delayedPower) {
                voicedFrames += 1;
                // Two distinct voiced frames reject the measured isolated transients.
                if (voicedFrames >= 2) return true;
                break;
            }
        }
    }
    return false;
}

export async function recoverOfflineSpeech(
    samples: Float32Array,
    whole: OfflineSpeechResult,
    decode: (samples: Float32Array) => Promise<OfflineSpeechResult>,
): Promise<string> {
    const original = whole.text?.trim() ?? '';
    if (samples.length < QUIET_SAMPLES) return original;
    const tokens = lexicalTokenTimes(whole, original);
    if (!tokens) return original;

    const powers = readFramePowers(samples);
    let peakPower = 0;
    for (const power of powers) peakPower = Math.max(peakPower, power);
    const quietPower = peakPower * QUIET_POWER_RATIO;

    let nextToken = 0;
    let cursor = 0;
    const parts: string[] = [];
    for (const range of separatedSpeechRanges(powers, quietPower, samples.length)) {
        while (nextToken < tokens.length && tokens[nextToken].sample < range.start - TOKEN_MARGIN_SAMPLES) {
            nextToken += 1;
        }
        const token = tokens[nextToken];
        if (token && token.sample < range.end + TOKEN_MARGIN_SAMPLES) continue;
        if (!hasVoicedAudio(samples, range, powers, quietPower)) continue;

        // Place recovery before the next original word, even if its first
        // timed wordpiece follows whitespace or an opening quote.
        let insertAt = token?.offset ?? original.length;
        while (insertAt > cursor && !/\s/u.test(original[insertAt - 1]) && insertAt < original.length) {
            insertAt -= 1;
        }
        const start = Math.max(0, range.start - CONTEXT_SAMPLES);
        const end = Math.min(samples.length, range.end + CONTEXT_SAMPLES);
        const recovered = (await decode(samples.subarray(start, end))).text?.trim();
        if (!recovered || !WORD_CHARACTER.test(recovered)) continue;
        parts.push(original.slice(cursor, insertAt).trim(), recovered);
        cursor = insertAt;
    }
    if (!parts.length) return original;
    parts.push(original.slice(cursor).trim());
    return parts.filter(Boolean).join(' ');
}
