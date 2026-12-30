import { describe, expect, it } from 'vitest';
import { batchSpeechTextForSynthesis, createStreamingSpeechTextChunker, isHardTerminatorDot, segmentSentencesForSynthesis, resolveVoiceSpeechSegmentLength, toSpeechText } from './speechText.js';
import { isVoiceSpeechSynthesisInputWithinLimits, resolveVoiceSpeechSynthesisInputLimits } from './speech.js';

describe('shared speech text policy', () => {
  it('keeps token punctuation, abbreviations and closing quotes while recognizing multilingual sentence ends', () => {
    expect(segmentSentencesForSynthesis('Open index.ts at https://example.com/a?b=yes at 10:30, e.g. with Dr. Smith. "Done!" 你好。继续。'))
      .toEqual(['Open index.ts at https://example.com/a?b=yes at 10:30, e.g. with Dr. Smith.', '"Done!"', '你好。', '继续。']);
    expect(segmentSentencesForSynthesis('[First sentence. Second sentence.'))
      .toEqual(['[First sentence.', 'Second sentence.']);
    const literal = '[First sentence. Second sentence.](url)';
    const parts = segmentSentencesForSynthesis(literal);
    expect(parts[0]).toBe('[First sentence.');
    expect(parts.join('').replace(/\s/gu, '')).toBe(literal.replace(/\s/gu, ''));
  });

  it('waits for dot lookahead and flushes the first useful sentence without de-coalescing the rest', () => {
    expect(resolveVoiceSpeechSegmentLength('Open index.', { force: false, firstSegment: true })).toBe(0);
    expect(resolveVoiceSpeechSegmentLength('Open index.ts. More', { force: false, firstSegment: true })).toBe(14);
    expect(resolveVoiceSpeechSegmentLength('One. Two. ', { force: false, firstSegment: false })).toBe(0);
    expect(resolveVoiceSpeechSegmentLength(`${'x'.repeat(318)} https:`, { force: false, firstSegment: false })).toBe(0);
  });

  it('batches by UTF-8 bytes or characters without losing content or splitting surrogate pairs', () => {
    for (const limits of [{ maxInputUtf8Bytes: 9 }, { maxInputCharacters: 5 }]) {
      const text = '😀界你好。 Then continue. 😀😀😀';
      const batches = batchSpeechTextForSynthesis(text, limits);
      expect(batches.length).toBeGreaterThan(1);
      expect(batches.every((batch) => isVoiceSpeechSynthesisInputWithinLimits(batch, limits))).toBe(true);
      expect(batches.join('').replace(/\s/gu, '')).toBe(text.replace(/\s/gu, ''));
      expect(batches.every((batch) => !/[\ud800-\udbff]$|^[\udc00-\udfff]/u.test(batch))).toBe(true);
    }
    expect(() => batchSpeechTextForSynthesis('😀', { maxInputUtf8Bytes: 3 }))
      .toThrowError(expect.objectContaining({ code: 'provider_settings_invalid' }));
    for (const text of [
      `[ ${'a'.repeat(5100)}`,
      toSpeechText(`\`[${'a'.repeat(5100)}](https://example.test/docs)\``),
      toSpeechText(`[${'a'.repeat(5100)}](https://example.test/docs)`),
      `${'a'.repeat(4999)}😀界${'😀界'.repeat(1000)}`,
    ]) {
      const limits = { maxInputUtf8Bytes: 5000 };
      const batches = batchSpeechTextForSynthesis(text, limits);
      expect(batches.length).toBeGreaterThan(1);
      expect(batches.every(batch => isVoiceSpeechSynthesisInputWithinLimits(batch, limits))).toBe(true);
      expect(batches.join('').replace(/\s/gu, '')).toBe(text.replace(/\s/gu, ''));
      expect(batches.every(batch => !/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(batch))).toBe(true);
    }
  });

  it('uses the admitted latency target after the first sentence without a competing segment maximum', () => {
    const text = 'word '.repeat(30);
    expect(resolveVoiceSpeechSegmentLength(text, { force: false, firstSegment: false, targetChars: 120 })).toBe(150);
    expect(resolveVoiceSpeechSegmentLength(text, { force: false, firstSegment: false })).toBe(0);
    expect(resolveVoiceSpeechSegmentLength('Sure. More', { force: false, firstSegment: true, targetChars: 2000 })).toBe(5);
    expect(resolveVoiceSpeechSegmentLength('x'.repeat(1999), { force: false, firstSegment: false, targetChars: 2000 })).toBe(0);
    expect(resolveVoiceSpeechSegmentLength('word '.repeat(400), { force: false, firstSegment: false, targetChars: 2000 })).toBe(2000);
    expect(resolveVoiceSpeechSegmentLength('x'.repeat(2000), { force: false, firstSegment: false, targetChars: 2000 })).toBe(0);
    expect(resolveVoiceSpeechSegmentLength('x'.repeat(3000), { force: true, firstSegment: false, targetChars: 2000 })).toBe(3000);
  });

  it('resolves the selected endpoint cap and its default through the declaration, rejecting invalid caps', () => {
    const contribution = {
      settings: { schemaVersion: 2 as const, fields: [{
        id: 'inputCap', title: 'Input cap', schema: { type: 'integer' as const, minimum: 1, maximum: 100 },
        default: 7, presentation: { control: 'number' as const, step: 1 },
      }] },
      limits: { synthesize: { maxInputCharacters: 100, maxInputCharactersSettingId: 'inputCap' } },
    };
    expect(resolveVoiceSpeechSynthesisInputLimits({ contribution, settings: {} }).maxInputCharacters).toBe(7);
    const limits = resolveVoiceSpeechSynthesisInputLimits({ contribution, settings: { inputCap: 5 } });
    expect(batchSpeechTextForSynthesis('First. Next.', limits)).toEqual(['First', '.', 'Next.']);
    for (const inputCap of [0, 101, 1.5, '5', null]) {
      expect(() => resolveVoiceSpeechSynthesisInputLimits({ contribution, settings: { inputCap } }))
        .toThrowError(expect.objectContaining({ code: 'provider_settings_invalid' }));
    }
  });
});

