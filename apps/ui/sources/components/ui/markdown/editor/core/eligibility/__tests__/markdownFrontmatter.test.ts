import { describe, expect, it } from 'vitest';

import { extractFrontMatter, reattachFrontMatter } from '../markdownFrontmatter';

describe('extractFrontMatter', () => {
    it('returns the raw body unchanged when there is no frontmatter', () => {
        const raw = '# Title\n\nBody text.';
        expect(extractFrontMatter(raw)).toEqual({ frontmatter: null, body: raw });
    });

    it('splits a leading YAML frontmatter block off the body', () => {
        const raw = '---\ntitle: Hello\ntags: [a, b]\n---\n# Title\n\nBody.';
        const { frontmatter, body } = extractFrontMatter(raw);

        expect(frontmatter).toBe('---\ntitle: Hello\ntags: [a, b]\n---\n');
        expect(body).toBe('# Title\n\nBody.');
    });

    it('supports the YAML end-of-document delimiter (...)', () => {
        const raw = '---\ntitle: Hello\n...\nBody.';
        const { frontmatter, body } = extractFrontMatter(raw);

        expect(frontmatter).toBe('---\ntitle: Hello\n...\n');
        expect(body).toBe('Body.');
    });

    it.each([
        { newline: '\n', close: '---' },
        { newline: '\r\n', close: '...' },
    ])('keeps the first body after an empty header ($close)', ({ newline, close }) => {
        const header = ['---', close, ''].join(newline);
        const content = ['# Field notes', '', '---', '', 'Pack gloves.'].join(newline);
        const { frontmatter, body } = extractFrontMatter(header + content);
        expect(frontmatter).toBe(header);
        expect(body).toBe(content);
        expect(reattachFrontMatter(frontmatter, body)).toBe(header + content);
        expect(reattachFrontMatter(frontmatter, body.replace('gloves', 'boots'))).toBe(
            header + content.replace('gloves', 'boots'),
        );
    });

    it('does not treat a horizontal rule mid-document as frontmatter', () => {
        const raw = '# Title\n\n---\n\nMore.';
        expect(extractFrontMatter(raw)).toEqual({ frontmatter: null, body: raw });
    });

    it('round-trips losslessly through reattachFrontMatter', () => {
        const raw = '---\ntitle: Hello\n---\n# Title\n\nBody.';
        const { frontmatter, body } = extractFrontMatter(raw);
        expect(reattachFrontMatter(frontmatter, body)).toBe(raw);
    });

    it('leaves a delimiter prefix inside a body line untouched', () => {
        const raw = '---\ntitle: Checklist\n---not a delimiter';
        const { frontmatter, body } = extractFrontMatter(raw);
        expect(frontmatter).toBeNull();
        expect(reattachFrontMatter(frontmatter, body)).toBe(raw);
    });

    it.each(['\n', '\r\n'])('separates the first body from an EOF header (%j)', (newline) => {
        const raw = ['---', 'title: Checklist', '---'].join(newline);
        const { frontmatter, body } = extractFrontMatter(raw);
        expect(reattachFrontMatter(frontmatter, body)).toBe(raw);
        expect(reattachFrontMatter(frontmatter, 'Pack gloves')).toBe(raw + newline + 'Pack gloves');
        expect(reattachFrontMatter(frontmatter, newline + 'Pack gloves')).toBe(raw + newline + 'Pack gloves');
    });

    it('reattach is a no-op when frontmatter is null', () => {
        expect(reattachFrontMatter(null, '# Body')).toBe('# Body');
    });
});
