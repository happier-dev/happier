import type { Frame, Page } from '@playwright/test';

import { waitFor } from '../timing';

export async function waitForFrameByTestId(page: Page, testId: string, timeoutMs = 60_000): Promise<Frame> {
    let match: Frame | undefined;
    await waitFor(async () => {
        // Avoid frameLocator and contentFrame, which can serialize the entire multi-megabyte srcdoc.
        const frames = page.frames().filter(frame => frame.parentFrame() !== null && !frame.isDetached());
        const visible = await Promise.all(frames.map(frame =>
            frame.getByTestId(testId).first().isVisible().catch(() => false)));
        match = frames.find((_, index) => visible[index]);
        return match !== undefined;
    }, { timeoutMs, context: `visible frame content ${testId}` });
    if (!match) throw new Error(`No frame rendered ${testId}`);
    return match;
}
