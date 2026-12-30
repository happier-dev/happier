import { describe, expect, it } from 'vitest';
import { buildProseChangedLines } from './proseChangedWords';

describe('one version read against its base', () => {
    // REAL-USER-PASS-2 G8: What's new dumped the whole section; it shows only the changed lines, words marked.
    it('yields only the changed line, with the words this side changed marked', () => {
        const lines = buildProseChangedLines('Keep notes.\nBefore drafting, ask me which packages to include.\nBe brief.\n',
            'Keep notes.\nBefore drafting, run prerelease-check on every bumped package.\nBe brief.\n');
        expect(lines).toHaveLength(1);
        expect(lines[0]!.filter(run => run.kind === 'same').map(run => run.text).join('')).toContain('Before drafting,');
        expect(lines[0]!.filter(run => run.kind === 'added').map(run => run.text).join('')).toContain('run prerelease-check');
        expect(lines[0]!.map(run => run.text).join('')).not.toContain('ask me');
    });

    it('keeps deleted words and lines while dropping unchanged lines', () => {
        const lines = buildProseChangedLines('Water the old herbs.\nCheck the forecast.\nStay brief.\n',
            'Water the herbs.\nStay brief.\n');
        expect(lines.map(line => line.map(run => run.text).join(''))).toEqual(['Water the old herbs.', 'Check the forecast.']);
        expect(lines.flat().filter(run => run.kind === 'removed').map(run => run.text.trim())).toEqual(['old', 'Check the forecast.']);
        expect(buildProseChangedLines('Stay brief.\n', 'Stay brief.\n')).toEqual([]);
    });

    it('keeps a replaced passage on its own lines, without the words it replaced', () => {
        const text = (base: string, side: string) => buildProseChangedLines(base, side).map(line => line.map(run => run.text).join(''));
        const base = 'Run every test\nKeep all artifacts\n';
        expect(text(base, 'Run smoke tests\n')).toEqual(['Run smoke tests']);
        expect(text('Run smoke tests\n', base)).toEqual(['Run every test', 'Keep all artifacts']);
    });

    it('reads appended lines as changed lines without blank lines or numbering', () => {
        const lines = buildProseChangedLines('', '\nFirst new line.\n\nSecond new line.\n');
        expect(lines.map(line => line.map(run => run.text).join(''))).toEqual(['First new line.', 'Second new line.']);
        expect(lines.every(line => line.every(run => run.kind === 'added'))).toBe(true);
    });
});
