import { expect, it } from 'vitest';
import { TriageReadSourceSessionLinksResultV1Schema } from '@happier-dev/triage-protocol/v1';

import { createFixtureHostApi } from '@/app/(app)/dev/plugin-tabs';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';

it.each([
    { state: 'populated', paths: ['happier-dev/happier#2502', 'happier-dev/happier#2481', 'happier-dev/happier#2471'] },
    { state: 'empty', paths: [] },
] as const)('supplies the $state Triage relations at the resource boundary', async ({ state, paths }) => {
    const host = createFixtureHostApi(createPluginSurfaceContextFixture(), state);
    const payload = await host.readResource('session-links-v1');
    const parsed = TriageReadSourceSessionLinksResultV1Schema.safeParse(JSON.parse(
        typeof payload.bytes === 'string' ? payload.bytes : new TextDecoder().decode(payload.bytes),
    ));
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
    const result = parsed.data;
    expect(result.kind).toBe('complete');
    expect(result.links.map(link => link.displayPath)).toEqual(paths);
});

it('reports a failed Triage relation read through the resource boundary', async () => {
    const host = createFixtureHostApi(createPluginSurfaceContextFixture(), 'failed');
    await expect(host.readResource('session-links-v1')).rejects.toThrow('Fixture session links unavailable');
});
