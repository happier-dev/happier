import * as React from 'react';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen } from '@/dev/testkit';

import { HtmlDocumentFrame } from './HtmlDocumentFrame';

const frames: Array<Record<string, unknown>> = [];
// The physical browser or native view.
vi.mock('@/components/plugins/hostedWeb/PluginHostedWebFrame', () => ({
    PluginHostedWebFrame: (props: Record<string, unknown>) => {
        frames.push(props);
        return React.createElement('PhysicalFrame');
    },
}));

describe('HtmlDocumentFrame', () => {
    it.each([
        ['fills its place', undefined, true],
        ['has its own height in a page that scrolls', 420, false],
    ] as const)('says whether it ends above the keyboard when it %s', async (_name, height, expected) => {
        frames.length = 0;
        await renderScreen(<HtmlDocumentFrame title="Report" testID="report" frameTestID="report-frame" frameKey="1" height={height}
            state={{ phase: 'ready', bundle: artifactHtmlBundleFromBodyV1('<!doctype html><input>') }}
            onError={() => undefined} failure={null} loading={null} />);
        await vi.waitFor(async () => {
            await flushHookEffects({ cycles: 2 });
            expect(frames.at(-1)?.endsAboveKeyboard).toBe(expected);
        });
    });
});
