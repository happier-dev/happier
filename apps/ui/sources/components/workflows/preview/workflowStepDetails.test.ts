import { describe, expect, it, vi } from 'vitest';

import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

// The real English words, so the sections read as a guest reads them.
vi.mock('@/text', async () => await import('@/components/artifacts/publicViewerText'));

import { BUILT_IN_ROLE_IDS_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { projectWorkflowPreview, summarizeWorkflowPreview, type WorkflowStepDetailSection } from './workflowStepDetails';

const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: [{ name: 'version', valueType: 'string', required: true }],
    defaults: { agentTarget: claude, executionTarget: { kind: 'session' } },
    blocks: [
        {
            kind: 'step', id: 'draft', name: 'Draft the notes',
            document: { text: 'Write notes for [Version](happier-ref:workflowInput:0) today.', references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '[Version](happier-ref:workflowInput:0)' }], attachments: [] },
            input: [{ kind: 'input', name: 'version' }],
            execution: {
                environmentVariables: { DEPLOY_TOKEN: 'super-secret-value' },
                allowedTools: ['Read', 'Edit'], unlistedTools: 'deny', permissionMode: 'read-only',
                modelSelection: { v: 2, updatedAt: 0, ref: { source: 'native', agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'opus' } },
                sessionConfigOptionOverrides: { v: 1, updatedAt: 0, overrides: { reasoning_effort: { value: 'high', updatedAt: 0 } } },
            },
            result: { kind: 'json', schema: { type: 'object', properties: { ready: { type: 'boolean' } }, required: ['ready'], additionalProperties: false } },
            retry: { maxAttempts: 3 }, onFailure: { then: 'continue', steps: [{ kind: 'finish', id: 'stop' }] },
        },
        {
            kind: 'if', id: 'gate',
            when: { kind: 'compare', left: { kind: 'result', producer: { blockId: 'draft', scope: { kind: 'current' } }, path: ['ready'] }, operator: 'eq', right: { kind: 'literal', value: true } },
            then: [{
                kind: 'wait', id: 'approve', name: 'Approve the notes',
                document: { text: 'Ship these notes?', references: [], attachments: [] },
                choices: [{ id: 'yes', label: 'Ship' }, { id: 'no', label: 'Change', requireNote: true }],
            }],
            otherwise: [],
        },
        { kind: 'action', id: 'post', actionId: 'artifact.create', input: { title: { kind: 'literal', value: 'Notes' } } },
    ],
});

const preview = projectWorkflowPreview(definition);
const details = (blockId: string) => preview.details.get(blockId)!;
const section = (blockId: string, id: WorkflowStepDetailSection['id']) => details(blockId).sections.find((entry) => entry.id === id);

