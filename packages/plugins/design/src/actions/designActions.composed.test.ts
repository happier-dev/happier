import { describe, expect, it } from 'vitest';
import { DesignFrameV1Schema, DesignWorkV1Schema, editLayers, restoreDesignWork } from '../artifacts/designWorkV1.js';
import { resolveDesignBreakpoints } from '../artifacts/designSystemV1.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { generateDesignCode } from '../artifacts/designCode.js';
import {
    ACTION_INVOKE_ACTION_ID_V1, createPluginActionPresentUserGate, executeCanvasEditDecisionV1,
    ExternalActionExecutionAuthorizationV1Schema, readExternalActionBindingAuthority,
} from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { manifest } from '../manifest.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { prepareCanvasEditCandidate } from './designProposalActions.js';

describe('inline Design scene', () => {

    it('accepts a path-like Source ID when someone files a Design from the UI', async () => {
        const { designActions } = await import('./designActions.js');
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const written: unknown[] = [];
        const context = { services: { actions: { execute: async (id: string, input: unknown) => {
            if (id !== 'artifact.create') throw new Error(`Unexpected Action: ${id}`);
            written.push(input);
            return { artifactId: 'new-design', revision };
        } } } };
        const action = designActions[DESIGN_ACTION_IDS.create];
        const input = {
            title: 'Filed design', projectKey: 'existing-project', projectSourceId: '/private/owner/project',
        };
        await action.run(input, context as unknown as import('@happier-dev/plugin-sdk').PluginAccountActionContext);

        expect(written).toEqual([expect.objectContaining({
            header: { title: 'Filed design', kind: 'design_work.v1' },
            filing: { projectKey: 'existing-project', projectSourceId: '/private/owner/project' },
        })]);
    });

    it('duplicates a retained Design into its Project without putting the Project into the copy\'s header', async () => {
        const { designActions } = await import('./designActions.js');
        const { ArtifactActionInputSchemasV1 } = await import('@happier-dev/plugin-sdk/resources');
        const artifactId = 'filed-design';
        const revision = { headerVersion: 1, bodyVersion: 2 };
        const work = DesignWorkV1Schema.parse({
            v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [],
        });
        let copied: ReturnType<typeof ArtifactActionInputSchemasV1['artifact.create']['parse']> | undefined;
        const context = {
            signal: new AbortController().signal,
            accountScope: { serverId: 'home', accountId: 'owner' },
            services: { actions: { async execute(action: string, input: unknown) {
                if (action === 'artifact.get') {
                    expect(input).toMatchObject({ artifactId, revision: { bodyVersion: 2 } });
                    return { artifact: { artifactId, access: 'owner', revision, body: JSON.stringify(work),
                        header: { kind: work.kind }, provenance: { projectKey: 'private-project', projectSourceId: 'private-source' } } };
                }
                if (action === 'projects.sources.read') return { ok: true, source: { id: 'private-source' } };
                if (action !== 'artifact.create') throw new Error(`Unexpected Action: ${action}`);
                copied = ArtifactActionInputSchemasV1['artifact.create'].parse(input);
                return { artifactId: 'copy' };
            } } },
        };
        await designActions[DESIGN_ACTION_IDS.duplicate].run({ ref: { serverId: 'home', artifactId }, title: 'Copy', revision },
            context as unknown as import('@happier-dev/plugin-sdk').PluginAccountActionContext);
        expect(copied?.header).toEqual({ kind: work.kind, title: 'Copy' });
        expect(copied).toMatchObject({ body: JSON.stringify(work), filing: { projectKey: 'private-project', projectSourceId: 'private-source' } });
    });

    it.each([
        DESIGN_ACTION_IDS.restore, DESIGN_ACTION_IDS.attach, DESIGN_ACTION_IDS.previewPublish, DESIGN_ACTION_IDS.mixApply,
        DESIGN_ACTION_IDS.mixHandoff, DESIGN_ACTION_IDS.builtPrepareRepo,
    ])(
        'asks before an agent runs %s, respects the Account waiver, and takes the person\'s own press as their answer', async (id) => {
            const action = manifest.contributes.actions.find(candidate => candidate.id === id);
            if (!action) throw new Error(`Missing Design Action ${id}`);
            const authorize = (approvalRequiredByActionSettings?: boolean) => createPluginActionPresentUserGate({
                resolve: () => ({ status: 'resolved', action, policy: {
                    ...action, qualifiedId: `${DESIGN_PLUGIN_ID}/actions/${id}`, occurrenceId: 'design-test',
                    approvalRequiredByActionSettings,
                    authorization: {
                        generation: { targetGeneration: '1', desiredGeneration: '1', appliedGeneration: '1' },
                        resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [],
                    },
                } }),
                requestCurrentIntent: async ({ invocationSurface, fingerprint }) => invocationSurface === 'ui'
                    ? { status: 'approved', fingerprint, artifactId: 'design-approval' }
                    : { status: 'deferred', artifactId: 'design-approval' },
            });
            const agent = { surface: 'agent', invocationSurface: 'agent', invocationAuthority: 'account_automation', input: {} } as const;
            for (const surface of ['agent', 'plugin'] as const) {
                if ([DESIGN_ACTION_IDS.attach, DESIGN_ACTION_IDS.previewPublish].some(localId => localId === id) && surface === 'plugin') continue;
                expect(action.surfaces, id).toContain(surface);
                const invocation = { ...agent, surface };
                expect(await authorize().admit(invocation)).toMatchObject({ status: 'deferred', artifactId: 'design-approval' });
                expect(await authorize(false).admit(invocation)).toMatchObject({ status: 'admitted' });
            }
            const pressed = await authorize().admit({ ...agent, surface: 'ui', invocationSurface: 'ui', invocationAuthority: 'present_user' });
            expect(pressed).toMatchObject({ status: 'admitted' });
            expect('artifactId' in pressed).toBe(false);
        },
    );

    it('applies the exact committed proposal to a replacement Blob and preserves the original on decline', async () => {
        const nodes = { desktop: { kind: 'frame', title: 'Desktop', children: [] }, mobile: { kind: 'frame', title: 'Mobile', children: [] } };
        const frame = (frameId: string) => ({ frameId, frameRevision: 3, styles: {}, stylesheet: '',
            layerTree: { roots: ['label'], nodes: { label: { kind: 'text', text: 'Original' } } } });
        const work = { v: 1, kind: 'design_work.v1', roots: ['desktop', 'mobile'], nodes,
            frames: { desktop: frame('desktop'), mobile: frame('mobile') }, viewports: [], themeModes: [], assets: [] };
        const stored = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [] });
        const revision = { headerVersion: 1, bodyVersion: 3 };
        const artifact = { header: { kind: work.kind }, body: { mime: DESIGN_PACKAGE_MIME_V1 }, revision };
        const proposalRef = { kind: 'discussion' as const, discussion: { serverId: 'srv_design_home', discussionId: 'thread' }, messageId: 'review' };
        const profileRef = { ...proposalRef, discussion: { ...proposalRef.discussion, serverId: 'home-profile' } };
        const proposal = { v: 1, target: { v: 1, ref: { serverId: 'srv_design_home', artifactId: 'canvas' }, baseRevision: revision, frameId: 'desktop', frameRevision: 3, nodeId: 'label' }, operations: [
            { op: 'set_text', nodeId: 'label', text: 'Reviewed heading' }, { op: 'set_frame_styles', styles: { width: '320px' } },
        ] } as const;
        const decidedBy = { accountId: 'reviewer', atMs: 42 };
        let current = stored;
        const ports: Parameters<typeof executeCanvasEditDecisionV1>[2] = {
            readDiscussion: async () => ({ v: 1, serverId: 'home-profile', discussionId: 'thread', messages: [{ id: 'review', messageRef: profileRef,
                discussionId: 'thread', localId: null, seq: 1, authorAccountId: 'origin', accountActor: null, producerV1: null, mentionedAccountIds: [],
                content: { kind: 'canvas_edit_proposal', proposal }, docEditProposalDispositionV1: { state: 'open' }, createdAt: 1 }],
                hasMoreOlder: false, messageSeq: 1, incomplete: false }),
            decline: async ({ proposalRef }) => ({ proposalRef, docEditProposalDispositionV1: { state: 'declined', decidedBy } }),
            accept: async (_request, admitted) => {
                if (!admitted) throw new Error('Expected the committed proposal to be open');
                const replacement = prepareCanvasEditCandidate(admitted, artifact, current);
                if (typeof replacement === 'string') throw new Error('Expected a replacement Blob');
                current = replacement.bytes;
                return { proposalRef, docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: { ...revision, bodyVersion: 4 }, decidedBy } };
            },
        };
        const person = { surface: 'ui', authority: 'present_user', serverId: 'home-profile', serverIdentityId: 'srv_design_home' } as const;
        const accept = { decision: 'accept', proposalRef, expectedRevision: revision } as const;
        expect(await executeCanvasEditDecisionV1(accept, { ...person, surface: 'agent', authority: 'account_automation',
            actionCaller: { kind: 'session', sessionId: 'design-side-chat', starterDepth: 0, turnDepth: 0 } }, ports))
            .toMatchObject({ ok: false, errorCode: 'doc_edit_proposal_present_person_required' });
        const action = manifest.contributes.actions.find(candidate => candidate.id === DESIGN_ACTION_IDS.proposalsDecide)!;
        const authorize = createPluginActionPresentUserGate({
            resolve: () => ({ status: 'resolved', action, policy: {
                ...action, qualifiedId: `${DESIGN_PLUGIN_ID}/actions/${action.id}`, occurrenceId: 'design-test',
                authorization: {
                    generation: { targetGeneration: '1', desiredGeneration: '1', appliedGeneration: '1' },
                    resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [],
                },
            } }),
            requestCurrentIntent: async () => ({ status: 'deferred', artifactId: 'unexpected-approval' }),
        });
        type Binding = NonNullable<Parameters<typeof executeCanvasEditDecisionV1>[1]['externalActionExecutionAuthorization']>['binding'];
        const cliContext = (origin: Partial<Binding> = {}) => {
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
                serverIdentityId: 'srv_design_home', accountId: 'reviewer', custodianAccountId: 'reviewer',
                authentication: { kind: 'account', tokenEpoch: 0 }, installationId: 'installation',
                machineId: 'machine', actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'request',
                requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'machine' }, ...origin,
            } });
            return { ...person, surface: 'cli' as const, authority: readExternalActionBindingAuthority(authorization.binding),
                actionCaller: { kind: 'host' as const }, externalActionExecutionAuthorization: authorization };
        };
        const cli = cliContext();
        const command = { surface: 'cli', invocationSurface: 'cli', invocationAuthority: cli.authority, input: accept } as const;
        for (const context of [cliContext({ sessionActionOrigin: { v: 1,
            caller: { kind: 'session', sessionId: 'design-side-chat', starterDepth: 0, turnDepth: 1 },
            sourceTurnId: 'turn', callerPermissionMode: 'default', requestId: 'request' },
            sessionActionSource: { machineId: 'source-machine', installationId: 'source-installation' } }),
        cliContext({ workflowActionOrigin: { runId: 'run', requestId: 'request' } }),
        cliContext({ authentication: { kind: 'terminal', tokenEpoch: 0 } })]) {
            expect(await authorize.admit({ ...command, invocationAuthority: context.authority }))
                .toMatchObject({ status: 'unavailable', code: 'present_user_required' });
            expect(await executeCanvasEditDecisionV1(accept, context, ports))
                .toMatchObject({ ok: false, errorCode: 'doc_edit_proposal_present_person_required' });
        }
        expect(current).toEqual(stored);
        expect(await authorize.admit(command)).toMatchObject({ status: 'admitted' });
        expect(await executeCanvasEditDecisionV1({ ...accept, proposalRef: {
            ...proposalRef, discussion: { ...proposalRef.discussion, serverId: 'srv_other_home' },
        } }, person, ports)).toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
        expect(await executeCanvasEditDecisionV1({ decision: 'decline', proposalRef: { ...profileRef, messageId: 'other-review' } }, cli, ports))
            .toMatchObject({ docEditProposalDispositionV1: { state: 'declined' } });
        expect(current).toEqual(stored);
        expect(await executeCanvasEditDecisionV1(accept, cli, ports))
            .toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
        expect(JSON.parse(decodeDesignPackageV1(current).snapshot)).toEqual({ ...work, frames: { ...work.frames, desktop: {
            ...work.frames.desktop, frameRevision: 4, styles: { width: '320px' },
            layerTree: { roots: ['label'], nodes: { label: { kind: 'text', text: 'Reviewed heading' } } },
        } } });
    });

    it('edits an imported frame atomically and restores its content at a new revision', () => {
        const tree = importDesignHtml('<div class="card"><p>Hello</p></div>');
        const text = Object.entries(tree.nodes).find(([, node]) => node.kind === 'text')?.[0];
        if (!text) throw new Error('Expected the imported text layer');
        const base = DesignWorkV1Schema.parse({
            v: 1, kind: 'design_work.v1', roots: ['screen'],
            nodes: { screen: { kind: 'screen', title: 'Screen', children: ['desktop'] },
                desktop: { kind: 'frame', title: 'Desktop', children: [] } },
            frames: { desktop: { frameId: 'desktop', frameRevision: 1, layerTree: tree, stylesheet: '.card { display: flex }', styles: {} } },
            viewports: [], themeModes: [], assets: [],
        });
        expect(() => editLayers(base.frames.desktop!, [
            { op: 'set_text', nodeId: text, text: 'Broken' },
            { op: 'move', nodeId: text, parentId: text },
        ], 2)).toThrow();
        expect(base.frames.desktop!.layerTree.nodes[text]).toMatchObject({ text: 'Hello' });
        const edited = editLayers(base.frames.desktop!, [{ op: 'set_text', nodeId: text, text: 'Saved' }], 2);
        expect(generateDesignCode(edited.frame, 'react-tailwind')).toContain('className={"card flex"}');
        expect(generateDesignCode(edited.frame, 'react-tailwind')).toContain('Saved');
        const undone = editLayers(edited.frame, edited.inverse, 3).frame;
        expect(undone.layerTree.nodes[text]).toMatchObject({ text: 'Hello' });
        const restored = restoreDesignWork({ ...base, frames: { desktop: edited.frame } }, base, 3);
        expect(restored.frames.desktop).toMatchObject({ frameRevision: 3, layerTree: tree });
    });

    it('keeps linked viewport rules and drops executable or external markup and CSS', () => {
        const tree = importDesignHtml('<img src="https://example.test/a" onerror="run()" style="background: url(https://example.test/b); width: 48px"><script>run()</script>');
        expect(Object.values(tree.nodes)).toEqual([
            { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: { width: '48px' } },
        ]);
        const frame = DesignFrameV1Schema.parse({
            frameId: 'viewport', frameRevision: 1, layerTree: tree, styles: {},
            stylesheet: '@import "https://example.test/a"; @container (width < 400px) { img { width: 24px; --external: red } }',
        });
        expect(frame.stylesheet).toContain('@container (width < 400px)');
        expect(frame.stylesheet).not.toMatch(/https:|--external/u);
        expect(generateDesignCode(frame, 'react-inline')).toContain('"width":"48px"');
        expect(DesignFrameV1Schema.safeParse({ ...frame, stylesheet: 'img {' }).success).toBe(false);
    });

    it('resolves Work, Project and Account breakpoints in order', () => {
        expect(resolveDesignBreakpoints([800], [900], [1000])).toEqual([800]);
        expect(resolveDesignBreakpoints(undefined, [900], [1000])).toEqual([900]);
        expect(resolveDesignBreakpoints(undefined, undefined, [1000])).toEqual([1000]);
        expect(resolveDesignBreakpoints()).toEqual([1440, 390]);
    });
});

