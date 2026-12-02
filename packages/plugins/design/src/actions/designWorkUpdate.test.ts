import { expect, it } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';

import { designActions } from './designActions.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';

function home(header: Record<string, unknown>) {
    let revision = { headerVersion: 1, bodyVersion: 1 };
    const body = JSON.stringify({ v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] });
    const context = {
        signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'person' },
        // The host Action service is this plugin's boundary: it receives the same Artifact DTOs the host validates.
        services: { actions: { async execute(action: string, value: unknown) {
            if (action === 'artifact.get') return { artifact: { artifactId: 'work', header, revision, access: 'owner', body } };
            if (action === 'artifact.update') {
                const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
                header = update.header as Record<string, unknown>;
                revision = { headerVersion: revision.headerVersion + 1, bodyVersion: revision.bodyVersion + 1 };
                return { artifactId: 'work', revision };
            }
            throw new Error(`Unexpected Action: ${action}`);
        } } },
    } as unknown as PluginAccountActionContext;
    const update = (input: Record<string, unknown>) => designActions[DESIGN_ACTION_IDS.update].run({
        ref: { serverId: 'home', artifactId: 'work' }, expectedRevision: revision, ...input,
    } as never, context);
    return { update, header: () => header };
}

it('renames a Work and links it to a Project, then unlinks it, keeping the rest of its header', async () => {
    const work = home({ kind: 'design_work.v1', title: 'Untitled design' });
    await work.update({ title: 'Campaign' });
    expect(work.header()).toEqual({ kind: 'design_work.v1', title: 'Campaign' });
    await work.update({ projectKey: 'web', projectSourceId: 'web-source' });
    expect(work.header()).toEqual({ kind: 'design_work.v1', title: 'Campaign', projectKey: 'web', projectSourceId: 'web-source' });
    await work.update({ projectKey: 'docs' });
    expect(work.header()).toEqual({ kind: 'design_work.v1', title: 'Campaign', projectKey: 'docs' });
    await work.update({ projectKey: null });
    expect(work.header()).toEqual({ kind: 'design_work.v1', title: 'Campaign' });
});
