import { describe, expect, it } from 'vitest';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { foldSuiteTestLines, listSuiteStartingSteps, projectSuiteTestLines } from './workflowSuitePage';

const test = (id: string): WorkflowBlock => ({ kind: 'workflow', id, name: id, workflowRef: 'builtin:keep-going', input: {} });
const command = (id: string) => ({ kind: 'action', id, name: id, actionId: 'machine.command.run', input: {} }) as WorkflowBlock;
const setup = { kind: 'group', id: 'setup', purpose: 'setup', body: [command('seed')] } as WorkflowBlock;
const suite = (blocks: readonly WorkflowBlock[]) => ({ ...createWorkflowEditorDraft({ draftId: 'd', name: 'Shop', blocks: [...blocks] }), purpose: 'suite' as const });
const NONE: ReadonlySet<string> = new Set();

describe('the tests of a suite', () => {
    it('keeps every step Starting state does not stand for in its place among the tests', () => {
        const loop = { kind: 'loop', id: 'loop', repetition: { kind: 'count', count: 2 }, body: [test('b'), command('inside')] } as unknown as WorkflowBlock;
        const lines = projectSuiteTestLines(suite([setup, test('a'), loop, command('report')]), new Set(['setup', 'seed']));
        expect(lines.map((line) => [line.block.id, line.testIndex, line.depth, line.canMoveUp, line.canMoveDown])).toEqual([
            ['a', 0, 0, false, true], ['loop', null, 0, true, true], ['b', 1, 1, true, false], ['inside', null, 1, true, false], ['report', null, 0, true, false],
        ]);
    });

    it('tells every step around the tests with when it runs, and a step of one test with that test', () => {
        const framed = { kind: 'group', id: 'frame', body: [{ ...setup, id: 'before', body: [command('reset')] }, test('a')], always: [command('tidy')] } as WorkflowBlock;
        const steps = listSuiteStartingSteps({ ...suite([setup, framed, command('report')]), onRunFailure: [command('failed')], alwaysAtEnd: [command('stop')] });
        expect(steps.map(({ block, when }) => [block.id, typeof when === 'string' ? when : when.id])).toEqual([
            ['seed', 'before'], ['reset', 'a'], ['tidy', 'a'], ['report', 'after'], ['failed', 'failed'], ['stop', 'end'],
        ]);
    });

    it('shows a test in the frame of its own steps before and after as the plain test', () => {
        const framed = (id: string) => ({ kind: 'group', id: `frame-${id}`, body: [{ ...setup, id: `before-${id}`, body: [command(`reset-${id}`)] }, test(id)], always: [command(`after-${id}`)] }) as WorkflowBlock;
        const starting = ['a', 'b'].flatMap((id) => [`frame-${id}`, `before-${id}`, `reset-${id}`, `after-${id}`]);
        const lines = projectSuiteTestLines(suite([framed('a'), framed('b')]), new Set(starting));
        expect(lines.map((line) => [line.block.id, line.depth])).toEqual([['a', 0], ['b', 0]]);
    });

    it('folds a long list behind its sixth test, and shows a single left-over test instead of counting it', () => {
        const ids = (count: number) => Array.from({ length: count }, (_, index) => test(`t${index}`));
        expect(foldSuiteTestLines(projectSuiteTestLines(suite(ids(7)), NONE)).rest).toHaveLength(0);
        const sixty = foldSuiteTestLines(projectSuiteTestLines(suite(ids(60)), NONE));
        expect([sixty.first.length, sixty.rest.length, sixty.tests]).toEqual([6, 54, 60]);
    });
});