export function testDesignActionsOnFreshHome(fixture: {
    start(): Promise<{
        serverId: string;
        projectKey: string;
        call(action: string, input: import('@happier-dev/plugin-sdk').JsonValue): Promise<unknown>;
        createProject(breakpoints: number[]): Promise<string>;
        checkGuide(): Promise<void>;
    }>;
}) {
    it('saves disjoint edits independently, rejects a frame collision and restores the private snapshot', async () => {
        const { DESIGN_ACTION_IDS: ids } = await import('./designActionIds.js');
        const { serverId, projectKey, call, createProject, checkGuide } = await fixture.start();
        const work = DesignWorkV1Schema.parse({
            v: 1, kind: 'design_work.v1', roots: ['screen'],
            nodes: {
                screen: { kind: 'screen', title: 'Screen', children: ['variant'] },
                variant: { kind: 'variant', title: 'Variant', children: ['state'] },
                state: { kind: 'state', title: 'State', children: ['desktop', 'mobile'] },
                desktop: { kind: 'frame', title: 'Desktop', children: [] },
                mobile: { kind: 'frame', title: 'Mobile', children: [] },
            },
            frames: Object.fromEntries(['desktop', 'mobile'].map(id => [id, {
                frameId: id, frameRevision: 1, stylesheet: '.card { display: flex }', styles: {},
                layerTree: { roots: ['card'], nodes: {
                    card: { kind: 'element', namespace: 'html', tag: 'div', children: ['copy'], attributes: { class: 'card' }, styles: {} },
                    copy: { kind: 'text', text: 'Original' },
                } },
            }])),
            viewports: [], themeModes: [], assets: [],
        });
        expect(await call(ids.list, { projectKey })).toMatchObject({ items: [] });
        const initial = await call(ids.create, { title: 'Pricing', projectKey, work }) as {
            artifactId: string; revision: { headerVersion: number; bodyVersion: number };
        };
        expect(initial).toMatchObject({ artifactId: expect.any(String), revision: { bodyVersion: 1 } });
        const ref = { serverId, artifactId: initial.artifactId };
        expect(await call(ids.list, {})).toMatchObject({ items: [{ artifactId: initial.artifactId, filing: { projectKey } }] });
        expect(await call(ids.read, { ref })).toMatchObject({ breakpoints: [1440, 390] });
        expect(await call(ids.updateSettings, { breakpoints: [1072, 448] })).toMatchObject({ preferences: { breakpoints: [1072, 448] } });
        expect(await call(ids.read, { ref })).toMatchObject({ breakpoints: [1072, 448] });
        const projectSourceId = await createProject([1024, 420]);
        const projectWork = await call(ids.create, { title: 'Project work', projectKey, projectSourceId, work: { ...work, breakpoints: [960, 400] } }) as typeof initial;
        const projectRef = { serverId, artifactId: projectWork.artifactId };
        expect(await call(ids.read, { ref: projectRef })).toMatchObject({ breakpoints: [960, 400] });
        await call(ids.update, { ref: projectRef, expectedRevision: projectWork.revision, breakpoints: null });
        expect(await call(ids.read, { ref: projectRef })).toMatchObject({ breakpoints: [1024, 420] });
        const edit = (frameId: string, text: string) => call(ids.edit, {
            ref, expectedRevision: initial.revision, frameId, expectedFrameRevision: 1,
            mutationId: `${frameId}-${text}`, operations: [{ op: 'set_text', nodeId: 'copy', text }],
        });
        await expect(edit('desktop', 'Desktop updated')).resolves.toMatchObject({ frameRevision: 2, rebased: false, verdict: 'committed' });
        const mobile = await edit('mobile', 'Mobile updated') as typeof initial;
        expect(mobile).toMatchObject({ frameRevision: 3, rebased: true, verdict: 'committed' });
        await expect(edit('desktop', 'Collision')).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(await call(ids.code, { ref, frameId: 'desktop', format: 'react-tailwind' })).toMatchObject({
            code: expect.stringMatching(/className=\{"card flex"\}.*Desktop updated/su),
        });
        await call(ids.restore, { ref, expectedRevision: mobile.revision, bodyVersion: 1 });
        expect(await call(ids.layers, { ref, frameId: 'desktop' })).toMatchObject({
            revision: { bodyVersion: 4 }, frame: { frameRevision: 4, layerTree: { nodes: { copy: { text: 'Original' } } } },
        });
        await checkGuide();
    });
}
