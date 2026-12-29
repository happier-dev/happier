import { describe, expect, it } from 'vitest';

import { artifactViewRoute, readArtifactBodyVersionRouteParam } from './artifactViewRoute';

describe('Artifact address', () => {
    it('names one version on one Home and reads it back', () => {
        const href = artifactViewRoute('report', { serverId: 'home a', bodyVersion: 2 });
        expect(href).toBe('/artifacts/report?serverId=home%20a&bodyVersion=2');
        expect(readArtifactBodyVersionRouteParam(new URL(href, 'https://app').searchParams.get('bodyVersion'))).toBe(2);
    });

    it('opens the latest when a link names no readable version', () => {
        for (const value of [undefined, '', '0', '-1', '2.5', 'latest', ['2', '3']]) expect(readArtifactBodyVersionRouteParam(value)).toBeUndefined();
    });
});