describe('projectWorkflowPreview', () => {
    it('walks the steps in the order they run and numbers them', () => {
        expect(preview.steps).toEqual(['draft', 'stop', 'gate', 'approve', 'post']);
        expect(details('post')).toMatchObject({ ordinal: 4, count: 4, title: expect.any(String) });
        expect(details('gate').ordinal).toBeNull();
    });

    it('tells an unnamed step apart by what it asks for, as its card does', () => {
        const say = (id: string, text: string) => ({ kind: 'step', id, document: { text, references: [], attachments: [] }, input: [] });
        const { details: steps } = projectWorkflowPreview(WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {},
            blocks: [say('notes', 'Write the notes'), say('publish', 'Publish the release')] }));
        expect([...steps.values()].map(step => step.title)).toEqual(['Write the notes', 'Publish the release']);
    });

    it('says who runs an agent step and with what', () => {
        expect(section('draft', 'runs')?.rows).toEqual([
            { label: 'Agent', value: 'Claude' },
            { label: 'Model', value: 'opus' },
            { label: 'Effort', value: 'High' },
            { label: 'Tools', value: 'Read, Edit', note: 'Others: not allowed' },
            { label: 'Permissions', value: 'Read-only' },
            { label: 'Runs in', value: 'A session' },
        ]);
    });

    it('names every built-in role in words the public page carries', () => {
        const { details: steps } = projectWorkflowPreview(WorkflowDefinitionV1Schema.parse({
            version: 1, inputs: [], defaults: {},
            // Last, a role of the author's own: a visitor reads that it is a role, never its id.
            blocks: [...BUILT_IN_ROLE_IDS_V1, 'f61f01a0-e8b7-4197-9ce1-98c481022e6c'].map(roleId => ({
                kind: 'step', id: roleId, name: roleId, document: { text: 'Go.', references: [], attachments: [] }, input: [],
                execution: { roleId },
            })),
        }));
        expect(steps.get('f61f01a0-e8b7-4197-9ce1-98c481022e6c')?.sections.find(entry => entry.id === 'runs')?.rows?.[0]?.value).toBe('Role');
        const names = BUILT_IN_ROLE_IDS_V1.map(roleId => steps.get(roleId)?.sections.find(entry => entry.id === 'runs')?.rows?.[0]?.value);
        expect(names).toHaveLength(BUILT_IN_ROLE_IDS_V1.length);
        for (const name of names) expect(name).toMatch(/^[A-Z][a-z]+(?: [a-z]+)*$/);
    });

    it('shows the prompt with its references as names and copies it whole', () => {
        const prompt = section('draft', 'prompt')?.text;
        expect(prompt?.parts).toEqual([
            { text: 'Write notes for ' }, { text: 'Workflow input · Version', reference: true }, { text: ' today.' },
        ]);
        expect(prompt?.copy).toBe('Write notes for Workflow input · Version today.');
    });

    it('shows an approval as its question and choices', () => {
        expect(section('approve', 'question')?.text?.copy).toBe('Ship these notes?');
        expect(section('approve', 'choices')).toMatchObject({
            rows: [{ label: 'Ship' }, { label: 'Change', value: 'Needs a note' }], note: 'Anyone who can act on the run can choose.',
        });
        expect(section('approve', 'when')?.rows?.[0]?.label).toContain('If ');
    });

    it('counts a Wait that only its date ends as no approval, and names it for what it is', () => {
        const pause = { kind: 'wait', id: 'pause', dateOnly: true, waitEndsAt: '2035-02-04T09:00:00.000Z', document: { text: 'Show both for a week', references: [], attachments: [] } };
        const timed = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: { agentTarget: claude }, blocks: [pause] });
        expect(projectWorkflowPreview(timed).details.get('pause')?.kindLabel).toBe('Wait until a date');
        expect(summarizeWorkflowPreview(timed).join(' ')).not.toMatch(/approval/);
        expect(summarizeWorkflowPreview(definition).join(' ')).toMatch(/1 approval/);
    });

    it('names the Event a value comes from in the words the public page carries', () => {
        const fromEvent = (pluginId: string, localId: string) => ({ kind: 'trigger_event', event: { pluginId, localId }, path: [] });
        const { details: steps } = projectWorkflowPreview(WorkflowDefinitionV1Schema.parse({
            version: 1, inputs: [], defaults: { agentTarget: claude },
            blocks: [{ kind: 'action', id: 'post', actionId: 'artifact.create', input: {
                title: fromEvent('happier.sentry', 'issue-transition'), body: fromEvent('happier.mcp', 'event-0a1b2c3d4e5f60718293'),
            } }],
        }));
        expect(steps.get('post')?.sections.find(({ id }) => id === 'inputs')?.rows?.map(({ value }) => value)).toEqual(['Issue transition', 'Event']);
    });

    it('says what an Action gets, what a step returns and what happens on failure', () => {
        expect(section('post', 'inputs')?.rows).toEqual([{ label: 'Title', value: 'A fixed value' }]);
        expect(section('draft', 'returns')?.rows).toEqual([{ label: 'Ready', value: 'Yes/No' }]);
        expect(section('draft', 'failure')?.rows).toEqual([
            { label: 'Attempts', value: '3' }, { label: 'Finish', value: '' }, { label: 'Continue', value: '' },
        ]);
    });

    it('resolves a chain of producer labels with work proportional to the Workflow length', () => {
        // Every block read is counted; a reader of N steps must cost N, not N × N.
        const reads = (count: number) => {
            let total = 0;
            const parsed = WorkflowDefinitionV1Schema.parse({
                version: 1, inputs: [], defaults: { agentTarget: claude },
                blocks: [{
                    kind: 'group', id: 'group',
                    body: [{ kind: 'step', id: 'nested', name: 'Nested producer',
                        document: { text: 'Produce', references: [], attachments: [] }, input: [] }],
                }, ...Array.from({ length: count }, (_, index) => ({
                    kind: 'action', id: `s${index}`, actionId: 'artifact.create',
                    input: { title: { kind: 'result', producer: {
                        blockId: index === 0 ? 'nested' : `s${index - 1}`, scope: { kind: 'current' },
                    }, path: ['title'] } },
                }))],
            });
            const counted = { ...parsed, blocks: parsed.blocks.map(block => new Proxy(block, {
                get: (target, key, receiver) => { total += 1; return Reflect.get(target, key, receiver); },
            })) };
            const { details } = projectWorkflowPreview(counted);
            expect(details.get('s0')?.sections.find(({ id }) => id === 'inputs')?.rows?.[0]?.value)
                .toBe('Nested producer · Title');
            return total;
        };
        expect(reads(400) / reads(100)).toBeLessThan(6);
    });

    it('names what the author set without showing their ids, paths, accounts or connections', () => {
        const literal = (value: unknown) => ({ kind: 'literal', value });
        const { steps, details: all } = projectWorkflowPreview(WorkflowDefinitionV1Schema.parse({
            version: 1, inputs: [{ name: 'topic', valueType: 'string', required: true }], defaults: { agentTarget: claude },
            blocks: [
                { kind: 'action', id: 'spawn', actionId: 'session.spawn_new', input: {
                    machineId: literal('private-machine'), cwd: literal('/Users/private-person/work'),
                    sessionIds: { kind: 'list', items: [literal('private-session-a'), literal('private-session-b')] },
                    connectedServices: { kind: 'object', fields: { credentialRef: literal('private-credential'), topic: { kind: 'input', name: 'topic' } } },
                    options: literal({ accountId: 'private-account', port: 4141 }), notify: literal(true), topic: { kind: 'input', name: 'topic' },
                    output: { kind: 'text', input: [{ kind: 'input', name: 'topic' }], document: { text: '/private-disk/[Topic](happier-ref:workflowInput:0)',
                        references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '[Topic](happier-ref:workflowInput:0)' }] } },
                } },
                { kind: 'step', id: 'write', document: { text: 'Write it', references: [], attachments: [] }, input: [], execution: {
                    allowedTools: ['Read(/Users/private-person/**)', 'Read(/private-srv/**)', 'Grep'],
                    modelSelection: { v: 2, updatedAt: 0, ref: {
                        source: 'account_provider_connection', agentTargetKey: 'agent:happier.agent.claude/claude',
                        providerConnectionId: 'private-connection', modelId: 'private-deployment',
                    } },
                } },
            ],
        }));
        expect(all.get('spawn')?.sections.find(({ id }) => id === 'inputs')?.rows).toEqual([
            { label: 'Machine Id', value: 'A fixed value' }, { label: 'Working folder', value: 'A fixed value' },
            { label: 'Session Ids', value: 'A fixed value' },
            { label: 'Connected Services', value: 'Credential Ref: A fixed value; Topic: Workflow input · Topic' },
            { label: 'Options', value: 'A fixed value' }, { label: 'Notify', value: 'Yes' }, { label: 'Topic', value: 'Workflow input · Topic' },
            { label: 'Output', value: 'A fixed value, Workflow input · Topic' },
        ]);
        expect(all.get('write')?.sections.find(({ id }) => id === 'runs')?.rows).toEqual([
            { label: 'Agent', value: 'Claude' }, { label: 'Tools', value: 'Read, Grep' },
        ]);
        expect(JSON.stringify(steps.map(id => all.get(id)))).not.toMatch(/private-|4141/);
    });

    it('never shows an environment value or its name', () => {
        const everything = JSON.stringify(preview.steps.map(details));
        expect(everything).not.toContain('super-secret-value');
        expect(everything).not.toContain('DEPLOY_TOKEN');
    });
});
