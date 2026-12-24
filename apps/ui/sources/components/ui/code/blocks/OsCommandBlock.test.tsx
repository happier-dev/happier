import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { CopyIconButton } from '@/components/ui/copy/CopyIconButton';
import { OsCommandBlock } from './OsCommandBlock';

afterEach(() => { standardCleanup(); });

const script = `set -eu; ${'download_part "$url"; '.repeat(150)}happier setup --done`;
// Drawing breaks a line after `https:`; the copied command does not.
const drawnText = (value: string) => value.replace(/https:\s+\/\//g, 'https://');
const render = (command: string) => renderScreen(
    <OsCommandBlock testID="command" commands={{ macos: command, linux: command, windows: command }} />,
);

describe('OsCommandBlock', () => {
    it('shows the first lines of a long script with Copy for all of it, and the rest on request', async () => {
        const screen = await render(script);
        expect(screen.getTextContent()).not.toContain('--done');
        expect(screen.findByType(CopyIconButton).props.text).toBe(script);
        await pressTestInstanceAsync(screen.findByProps({ accessibilityLabel: t('toolView.showNextPart') }), 'show more');
        expect(screen.getTextContent()).toContain('--done');
        expect(screen.findAllByProps({ accessibilityLabel: t('toolView.showNextPart') })).toHaveLength(0);
    });

    it('shows a one-line command whole', async () => {
        const command = 'curl -fsSL https://happier.dev/install | bash -s -- --run setup -- --home-url https://home.example.test';
        const screen = await render(command);
        expect(drawnText(screen.getTextContent())).toContain(command);
        expect(screen.findAllByProps({ accessibilityLabel: t('toolView.showNextPart') })).toHaveLength(0);
    });
});
