import { describe, expect, it } from 'vitest';

import { normalizeLooseListContinuations } from './normalizeLooseListContinuations';

it.each(['# Notes', '#', '***', '* * *', '---'])('preserves prose below the standalone block %s', (boundary) => {
    const source = `- Opening\n  paragraph continues\n\n  ${boundary}\n  Closing prose`;
    expect(normalizeLooseListContinuations(source)).toBe(
        `- Opening paragraph continues\n\n  ${boundary}\n  Closing prose`,
    );
});

describe('normalizeLooseListContinuations', () => {
    it('keeps prose after a complete sentence-style ordered list outside the list', () => {
        const markdown = [
            'There are only two valid choices:',
            '',
            '1. Queue it for the next fresh turn.',
            '2. Stop/interrupt the current turn, then send it as a fresh turn now.',
            '',
            'So the UX should expose that distinction.',
        ].join('\n');

        expect(normalizeLooseListContinuations(markdown)).toBe(markdown);
    });

    it('keeps prose after a complete sentence-style preset list outside the list', () => {
        const markdown = [
            'So my recommendation is:',
            '',
            '1. Keep `Night Dark` as the cooler, blue-gray theme.',
            '2. Add `Pitch Dark` as the darker, more neutral one.',
            '3. Make `Pitch Dark` slightly warmer and flatter than `Night Dark`, but not as bright as `Crisp Dark`.',
            '',
            'That gives you a clean separation:',
        ].join('\n');

        expect(normalizeLooseListContinuations(markdown)).toBe(markdown);
    });

    it('keeps prose after a final heading-style ordered list item outside the list', () => {
        const markdown = [
            "Done. I've created a 5-item internal to-do list scoped to the current branch's changes:",
            '',
            '1. **Review monorepo structure and package layout** — pending',
            '2. **Audit CLI backend and RPC handler changes** — pending',
            '3. **Review UI screen and component modifications** — pending',
            '4. **Check stack scripts and Tauri dev runtime updates** — pending',
            '5. **Summarize findings and open questions** — pending',
            '',
            'The list is live in the session.',
        ].join('\n');

        expect(normalizeLooseListContinuations(markdown)).toBe(markdown);
    });

    it('keeps prose after a restarted final ordered list item outside the list', () => {
        const markdown = [
            '1. **First group item**',
            '',
            'Details for the first group item.',
            '',
            '1. **Second group item**',
            '',
            'Details for the second group item.',
            '',
            'The restarted list is complete.',
        ].join('\n');

        expect(normalizeLooseListContinuations(markdown)).toBe([
            '1. **First group item**',
            '',
            '   Details for the first group item.',
            '',
            '1. **Second group item**',
            '',
            'Details for the second group item.',
            '',
            'The restarted list is complete.',
        ].join('\n'));
    });

    it('normalizes heading-style list item continuation paragraphs', () => {
        expect(normalizeLooseListContinuations([
            '1. **Folder as user-owned organization state**',
            '',
            'Open WebUI gets this right.',
            '',
            '2. **Flat storage, tree derived in UI/domain code**',
            '',
            'They store folders flat with `parent_id`.',
        ].join('\n'))).toBe([
            '1. **Folder as user-owned organization state**',
            '',
            '   Open WebUI gets this right.',
            '',
            '2. **Flat storage, tree derived in UI/domain code**',
            '',
            'They store folders flat with `parent_id`.',
        ].join('\n'));
    });

    it('normalizes period-ending title continuations only up to the next list boundary', () => {
        expect(normalizeLooseListContinuations([
            '1. Provider cards as operational dashboards.',
            '',
            'Cards combine provider identity, health, route status, and actions.',
            '',
            '2. Explicit switch mode vs additive mode.',
            '',
            'The model is simple and user-aligned.',
            '',
            '**Next Section**',
            '',
            'This paragraph must stay outside the list.',
        ].join('\n'))).toBe([
            '1. Provider cards as operational dashboards.',
            '',
            '   Cards combine provider identity, health, route status, and actions.',
            '',
            '2. Explicit switch mode vs additive mode.',
            '',
            '   The model is simple and user-aligned.',
            '',
            '**Next Section**',
            '',
            'This paragraph must stay outside the list.',
        ].join('\n'));
    });

    it('normalizes multi-block continuations before the next ordered marker', () => {
        expect(normalizeLooseListContinuations([
            '1. Add a “Provider Accounts” quick-switch screen.',
            '',
            'Build on existing connected services and account groups. Show:',
            '',
            '- Provider/agent.',
            '- Current connected profile.',
            '',
            'Use existing architecture:',
            '',
            '- `packages/agents/src/manifest.ts`',
            '- `apps/cli/src/backends/catalog.ts`',
            '',
            '2. Add compact provider/account cards.',
            '',
            'Each card should show:',
            '',
            '- Agent icon/name.',
            '- CLI install/resolution status.',
            '',
            '3. Add a read-only terminal status command.',
        ].join('\n'))).toBe([
            '1. Add a “Provider Accounts” quick-switch screen.',
            '',
            '   Build on existing connected services and account groups. Show:',
            '',
            '   - Provider/agent.',
            '   - Current connected profile.',
            '',
            '   Use existing architecture:',
            '',
            '   - `packages/agents/src/manifest.ts`',
            '   - `apps/cli/src/backends/catalog.ts`',
            '',
            '2. Add compact provider/account cards.',
            '',
            '   Each card should show:',
            '',
            '   - Agent icon/name.',
            '   - CLI install/resolution status.',
            '',
            '3. Add a read-only terminal status command.',
        ].join('\n'));
    });

    it('normalizes heading-style ordered lists that use one-dot markers for every item', () => {
        expect(normalizeLooseListContinuations([
            '1. **First idea**',
            '',
            'Description for the first idea.',
            '',
            '1. **Second idea**',
            '',
            'Description for the second idea.',
        ].join('\n'))).toBe([
            '1. **First idea**',
            '',
            '   Description for the first idea.',
            '',
            '1. **Second idea**',
            '',
            'Description for the second idea.',
        ].join('\n'));
    });

    it('joins a wrapped list item onto one line so the renderer draws one paragraph', () => {
        const markdown = [
            '- **Workspace-aware handoff** — choose a finite copy, a continuously updated relationship,',
            '  or no workspace move. Happier now uses its verified engine for `reconciliation` and',
            '  keeps intent in daemon-owned settings.',
            '- **Safe mixed-version handoff** — older daemons return a typed result.',
            '',
            '1. First step wraps over',
            '   two lines.',
        ].join('\n');

        expect(normalizeLooseListContinuations(markdown)).toBe([
            '- **Workspace-aware handoff** — choose a finite copy, a continuously updated relationship, or no workspace move. Happier now uses its verified engine for `reconciliation` and keeps intent in daemon-owned settings.',
            '- **Safe mixed-version handoff** — older daemons return a typed result.',
            '',
            '1. First step wraps over two lines.',
        ].join('\n'));
    });

    it('keeps a nested list, a code fence, a separate paragraph and an authored hard break in a list item as they are', () => {
        const markdown = [
            '- parent line',
            '  - nested item',
            '- fenced',
            '  ```ts',
            '  const a = 1;',
            '  const b = 2;',
            '  ```',
            '- hard break  ',
            '  stays apart',
            '- first paragraph',
            '',
            '  second paragraph',
            '  carries on',
        ].join('\n');

        expect(normalizeLooseListContinuations(markdown)).toBe([
            '- parent line',
            '  - nested item',
            '- fenced',
            '  ```ts',
            '  const a = 1;',
            '  const b = 2;',
            '  ```',
            '- hard break  ',
            '  stays apart',
            '- first paragraph',
            '',
            '  second paragraph carries on',
        ].join('\n'));
    });

    it.each([
        ['a fence indented four columns', ['- Example', '', '    ```js', '    foo()', '      extra', '    ```']],
        ['a fence directly after its marker', ['1. ```sh', '   cd app', '   pnpm test', '   ```']],
        ['a paragraph right below a closed fence', ['- Example', '  ```sh', '  pnpm test', '  ```', '  Then read the log.']],
        ['an indented code block', ['- Example', '', '      first line', '      second line', '', '      third line']],
    ])('keeps the lines of code in a list item apart: %s', (_name, lines) => {
        expect(normalizeLooseListContinuations(lines.join('\n'))).toBe(lines.join('\n'));
    });

    it('gives a streamed message at every length what the same text gives when read whole', () => {
        const markdown = [
            'Intro', '- wrapped item', '  carries on', '  # not a heading here', '- with code', '',
            '  ```md', '# inside the item fence', '1. still code', '  ```', '  after the fence', '',
            '## Outline', '', '1. **First**', '', 'Body of the first.', '- a bullet below it', '  that wraps', '',
            '2. **Second**', '', 'Body of the second.', '', '---', '', '- last', '  wraps too', 'Closing words.',
        ].join('\n');
        for (let length = 1; length <= markdown.length; length += 1) {
            const streamed = normalizeLooseListContinuations(markdown.slice(0, length));
            // Another opening line shares no settled prefix, so this one is read whole.
            const whole = normalizeLooseListContinuations(`${length}\n${markdown.slice(0, length)}`);
            expect(streamed, `at ${length}`).toBe(whole.slice(whole.indexOf('\n') + 1));
            normalizeLooseListContinuations(markdown.slice(0, length));
        }
    });

    it('leaves an indented line outside a list alone', () => {
        const markdown = ['A paragraph', '  indented but not in a list'].join('\n');

        expect(normalizeLooseListContinuations(markdown)).toBe(markdown);
    });
});
