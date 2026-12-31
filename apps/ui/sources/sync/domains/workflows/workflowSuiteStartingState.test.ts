import { describe, expect, it } from 'vitest';
import { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { findWorkflowBlock, walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowActionFieldBindingV1, WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } from './workflowAuthoring';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from './workflowEditorDraft';
import {
    addSuiteMomentStep,
    addSuiteTest,
    moveSuiteMomentStep,
    moveSuiteTest,
    readSuiteStartingState,
    removeSuiteMomentStep,
    removeSuiteTest,
    setSuiteOutsideServices,
    prepareSuiteAnswerRecording,
    applySuiteRecordedAnswers,
    readSuiteAnswerRecording,
    setSuiteSignIn,
    setSuiteTestData,
    trySetSuiteTestData,
    trySetSuiteOutsideServices,
    type SuiteOutsideService,
    type SuiteOutsideServices,
    type SuiteTestData,
} from './workflowSuiteStartingState';

const literal = (value: Extract<WorkflowActionFieldBindingV1, { kind: 'literal' }>['value']) => ({
    kind: 'literal' as const, value,
});
const workspace = literal({ serverId: 'home', workspaceId: 'shop', machineId: 'runner', rootPath: '/fixture/shop' });
const project = { workspace };

const test: WorkflowBlock = {
    kind: 'workflow', id: 'check-shop', workflowRef: '00000000-0000-4000-8000-000000000001',
    input: {}, onFailure: { then: 'continue' },
};
const unknown: WorkflowBlock = { kind: 'code', id: 'observe', code: 'return null;', input: [] };
const open: WorkflowBlock = {
    kind: 'action', id: 'open-shop', actionId: 'browser.view.open',
    input: {
        kind: literal('openView'), platform: literal('web'), viewId: literal('shop'), browserSessionId: literal('shop-run'),
        commandId: literal('open-shop'), target: literal({ kind: 'externalUrl', targetId: 'shop', url: 'https://shop.example/' }), engineOverride: literal('managed'),
    },
};
const launch: WorkflowBlock = {
    kind: 'action', id: 'shop', actionId: 'localServices.launcher.start', timeoutMs: 2000,
    input: {
        machineId: literal('runner'), workspace, targetId: literal('project-service:shop'),
        declaration: literal({ workspaceRefId: 'shop', selection: { kind: 'manifest', name: 'shop' } }),
    },
};
const setup = (body: readonly WorkflowBlock[]): WorkflowBlock => ({ kind: 'group', purpose: 'setup', id: 'setup', body });
const makeDraft = (id: string, blocks: readonly WorkflowBlock[]): WorkflowEditorDraft => ({
    ...createWorkflowEditorDraft({ draftId: id, name: id, blocks }), purpose: 'suite',
});
const roundTrip = async (draft: WorkflowEditorDraft): Promise<WorkflowEditorDraft> => {
    const validated = validateWorkflowEditorDraft(draft);
    if (!validated.valid || !validated.normalizedDefinition) throw new Error(JSON.stringify(validated.issues));
    const yaml = await serializeWorkflowDocumentYamlV1({
        kind: 'happier.workflow', version: 1, title: draft.name, definition: validated.normalizedDefinition,
    });
    const parsed = await parseWorkflowDocumentYamlIngressV1(yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    return buildWorkflowEditorDraftFromDefinition({ draftId: draft.draftId, name: draft.name, definition: parsed.document.definition });
};

describe('suite Starting state after saving and reopening', () => {
    it('records one service in a changed Run and only saves its published file as answers', async () => {
        const services = [
            { id: 'outside', name: 'Outside', mode: 'answers', recordingFile: 'old.har', origins: ['https://outside.test'] },
            { id: 'other', name: 'Other', mode: 'block', origins: ['https://other.test'] },
        ] satisfies SuiteOutsideServices;
        const suite = setSuiteOutsideServices(makeDraft('suite', [test]), services);
        const record = { file: 'old.har', expectedHash: 'a'.repeat(64) };
        const run = prepareSuiteAnswerRecording(suite, 'outside', record);
        expect(run && readSuiteStartingState(run).services).toEqual([
            { id: 'outside', name: 'Outside', mode: 'passThrough', origins: ['https://outside.test'], record },
            services[1],
        ]);
        expect(readSuiteStartingState(suite).services).toEqual(services);
        expect(run && validateWorkflowEditorDraft(run).valid).toBe(false);
        expect(run && validateWorkflowEditorDraft(run, { allowOutsideServiceRecording: true }).valid).toBe(true);
        expect(readSuiteAnswerRecording('running', { status: 'recording', count: 1 })).toEqual({ status: 'recording', count: 1 });
        const lost = readSuiteAnswerRecording('interrupted', { status: 'recording', count: 1 });
        expect(lost).toEqual({ status: 'unsaved', count: 1, errorCode: 'browser_har_recording_lost' });
        expect(applySuiteRecordedAnswers(suite, lost)).toBe(suite);
        const saved = applySuiteRecordedAnswers(suite, { status: 'saved', serviceId: 'outside', count: 2, file: 'recorded.har' });
        expect(readSuiteStartingState(await roundTrip(saved)).services).toEqual([
            { ...services[0], recordingFile: 'recorded.har' }, services[1],
        ]);
    });

    it('reopens outside-service launch choices after moving the app and clears only those bindings', async () => {
        const draft = makeDraft('outside', [setup([launch]), test]);
        const services = [
            { id: 'payments', name: 'Payments', origins: ['https://payments.example'], mode: 'passThrough',
                launch: { mode: 'test', variable: 'PAYMENTS_KEY', secret: { ref: 'payments-test' } } },
            { id: 'rates', name: 'Rates', origins: ['https://rates.example'], mode: 'passThrough',
                launch: { mode: 'test', variable: 'RATES_KEY', secret: { ref: 'rates-test' } } },
            { id: 'mail', name: 'Mail', origins: ['https://mail.example'], mode: 'block',
                launch: { mode: 'caught', variable: 'SMTP_URL', serviceId: 'inbox' } },
        ] satisfies SuiteOutsideServices;
        expect(trySetSuiteOutsideServices(makeDraft('missing', [test]), services)).toMatchObject({
            kind: 'unavailable', reason: 'missing_app_launch',
        });
        const saved = trySetSuiteOutsideServices(draft, services);
        expect(saved.kind).toBe('updated');
        expect(findWorkflowBlock(saved.draft, launch.id)).toMatchObject({
            input: {
                testSecrets: literal({ v: 1, bindings: { PAYMENTS_KEY: { ref: 'payments-test' }, RATES_KEY: { ref: 'rates-test' } } }),
                testInbox: literal({ variable: 'SMTP_URL', serviceId: 'inbox' }),
            },
        });
        const reopened = await roundTrip(moveSuiteMomentStep(saved.draft, launch.id, 'afterAll'));
        expect(readSuiteStartingState(reopened).services).toEqual(services);
        const live = { ...services[0], launch: undefined };
        const cleared = await roundTrip(setSuiteOutsideServices(reopened, [live]));
        expect(readSuiteStartingState(cleared).services).toEqual([{ id: 'payments', name: 'Payments', origins: ['https://payments.example'], mode: 'passThrough' }]);
        expect(findWorkflowBlock(cleared, launch.id)).toEqual(launch);
    });

    describe('a suite that starts more than its app', () => {
        const start = (id: string): WorkflowBlock => ({ ...launch, id, input: { ...launch.input, targetId: literal(`project-service:${id}`),
            declaration: literal({ workspaceRefId: 'shop', selection: { kind: 'manifest', name: id } }) } });
        const pays = { id: 'payments', name: 'Payments', origins: ['https://payments.example'], mode: 'passThrough',
            launch: { mode: 'test', variable: 'PAYMENTS_KEY', secret: { ref: 'payments-test' } } } satisfies SuiteOutsideService;
        const mail = { id: 'mail', name: 'Mail', origins: ['https://mail.example'], mode: 'block',
            launch: { mode: 'caught', variable: 'SMTP_URL', serviceId: 'project-service:mailbox' } } satisfies SuiteOutsideService;

        it('keeps the Run database, mailbox and application distinct in a saved suite', async () => {
            const local = { kind: 'local', service: { kind: 'manifest', name: 'db' },
                variable: 'DATABASE_URL', scripts: ['migrate', 'seed'] } as const satisfies SuiteTestData;
            const mailbox = start('mailbox');
            const written = trySetSuiteTestData(makeDraft('local-mail', [setup([mailbox, launch]), test]), local, { appStepId: launch.id });
            expect(written.kind).toBe('updated');
            const database = findWorkflowBlock(written.draft, 'create-database-1');
            expect(database).toMatchObject({ input: { runDatabase: literal({ variable: local.variable }) } });

            // The outside-service editor also works while a paired cleanup is being authored.
            const saved = trySetSuiteOutsideServices({ ...written.draft, alwaysAtEnd: [] }, [mail, pays]);
            expect(saved.kind).toBe('updated');
            const reopened = await roundTrip({ ...saved.draft, alwaysAtEnd: written.draft.alwaysAtEnd });
            expect(readSuiteStartingState(reopened)).toMatchObject({ data: local, services: [mail, pays] });
            expect(findWorkflowBlock(reopened, 'create-database-1')).toEqual(database);
            expect(findWorkflowBlock(reopened, 'mailbox')).toEqual(mailbox);
            expect(findWorkflowBlock(reopened, launch.id)).toMatchObject({ input: {
                environmentBindings: expect.anything(),
                outsideServiceVariables: literal({ mail: 'SMTP_URL', payments: 'PAYMENTS_KEY' }),
            } });
        });

        it('gives the app the mailbox that the suite starts beside it', async () => {
            const saved = trySetSuiteOutsideServices(makeDraft('mail', [setup([start('mailbox'), launch]), test]), [mail, pays]);
            expect(saved.kind).toBe('updated');
            expect(findWorkflowBlock(saved.draft, 'mailbox')).toEqual(start('mailbox'));
            expect(readSuiteStartingState(await roundTrip(saved.draft)).services).toEqual([mail, pays]);
        });

        it('asks which step is the app and remembers the answer', async () => {
            const draft = makeDraft('two', [setup([start('worker'), launch]), test]);
            expect(trySetSuiteOutsideServices(draft, [pays])).toMatchObject({ kind: 'unavailable', reason: 'ambiguous_app_launch', appStepIds: ['worker', launch.id], draft });
            const saved = await roundTrip(trySetSuiteOutsideServices(draft, [pays], launch.id).draft);
            expect(findWorkflowBlock(saved, 'worker')).toEqual(start('worker'));
            const changed = { ...pays, launch: { ...pays.launch, secret: { ref: 'other-test' } } };
            expect(readSuiteStartingState(trySetSuiteOutsideServices(saved, [changed]).draft).services).toEqual([changed]);
        });

        it('keeps the choices readable and removable after another service joins', () => {
            const saved = trySetSuiteOutsideServices(makeDraft('later', [setup([launch]), test]), [pays]).draft;
            const joined = addSuiteMomentStep(saved, 'beforeAll', start('worker'), 0);
            expect(readSuiteStartingState(joined).services).toEqual([pays]);
            const cleared = setSuiteOutsideServices(joined, [{ ...pays, launch: undefined }]);
            expect(findWorkflowBlock(cleared, launch.id)).toEqual(launch);
        });

        it('gives a fresh branch to the app that already carries the outside services', () => {
            const branch = { kind: 'branch', link: { environmentId: 'qa', targetLinkId: 'ledger', copy: 'schema' }, scripts: [] } as const satisfies SuiteTestData;
            const draft = makeDraft('branch', [setup([start('mailbox'), launch]), test]);
            expect(trySetSuiteTestData(draft, branch)).toMatchObject({ kind: 'unavailable', reason: 'ambiguous_app_launch' });
            expect(readSuiteStartingState(trySetSuiteTestData(draft, branch, { appStepId: launch.id }).draft).data).toEqual(branch);
            const withMail = trySetSuiteOutsideServices(draft, [mail]).draft;
            const written = trySetSuiteTestData(withMail, branch).draft;
            expect(readSuiteStartingState(written).data).toEqual(branch);
            expect(readSuiteStartingState(written).services).toEqual([mail]);
        });
    });

    it('saves, changes and clears the sign-in for a suite with only saved test calls', async () => {
        const draft = makeDraft('suite', [test]);
        const selected = await roundTrip(setSuiteSignIn(draft, 'shop-accountant'));
        expect(readSuiteStartingState(selected).signedInAs).toBe('shop-accountant');
        expect(selected.blocks).toEqual(draft.blocks);
        const changed = await roundTrip(setSuiteSignIn(selected, 'shop-viewer'));
        expect(readSuiteStartingState(changed).signedInAs).toBe('shop-viewer');
        const cleared = await roundTrip(setSuiteSignIn(changed, null));
        expect(readSuiteStartingState(cleared).signedInAs).toBeNull();
        expect(cleared.defaults).toEqual(draft.defaults);
    });

    it('saves a named script once and then removes only that data choice', async () => {
        const first = makeDraft('first', [setup([unknown]), test]);
        const second = makeDraft('second', [test]);
        await expect(roundTrip(first)).resolves.toMatchObject({ purpose: 'suite' });
        const choice = { kind: 'script', when: 'once', script: 'db:seed' } as const;
        const saved = await roundTrip(setSuiteTestData(first, choice, project));
        expect(readSuiteStartingState(saved).data).toEqual(choice);
        expect(readSuiteStartingState(second).data).toEqual({ kind: 'app' });
        const cleared = await roundTrip(setSuiteTestData(saved, { kind: 'app' }));
        expect(cleared.blocks).toEqual(first.blocks);
        expect(readSuiteStartingState(cleared).moments).toContainEqual({ moment: 'beforeAll', block: unknown });
    });

    it('reopens a project script between test iterations without changing the saved test own Setup', async () => {
        const child = { ...makeDraft(test.workflowRef, [setup([unknown]), { ...unknown, id: 'assert' }]), purpose: 'test' as const };
        const childBefore = await roundTrip(child);
        const row: WorkflowBlock = { kind: 'group', id: 'row', body: [test] };
        const iteration: WorkflowBlock = {
            kind: 'loop', id: 'tests',
            repetition: { kind: 'items', items: literal(['first', 'second']), execution: 'sequential', failurePolicy: 'collect_outcomes' },
            body: [row],
        };
        const script: WorkflowBlock = {
            kind: 'action', id: 'handmade-seed', name: 'Reset fixture', actionId: 'projects.script.run', timeoutMs: 1500,
            input: { workspace, selection: literal({ kind: 'named', name: 'db:seed' }) },
        };
        const suite = await roundTrip(makeDraft('looped', [setup([script, unknown]), iteration]));
        expect(readSuiteStartingState(suite).data).toEqual({ kind: 'script', when: 'once', script: 'db:seed' });
        const choice = { kind: 'script', when: 'each', script: 'db:reset' } as const;
        const reopened = await roundTrip(setSuiteTestData(suite, choice));
        expect(readSuiteStartingState(reopened).data).toEqual(choice);
        expect(findWorkflowBlock(reopened, script.id)).toMatchObject({ name: 'Reset fixture', timeoutMs: 1500 });
        expect(findWorkflowBlock(reopened, 'setup')).toEqual(setup([unknown]));
        expect(findWorkflowBlock(reopened, test.id)).toEqual(test);
        expect(await roundTrip(child)).toEqual(childBefore);
        const cleanup = { ...unknown, id: 'individual-cleanup' };
        const withCleanup = await roundTrip(addSuiteMomentStep(reopened, 'afterEach', cleanup));
        expect(readSuiteStartingState(withCleanup).moments).toContainEqual({ moment: 'afterEach', block: cleanup });
        expect(findWorkflowBlock(withCleanup, row.id)).toMatchObject({ always: [cleanup] });
    });

    it('recognises handwritten prepared answers and updates the same step without dropping its timeout', async () => {
        const services: SuiteOutsideServices = [{
            id: 'map', name: 'Maps', origins: ['https://maps.example'], mode: 'answers',
            answers: [{ method: 'GET', path: '/tile', status: 200, headers: {}, body: { encoding: 'utf8', data: 'tile' } }],
        }];
        const rules: WorkflowBlock = {
            kind: 'action', id: 'handmade', actionId: 'browser.requestRules.set', timeoutMs: 3210,
            input: { browserSessionId: open.input.browserSessionId, rules: literal({ v: 1, services: [...services] }) },
        };
        const source = await roundTrip(makeDraft('browser', [setup([rules, open]), test]));
        expect(readSuiteStartingState(source).services).toEqual(services);
        const blocked: SuiteOutsideServices = [{ id: 'map', name: 'Maps', origins: ['https://maps.example'], mode: 'block' }];
        const reopened = await roundTrip(setSuiteOutsideServices(source, blocked));
        expect(readSuiteStartingState(reopened).services).toEqual(blocked);
        expect(findWorkflowBlock(reopened, rules.id)).toMatchObject({ timeoutMs: 3210 });
        const updatedRules = findWorkflowBlock(reopened, rules.id);
        expect(updatedRules?.kind === 'action' && updatedRules.input).not.toHaveProperty('browserSessionId');
        const signedIn = await roundTrip(setSuiteSignIn(reopened, 'shop-accountant'));
        expect(readSuiteStartingState(signedIn).signedInAs).toBe('shop-accountant');
        const cleared = await roundTrip(setSuiteSignIn(setSuiteOutsideServices(signedIn, []), null));
        expect(readSuiteStartingState(cleared)).toMatchObject({ services: [], signedInAs: null });
        expect(findWorkflowBlock(cleared, open.id)).toEqual(open);
    });

    it('writes one rules step for the implicit Workflow Browser and preserves the open action', async () => {
        const { browserSessionId: _browserSessionId, ...input } = open.input;
        const implicitOpen = { ...open, input };
        const before = makeDraft('implicit-browser', [setup([implicitOpen]), test]);
        const services: SuiteOutsideServices = [
            { id: 'assets', name: 'Assets', origins: ['https://assets.example'], mode: 'passThrough' },
            { id: 'maps', name: 'Maps', origins: ['https://maps.example'], mode: 'block' },
        ];
        const reopened = await roundTrip(setSuiteOutsideServices(before, services));
        expect(readSuiteStartingState(reopened).services).toEqual(services);
        const rules = walkWorkflowBlocks(reopened.blocks)
            .filter(block => block.kind === 'action' && block.actionId === 'browser.requestRules.set');
        expect(rules).toHaveLength(1);
        expect(rules[0]).toMatchObject({ input: { rules: literal({ v: 1, services: [...services] }) } });
        expect(findWorkflowBlock(reopened, open.id)).toEqual(implicitOpen);
    });

    it('reopens and updates an authored schema-only branch, then removes its paired steps and launch binding', async () => {
        const original = makeDraft('branch', [setup([unknown, launch]), test]);
        const branch: SuiteTestData = {
            kind: 'branch', link: { environmentId: 'qa', targetLinkId: 'db', copy: 'schema' }, scripts: ['db:migrate'],
        };
        const result = (blockId: string, ...path: string[]): Extract<WorkflowActionFieldBindingV1, { kind: 'result' }> => ({
            kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path,
        });
        const link = { environmentId: literal('qa'), targetLinkId: literal('db') };
        const create: WorkflowBlock = {
            kind: 'action', id: 'create-db', name: 'Create a database for this run',
            actionId: 'happier.deploy.neon/actions/branches-create', timeoutMs: 2000, input: link,
        };
        const environmentBindings = result(create.id, 'environmentBindings');
        const seed: WorkflowBlock = {
            kind: 'action', id: 'migrate', actionId: 'projects.script.run', timeoutMs: 2500,
            input: { workspace, selection: literal({ kind: 'named', name: 'db:migrate' }), environmentBindings },
        };
        const correlation = result('setup', create.id, 'correlation');
        const cleanup: WorkflowBlock = {
            kind: 'action', id: 'remove-db', name: "Remove the run's database",
            actionId: 'happier.deploy.neon/actions/branches-delete',
            onlyWhen: { kind: 'exists', value: correlation },
            input: { ...link, correlation, branchId: result('setup', create.id, 'branchId') },
        };
        const saved = await roundTrip({
            ...original,
            blocks: [setup([unknown, create, seed, { ...launch, input: { ...launch.input, environmentBindings } }]), test],
            alwaysAtEnd: [cleanup],
        });
        expect(readSuiteStartingState(saved)).toMatchObject({ data: branch, moments: [{ moment: 'beforeAll', block: unknown }, { moment: 'beforeAll', block: { id: launch.id }, held: true }] });
        const copy: SuiteTestData = { ...branch, link: { ...branch.link, copy: 'data' }, scripts: ['db:scrub', 'db:seed'] };
        const replaced = await roundTrip(setSuiteTestData(saved, copy));
        expect(readSuiteStartingState(replaced).data).toEqual(copy);
        expect(findWorkflowBlock(replaced, seed.id)).toMatchObject({ timeoutMs: 2500 });
        expect(findWorkflowBlock(replaced, cleanup.id)).toEqual(cleanup);
        const cleared = await roundTrip(setSuiteTestData(replaced, { kind: 'app' }));
        expect(cleared.blocks).toEqual(original.blocks);
        expect(walkWorkflowBlocks(cleared.alwaysAtEnd ?? [])).toEqual([]);
    });

    it('reopens the saved local database selection and pairs the exact create step', async () => {
        const original = makeDraft('local-database', [setup([unknown, launch]), test]);
        const choice = { kind: 'local', service: { kind: 'manifest', name: 'db' },
            variable: 'DATABASE_URL', scripts: ['db:migrate', 'db:seed'] } as const;
        const saved = await roundTrip(setSuiteTestData(original, choice));
        expect(readSuiteStartingState(saved).data).toEqual(choice);
        const authoredSetup = saved.blocks[0];
        if (authoredSetup?.kind !== 'group') throw new Error('Expected suite Setup');
        const [, create, migrate, seed, app] = authoredSetup.body;
        if (create?.kind !== 'action') throw new Error('Expected database creation');
        const reference = (blockId: string, ...path: string[]) => ({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path });
        const environmentBindings = reference(create.id, 'environmentBindings');
        expect(create).toMatchObject({ actionId: 'localServices.launcher.start', input: {
            workspace, declaration: literal({ workspaceRefId: 'shop', selection: choice.service }), runDatabase: literal({ variable: choice.variable }),
        } });
        expect(migrate).toMatchObject({ input: { selection: literal({ kind: 'named', name: 'db:migrate' }), environmentBindings } });
        expect(seed).toMatchObject({ input: { selection: literal({ kind: 'named', name: 'db:seed' }), environmentBindings } });
        expect(app).toEqual({ ...launch, input: { ...launch.input, environmentBindings } });
        expect(saved.alwaysAtEnd).toMatchObject([{ actionId: 'localServices.actions.stopManaged',
            input: { correlation: reference(authoredSetup.id, create.id, 'correlation') } }]);
        const cleared = await roundTrip(setSuiteTestData(saved, { kind: 'app' }));
        expect(cleared.blocks).toEqual(original.blocks);
        expect(cleared.alwaysAtEnd ?? []).toEqual([]);
    });

    it('writes and clears the short branch pair and refuses an address-only suite', async () => {
        const original = makeDraft('new-branch', [setup([unknown, launch]), test]);
        const originalWithScript = setSuiteTestData(original, { kind: 'script', when: 'once', script: 'old' });
        const choice = { kind: 'branch', link: { environmentId: 'staging', targetLinkId: 'postgres', copy: 'schema' }, scripts: ['seed', 'load'] } as const;
        const saved = await roundTrip(setSuiteTestData(originalWithScript, choice));
        expect(readSuiteStartingState(saved).data).toEqual(choice);
        const authoredSetup = saved.blocks[0];
        if (authoredSetup?.kind !== 'group') throw new Error('Expected suite Setup');
        const [, create, seed, load, app] = authoredSetup.body;
        if (create?.kind !== 'action') throw new Error('Expected database creation');
        expect(create).toMatchObject({ actionId: 'happier.deploy.neon/actions/branches-create', name: 'Create a database for this run' });
        expect(create.input).toEqual({
            v: literal(1), environmentId: literal('staging'), targetLinkId: literal('postgres'), initialization: literal('parent-schema'),
        });
        const output = (blockId: string, ...path: string[]) => ({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path });
        const environmentBindings = output(create.id, 'environmentBindings');
        expect(seed).toMatchObject({ input: { selection: literal({ kind: 'named', name: 'seed' }), environmentBindings } });
        expect(load).toMatchObject({ input: { selection: literal({ kind: 'named', name: 'load' }), environmentBindings } });
        expect(app).toEqual({ ...launch, input: { ...launch.input, environmentBindings } });
        const correlation = output(authoredSetup.id, create.id, 'correlation');
        expect(saved.alwaysAtEnd).toMatchObject([{
            actionId: 'happier.deploy.neon/actions/branches-delete',
            name: "Remove the run's database",
            onlyWhen: { kind: 'exists', value: correlation },
            input: { v: literal(1), correlation },
        }]);
        const data = await roundTrip(setSuiteTestData(saved, { ...choice, link: { ...choice.link, targetLinkId: 'other', copy: 'data' }, scripts: ['load'] }));
        expect(findWorkflowBlock(data, create.id)).toMatchObject({ input: { targetLinkId: literal('other'), initialization: literal('parent-data') } });
        const cleared = await roundTrip(setSuiteTestData(data, { kind: 'app' }));
        expect(cleared.blocks).toEqual(original.blocks);
        expect(cleared.alwaysAtEnd ?? []).toEqual([]);
        const addressOnly = makeDraft('already-running', [test]);
        expect(trySetSuiteTestData(addressOnly, choice)).toEqual({ kind: 'unavailable', reason: 'missing_app_launch', draft: addressOnly });
        expect(setSuiteTestData(addressOnly, choice)).toBe(addressOnly);
    });

    it('keeps the app of a branch in sight and in place until the branch is taken away', async () => {
        const choice = { kind: 'branch', link: { environmentId: 'staging', targetLinkId: 'postgres', copy: 'schema' }, scripts: ['seed'] } as const;
        const appStep = (draft: WorkflowEditorDraft) => readSuiteStartingState(draft).moments.find(({ block }) => block.id === launch.id);
        const saved = await roundTrip(setSuiteTestData(makeDraft('held-app', [setup([launch, unknown]), test]), choice));
        expect(appStep(saved)).toMatchObject({ moment: 'beforeAll', held: true });
        expect(moveSuiteMomentStep(saved, launch.id, 'afterAll')).toBe(saved);
        expect(removeSuiteMomentStep(saved, launch.id)).toBe(saved);
        const own = await roundTrip(setSuiteTestData(saved, { kind: 'app' }));
        expect(appStep(own)).toEqual({ moment: 'beforeAll', block: launch });
        expect(readSuiteStartingState(moveSuiteMomentStep(own, launch.id, 'afterAll')).moments).toContainEqual({ moment: 'afterAll', block: launch });
        expect(appStep(removeSuiteMomentStep(own, launch.id))).toBeUndefined();
    });

    it.each([
        ['the app as it is', { kind: 'app' }],
        ['a project script', { kind: 'script', when: 'once', script: 'seed' }],
    ] as const)('keeps a script before each test in sight beside a branch, also after a change to %s', async (_name, next) => {
        const branch = { kind: 'branch', link: { environmentId: 'staging', targetLinkId: 'postgres', copy: 'schema' }, scripts: ['fill'] } as const;
        const script: WorkflowBlock = {
            kind: 'action', id: 'clear-uploads', actionId: 'projects.script.run',
            input: { workspace, selection: literal({ kind: 'named', name: 'uploads:clear' }) },
        };
        const withBranch = setSuiteTestData(makeDraft('branch-and-script', [setup([launch]), test]), branch);
        const saved = await roundTrip(addSuiteMomentStep(withBranch, 'beforeEach', script));
        const state = readSuiteStartingState(saved);
        expect(state.data).toEqual(branch);
        expect(state.moments.filter(({ moment }) => moment === 'beforeEach')).toMatchObject([{ block: { input: script.input } }]);
        const changed = await roundTrip(setSuiteTestData(saved, next, project));
        const names = [...walkWorkflowBlocks(changed.blocks)].flatMap(block => block.kind === 'action' && block.input.selection?.kind === 'literal' ? [block.input.selection.value] : []);
        expect(names).toContainEqual({ kind: 'named', name: 'uploads:clear' });
        expect(names).not.toContainEqual({ kind: 'named', name: 'fill' });
    });

    it.each(['once', 'each'] as const)('counts a move by the steps a person sees, not the data step before them (%s)', async when => {
        const steps = ['a', 'b', 'c'].map(id => ({ ...unknown, id }));
        const moment = when === 'once' ? 'beforeAll' : 'beforeEach';
        const added = steps.reduce((next, step) => addSuiteMomentStep(next, moment, step), makeDraft('order', [test]));
        const draft = await roundTrip(setSuiteTestData(added, { kind: 'script', when, script: 'seed' }, project));
        const order = (next: WorkflowEditorDraft) => readSuiteStartingState(next).moments.filter(step => step.moment === moment).map(({ block }) => block.id).join('');
        expect(order(draft)).toBe('abc');
        expect(order(moveSuiteMomentStep(draft, 'a', moment, 2))).toBe('bac');
        expect(order(moveSuiteMomentStep(draft, 'b', moment, 3))).toBe('acb');
        expect(order(moveSuiteMomentStep(draft, 'c', moment, 1))).toBe('acb');
        expect(order(moveSuiteMomentStep(draft, 'b', moment, 0))).toBe('bac');
    });

    it('can attach the branch to a root app while preserving its fields and suite teardown', async () => {
        const teardown = { ...unknown, id: 'release-app' };
        const before = { ...makeDraft('root-app', [launch, test]), alwaysAtEnd: [teardown] };
        const choice = { kind: 'branch', link: { environmentId: 'staging', targetLinkId: 'postgres', copy: 'schema' }, scripts: [] } as const;
        const saved = await roundTrip(setSuiteTestData(before, choice));
        expect(readSuiteStartingState(saved).data).toEqual(choice);
        expect(findWorkflowBlock(saved, launch.id)).toMatchObject({ timeoutMs: launch.timeoutMs, input: launch.input });
        expect(saved.alwaysAtEnd).toMatchObject([teardown, { actionId: 'happier.deploy.neon/actions/branches-delete' }]);
        const usesApp = { ...test, input: { app: { kind: 'result' as const, producer: { blockId: launch.id, scope: { kind: 'current' as const } }, path: [] } } };
        const used = await roundTrip(makeDraft('root-app-result', [launch, usesApp]));
        expect(trySetSuiteTestData(used, choice)).toEqual({ kind: 'unavailable', reason: 'unsupported_data_layout', draft: used });
    });

    it('writes one Setup rule for all called test Workflows with no suite Browser', async () => {
        const second = { ...test, id: 'check-cart', workflowRef: '00000000-0000-4000-8000-000000000002' };
        const before = makeDraft('called-browsers', [test, second]);
        const services: SuiteOutsideServices = [{ id: 'maps', name: 'Maps', origins: ['https://maps.example'], mode: 'block' }];
        const saved = await roundTrip(setSuiteOutsideServices(before, services));
        expect(saved.blocks).toMatchObject([{ kind: 'group', purpose: 'setup', body: [{
            actionId: 'browser.requestRules.set', input: { rules: literal({ v: 1, services: [...services] }) },
        }] }, test, second]);
        const group = saved.blocks[0];
        expect(group?.kind === 'group' && group.body[0]?.kind === 'action' && group.body[0].input).not.toHaveProperty('browserSessionId');
        expect(readSuiteStartingState(saved).services).toEqual(services);
    });

    it('retains the original test leaves through per-test setup, cleanup and test edits', async () => {
        const second = { ...test, id: 'check-cart', workflowRef: '00000000-0000-4000-8000-000000000002' };
        const third = { ...test, id: 'check-out', workflowRef: '00000000-0000-4000-8000-000000000003' };
        const before = makeDraft('flat', [test, second]);
        const cleanup = { ...unknown, id: 'after-case' };
        const afterOnly = await roundTrip(addSuiteMomentStep(before, 'afterEach', cleanup));
        expect(afterOnly.blocks[0]).toMatchObject({ body: [test], always: [cleanup] });
        const saved = await roundTrip(addSuiteMomentStep(afterOnly, 'beforeEach', unknown));
        for (const [index, leaf] of [test, second].entries()) {
            expect(saved.blocks[index]).toMatchObject({
                kind: 'group', body: [{ kind: 'group', purpose: 'setup', body: [{ code: unknown.code }] }, leaf],
                always: [{ code: cleanup.code }],
            });
        }
        expect(readSuiteStartingState(saved).moments.map(({ moment }) => moment)).toEqual(['beforeEach', 'afterEach']);
        const added = await roundTrip(addSuiteTest(saved, third, 1));
        expect(added.blocks[1]).toMatchObject({ body: [{ purpose: 'setup', body: [{ code: unknown.code }] }, third], always: [{ code: cleanup.code }] });
        const moved = await roundTrip(moveSuiteTest(added, test.id, 2));
        expect(moved.blocks.map(block => block.id)).toEqual([added.blocks[1]?.id, added.blocks[2]?.id, added.blocks[0]?.id]);
        const removed = await roundTrip(removeSuiteTest(moved, third.id));
        const firstMoment = readSuiteStartingState(removed).moments.find(({ moment }) => moment === 'beforeEach')!;
        const afterMoment = readSuiteStartingState(removed).moments.find(({ moment }) => moment === 'afterEach')!;
        const withMovedMoment = await roundTrip(moveSuiteMomentStep(removed, firstMoment.block.id, 'afterEach', 0));
        expect(withMovedMoment.blocks[0]).toMatchObject({ body: [second] });
        expect(readSuiteStartingState(withMovedMoment).moments.map(({ moment }) => moment)).toEqual(['afterEach', 'afterEach']);
        expect(readSuiteStartingState(withMovedMoment).stepIds.has(afterMoment.block.id)).toBe(true);
        const first = readSuiteStartingState(withMovedMoment).moments[0]!;
        const withOne = removeSuiteMomentStep(withMovedMoment, first.block.id);
        const remaining = readSuiteStartingState(withOne).moments[0]!;
        const flat = await roundTrip(removeSuiteMomentStep(withOne, remaining.block.id));
        expect(flat.blocks).toEqual([second, test]);
    });

    describe('steps only one of three tests has', () => {
        const cart = { ...test, id: 'check-cart', workflowRef: '00000000-0000-4000-8000-000000000002' };
        const checkout = { ...test, id: 'check-out', workflowRef: '00000000-0000-4000-8000-000000000003' };
        const step = (id: string) => ({ ...unknown, id });
        const frame = (leaf: WorkflowBlock, id: string, before: readonly WorkflowBlock[], after: readonly WorkflowBlock[]): WorkflowBlock => ({
            kind: 'group', id, body: [{ ...setup(before), id: `${id}-setup` }, leaf], always: after,
        });
        const listed = (draft: WorkflowEditorDraft) => readSuiteStartingState(draft).moments.map(({ moment, block, test: own }) => [moment, block.id, own?.id]);

        it('names the test they belong to, and takes out only that step', async () => {
            const saved = await roundTrip(makeDraft('one-of-three', [test, frame(cart, 'cart', [step('a'), step('b')], [step('c')]), checkout]));
            expect(listed(saved)).toEqual([['beforeEach', 'a', cart.id], ['beforeEach', 'b', cart.id], ['afterEach', 'c', cart.id]]);
            expect(readSuiteStartingState(saved).availableMoments).toEqual(['beforeAll', 'afterAll']);
            const down = await roundTrip(moveSuiteMomentStep(saved, 'a', 'beforeEach', 2));
            expect(listed(down).map(([, id]) => id)).toEqual(['b', 'a', 'c']);
            const flat = await roundTrip(['a', 'b', 'c'].reduce(removeSuiteMomentStep, down));
            expect(flat.blocks).toEqual([test, cart, checkout]);
        });

        it('moves and takes out a step in its own test when several have different ones', async () => {
            const saved = await roundTrip(makeDraft('differ', [frame(test, 'shop', [step('x')], []), frame(cart, 'cart', [step('a'), step('b')], [step('c')]), checkout]));
            expect(listed(saved).map(([, id, own]) => [id, own])).toEqual([['x', test.id], ['a', cart.id], ['b', cart.id], ['c', cart.id]]);
            const up = await roundTrip(moveSuiteMomentStep(saved, 'b', 'beforeEach', 0));
            expect(listed(up).map(([, id]) => id)).toEqual(['x', 'b', 'a', 'c']);
            expect(listed(await roundTrip(removeSuiteMomentStep(up, 'b'))).map(([, id]) => id)).toEqual(['x', 'a', 'c']);
        });

        it('leaves another test alone when both have the same step beside a repeated one', async () => {
            const repeated: WorkflowBlock = { kind: 'loop', id: 'loop', repetition: { kind: 'items', items: literal(['desktop']), execution: 'sequential', failurePolicy: 'collect_outcomes' }, body: [checkout] };
            const saved = await roundTrip(makeDraft('beside-loop', [frame(test, 'shop', [step('a')], []), frame(cart, 'cart', [step('b')], []), repeated]));
            expect(listed(saved)).toEqual([['beforeEach', 'a', test.id], ['beforeEach', 'b', cart.id]]);
            expect(listed(await roundTrip(removeSuiteMomentStep(saved, 'a')))).toEqual([['beforeEach', 'b', cart.id]]);
        });
    });

    it('assigns the wrapped Setup, authored moments and their descendants to Starting state, leaving only test rows', async () => {
        const second = { ...test, id: 'check-cart', workflowRef: '00000000-0000-4000-8000-000000000002' };
        const before = makeDraft('split', [setup([unknown]), test, second, {
            kind: 'group', id: 'authored-after', body: [{ ...unknown, id: 'authored-after-child' }],
        }]);
        const withCleanup = addSuiteMomentStep(before, 'beforeEach', { ...unknown, id: 'before-case' });
        const saved = await roundTrip(setSuiteSignIn({
            ...withCleanup, blocks: [setup([unknown, open]), ...withCleanup.blocks.slice(1)],
        }, 'account'));
        const { moments, stepIds, signedInAs } = readSuiteStartingState(saved);
        expect(signedInAs).toBe('account');
        expect(moments.map(({ block }) => block.id)).toEqual([unknown.id, 'before-case', 'authored-after']);
        const blocks = walkWorkflowBlocks(saved.blocks);
        expect(blocks.filter(block => !stepIds.has(block.id)).map(block => block.id)).toEqual([test.id, second.id]);
        expect([...stepIds].sort()).toEqual(blocks.filter(block => block.id !== test.id && block.id !== second.id).map(block => block.id).sort());
    });

    it('leaves steps in an unrelated test container out of Starting state', async () => {
        const input = makeDraft('authored-layout', [
            setup([unknown]),
            { kind: 'group', id: 'authored-tests', body: [{ ...unknown, id: 'interleaved' }, test] },
            { ...unknown, id: 'after' },
        ]);
        const reopened = await roundTrip(input);
        const { moments, stepIds } = readSuiteStartingState(reopened);
        expect(moments.map(({ block }) => block.id)).toEqual(['observe', 'after']);
        expect([...stepIds].sort()).toEqual(['after', 'observe', 'setup']);
        expect(walkWorkflowBlocks(reopened.blocks).filter(({ id }) => !stepIds.has(id)).map(({ id }) => id))
            .toEqual(['authored-tests', 'interleaved', test.id]);
    });

    it('reads and unwraps a hand-written Cleanup-only row', async () => {
        const input = makeDraft('authored-cleanup', [{ kind: 'group', id: 'my-case', body: [test], always: [unknown] }]);
        const saved = await roundTrip(input);
        expect(readSuiteStartingState(saved).moments).toEqual([{ moment: 'afterEach', block: unknown }]);
        expect([...readSuiteStartingState(saved).stepIds].sort()).toEqual(['my-case', unknown.id].sort());
        const cleared = await roundTrip(removeSuiteMomentStep(saved, unknown.id));
        expect(cleared.blocks).toEqual([test]);
    });

    it('switches a plain suite data script from each test to once and unwraps the test', async () => {
        const draft = makeDraft('plain-script', [test]);
        const each = { kind: 'script', when: 'each', script: 'reset' } as const;
        const saved = await roundTrip(setSuiteTestData(draft, each, project));
        expect(readSuiteStartingState(saved).data).toEqual(each);
        expect(saved.blocks[0]).toMatchObject({ body: [{ purpose: 'setup' }, test] });
        const once = { kind: 'script', when: 'once', script: 'seed' } as const;
        const moved = await roundTrip(setSuiteTestData(saved, once));
        expect(readSuiteStartingState(moved).data).toEqual(once);
        expect(moved.blocks[1]).toEqual(test);
        expect((await roundTrip(setSuiteTestData(moved, { kind: 'app' }))).blocks.at(-1)).toEqual(test);
    });

    it('moves an authored moment with its fields and removes only that step', async () => {
        const draft = makeDraft('moments', [setup([unknown]), test]);
        const added = await roundTrip(addSuiteMomentStep(draft, 'beforeAll', { ...unknown, id: 'cleanup' }));
        const moved = await roundTrip(moveSuiteMomentStep(added, 'cleanup', 'afterAll', 0));
        expect(readSuiteStartingState(moved).moments).toContainEqual({ moment: 'afterAll', block: { ...unknown, id: 'cleanup' } });
        const removed = await roundTrip(removeSuiteMomentStep(moved, 'cleanup'));
        expect(removed.blocks).toEqual(draft.blocks);
        expect(findWorkflowBlock(removed, 'cleanup')).toBeNull();
    });
});