describe('streamed speech text', () => {
  it.each([
    ['Use ``[docs](https://example.test/docs)`` for this link. Then stop.', 'Use [docs](https://example.test/docs) for this link. Then stop.'],
    ['Type ``a `b` **c**`` now. Then stop.', 'Type a `b` **c** now. Then stop.'],
    ['It ends with ``[docs](https://example.test/docs)``', 'It ends with [docs](https://example.test/docs)'],
  ])('says the same wherever a delta ends: %s', (text, expected) => {
    const speak = (deltas: readonly string[]) => {
      const chunker = createStreamingSpeechTextChunker();
      return [...deltas.flatMap(delta => chunker.push(delta)), ...chunker.flush()].join(' ');
    };
    expect(toSpeechText(text)).toBe(expected);
    expect(speak([...text])).toBe(expected);
    for (let cut = 1; cut < text.length; cut += 1) {
      const deltas = [text.slice(0, cut), text.slice(cut)];
      expect([deltas, speak(deltas)]).toEqual([deltas, expected]);
    }
  });
});

describe('isHardTerminatorDot', () => {
  const dotIndex = (text: string) => text.indexOf('.');

  it('treats a sentence-ending period as a hard terminator', () => {
    expect(isHardTerminatorDot('Done. Next', dotIndex('Done. Next'))).toBe(true);
  });

  it('does not split inside a decimal number', () => {
    expect(isHardTerminatorDot('3.14', dotIndex('3.14'))).toBe(false);
  });

  it('does not split on a known abbreviation', () => {
    for (const token of ['e.g', 'i.e', 'Dr', 'Mr', 'etc']) {
      const sample = `${token}. rest`;
      expect(isHardTerminatorDot(sample, sample.indexOf(`${token}.`) + token.length)).toBe(false);
    }
  });

  it('does not split on a single-letter initial', () => {
    expect(isHardTerminatorDot('U. S. A', dotIndex('U. S. A'))).toBe(false);
  });

  it('keeps files, domains and URL query punctuation inside their token', () => {
    for (const text of ['index.ts', 'example.com', 'https://example.com/a?b=yes!']) {
      for (let index = 0; index < text.length; index += 1) {
        if (text[index] === '.') expect(isHardTerminatorDot(text, index)).toBe(false);
      }
    }
  });
});
