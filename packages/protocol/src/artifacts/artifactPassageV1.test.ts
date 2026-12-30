import { describe, expect, it } from 'vitest';
import { captureDocPassageV1, docPassageEditTargetV1, locateDocPassageThreadV1, locateDocPassageV1, prepareDocEditBodyV1 } from './artifactPassageV1.js';

const ref = { kind: 'doc' as const, artifactId: 'doc', serverId: 'home' };
const revision = { headerVersion: 1, bodyVersion: 2 };
const source = '😀 first **again** / again!';
const start = source.lastIndexOf('again');

describe('revision-qualified Doc source operations', () => {
  it.each([
    { source: '# Plans\n\n😀 Welcome home! Keep prices steady.\n\nNext steps.', selection: 'Welcome', whole: '😀 Welcome home! Keep prices steady.' },
    { source: 'First plans.\n\nWe keep prices steady. The oven pays for itself.\n\nNext steps.',
      selection: 'prices steady. The oven', whole: 'We keep prices steady. The oven pays for itself.' },
    { source: 'Earlier plans.\r\n \r\nDr. Smith will keep prices\r\nsteady for regulars.\r\n\r\nNext steps.',
      selection: 'prices\r\nsteady', whole: 'Dr. Smith will keep prices\r\nsteady for regulars.' },
  ])('keeps the highlight while expanding its containing paragraphs ($selection)', ({ source, selection, whole }) => {
    const start = source.indexOf(selection);
    const passage = captureDocPassageV1({ ref, revision, source, range: { start, end: start + selection.length } });
    expect(passage.quote).toBe(selection);
    expect(passage.range).toEqual({ start, end: start + selection.length });
    const target = docPassageEditTargetV1(passage);
    expect(target.quote).toBe(whole);
    expect(source.slice(target.range.start, target.range.end)).toBe(whole);
    expect(prepareDocEditBodyV1({ ref, revision, source, proposal: { target, baseRevision: revision,
      before: whole, after: 'Rewritten.', reason: '' } })).toBe(source.replace(whole, 'Rewritten.'));
  });

  it('captures the selected second occurrence from UTF-16 source without searching rendered text', () => {
    expect(captureDocPassageV1({ ref, revision, source, range: { start, end: start + 5 } })).toEqual({
      ref, revision, range: { start, end: start + 5 }, quote: 'again', prefix: source.slice(0, start), suffix: '!',
    });
    expect(() => captureDocPassageV1({ ref: { kind: 'doc', artifactId: 'doc' }, revision,
      source, range: { start, end: start + 5 } })).toThrow();
    expect(() => captureDocPassageV1({ ref, revision, source, range: { start: 0, end: source.length + 1 } })).toThrow();
  });

  it('never picks the first duplicate when displaying a changed revision', () => {
    const target = captureDocPassageV1({ ref, revision, source, range: { start, end: start + 5 } });
    expect(locateDocPassageV1({ target, source, revision })).toEqual({ state: 'exact', range: target.range });
    const later = { headerVersion: 2, bodyVersion: 3 };
    expect(locateDocPassageV1({ target, source: `intro ${source}`, revision: later })).toEqual({ state: 'relocated', range: { start: start + 6, end: start + 11 } });
    const { prefix: _prefix, suffix: _suffix, ...legacy } = target;
    expect(locateDocPassageV1({ target: legacy, source: `intro ${source}`, revision: later })).toEqual({ state: 'detached' });
    expect(locateDocPassageV1({ target: { ...target, prefix: ' / ', suffix: '!' },
      source: `intro ${source}`, revision: later })).toEqual({ state: 'relocated', range: { start: start + 6, end: start + 11 } });
    expect(locateDocPassageV1({ target, source: 'gone', revision: later })).toEqual({ state: 'detached' });
  });

  it.each([
    ['between two sentences', 'The wall is sound. Keep the old tiles. The door opens outward.'],
    ['at the start of a paragraph', 'Keep the old tiles. The door opens outward.'],
    ['at the end of a paragraph', 'The wall is sound. Keep the old tiles.'],
    ['in a moved paragraph', 'The wall is sound. Keep the old tiles. The door opens outward.', true],
  ] as const)('places a rewritten sentence %s at its new source range', (_case, paragraph, moves = false) => {
    const quote = 'Keep the old tiles.';
    const rewritten = 'Replace the tiles with slate.';
    const source = `# Entrance\r\n\r\n${paragraph}\r\n\r\n# Garden`;
    const start = source.indexOf(quote);
    const target = captureDocPassageV1({ ref, revision, source, range: { start, end: start + quote.length } });
    const updated = paragraph.replace(quote, rewritten);
    const later = { ...revision, bodyVersion: 3 };
    const newSource = moves ? `# Garden\r\n\r\n${updated}\r\n\r\n# Entrance` : source.replace(paragraph, updated);
    const newStart = newSource.indexOf(rewritten);
    const location = { state: 'revised', range: { start: newStart, end: newStart + rewritten.length } };
    expect(locateDocPassageV1({ target, source: newSource, revision: later })).toEqual(location);
    expect(locateDocPassageThreadV1({ target, source: newSource, revision: later, messages: [] }))
      .toMatchObject({ location, quote, quoteRevision: revision });
  });

  it.each([
    ['repeated surrounding sentences', 'The wall is sound. Use slate. The door opens outward.\n\nThe wall is sound. Use ceramic. The door opens outward.'],
    ['surrounding sentences in separate paragraphs', 'The wall is sound.\n\nUse slate. The door opens outward.'],
    ['a deleted sentence', 'The wall is sound. The door opens outward.'],
    ['more than one possible replacement sentence', 'The wall is sound. Use slate. Sweep daily. The door opens outward.'],
    ['a changed surrounding sentence', 'The wall needs repairs. Use slate. The door opens outward.'],
  ])('keeps the annotation detached with %s', (_case, newSource) => {
    const quote = 'Keep the old tiles.';
    const source = `The wall is sound. ${quote} The door opens outward.`;
    const start = source.indexOf(quote);
    const target = captureDocPassageV1({ ref, revision, source, range: { start, end: start + quote.length } });
    expect(locateDocPassageV1({ target, source: newSource, revision: { ...revision, bodyVersion: 3 } }))
      .toEqual({ state: 'detached' });
  });

  it('finds the single rewrite near the end of a long Document with many repeated prefixes', () => {
    const quote = 'Keep the old tiles.';
    const prefix = 'The wall is sound. ';
    const suffix = ' The door opens outward.';
    const earlier = `${prefix}Use plywood. The gate opens outward.\n\n`.repeat(20_000);
    const source = `${earlier}${prefix}${quote}${suffix}`;
    const start = earlier.length + prefix.length;
    const target = captureDocPassageV1({ ref, revision, source, range: { start, end: start + quote.length } });
    const rewritten = 'Use slate.';
    expect(locateDocPassageV1({ target, source: `${earlier}${prefix}${rewritten}${suffix}`,
      revision: { ...revision, bodyVersion: 3 } }))
      .toEqual({ state: 'revised', range: { start, end: start + rewritten.length } });
  });

  it('refuses to apply an existing proposal over a rewritten sentence', () => {
    const quote = 'Keep the old tiles.';
    const source = `The wall is sound. ${quote} The door opens outward.`;
    const start = source.indexOf(quote);
    const target = captureDocPassageV1({ ref, revision, source, range: { start, end: start + quote.length } });
    const later = { ...revision, bodyVersion: 3 };
    const newSource = source.replace(quote, 'Use slate.');
    expect(locateDocPassageThreadV1({ target, source: newSource, revision: later, messages: [], purpose: 'propose' }).location)
      .toEqual({ state: 'detached' });
    expect(() => prepareDocEditBodyV1({ ref, source: newSource, revision: later,
      proposal: { target, baseRevision: revision, before: quote, after: 'Use ceramic.', reason: '' } }))
      .toThrow('version_mismatch');
  });

  it('replaces exactly the reviewed occurrence, also in a later version that still has it once', () => {
    const target = captureDocPassageV1({ ref, revision, source, range: { start, end: start + 5 } });
    const proposal = { target, baseRevision: revision, before: 'again', after: 'once', reason: 'Avoid repetition' };
    expect(prepareDocEditBodyV1({ proposal, ref, revision, source })).toBe('😀 first **again** / once!');
    for (const later of [{ ...revision, headerVersion: 2 }, { ...revision, bodyVersion: 3 }]) {
      // Somebody else's words around the passage stay as they wrote them.
      expect(prepareDocEditBodyV1({ proposal, ref, revision: later, source: `Intro.\n\n${source}\n\nMore.` }))
        .toBe('Intro.\n\n😀 first **again** / once!\n\nMore.');
      const { prefix: _prefix, suffix: _suffix, ...bare } = target;
      for (const [changedTarget, changedSource] of [[target, source.replace(/again/g, 'other')], [bare, source]] as const) {
        expect(() => prepareDocEditBodyV1({ proposal: { ...proposal, target: changedTarget }, ref, revision: later, source: changedSource }))
          .toThrow('version_mismatch');
      }
    }
    expect(() => prepareDocEditBodyV1({ proposal, ref: { ...ref, serverId: 'other' }, revision, source })).toThrow('server_target_mismatch');
    expect(() => prepareDocEditBodyV1({ proposal, ref, revision, source: source.replace(/again/g, 'other') })).toThrow('doc_passage_mismatch');
  });
});
