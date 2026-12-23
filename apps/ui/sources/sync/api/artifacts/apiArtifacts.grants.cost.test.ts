import { afterEach, expect, it } from 'vitest';
import { createArtifactAccessApi } from './apiArtifacts';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';

afterEach(resetHttpConditionalCacheForTests);

it('revalidates the same Artifact grant projection without transferring an unchanged body', async () => {
    const validators: Array<string | null> = [];
    const statuses: number[] = [];
    const owner = { artifactId: 'review', ownerAccountId: 'alice', access: 'owner', grants: [] };
    let current = owner;
    let etag = '"first"';
    let withdrawn = false;
    const api = createArtifactAccessApi({ token: 'grant-reader' }, {
        serverId: 'grant-home',
        request: async (_path, init) => {
            const validator = new Headers(init?.headers).get('if-none-match');
            validators.push(validator);
            const response = withdrawn ? Response.json({ error: 'artifact_forbidden' }, { status: 403 })
                : validator === etag ? new Response(null, { status: 304, headers: { etag } })
                    : Response.json(current, { headers: { etag } });
            statuses.push(response.status);
            return response;
        },
    });
    const target = { artifactId: owner.artifactId };
    await expect(api.list(target)).resolves.toEqual(owner);
    await expect(api.list(target)).resolves.toEqual(owner);
    expect(validators).toEqual([null, '"first"']);
    expect(statuses).toEqual([200, 304]);

    current = { ...owner, access: 'edit' };
    etag = '"second"';
    await expect(api.list(target)).resolves.toEqual(current);
    withdrawn = true;
    await expect(api.list(target)).rejects.toMatchObject({ status: 403 });
    withdrawn = false;
    await expect(api.list(target)).resolves.toEqual(current);
    expect(validators).toEqual([null, '"first"', '"first"', '"second"', null]);
    expect(statuses).toEqual([200, 304, 200, 403, 200]);
});
