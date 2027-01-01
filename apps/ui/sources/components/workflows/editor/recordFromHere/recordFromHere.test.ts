import { describe, expect, it } from 'vitest';
import { findWorkflowBlock, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';

import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';

import { DEFINITION, literal, open, press } from './recordFromHere.testHelpers';
import { appendRecordedSteps, buildRecordingPrefix, readRecordingOffer, type RecordedStep, type RecordingOffer } from './recordFromHere';

const draftOf = (definition: WorkflowDefinitionV1) => buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', name: 'Renaming', definition });
const DRAFT = draftOf(DEFINITION);
const errors = (definition: WorkflowDefinitionV1) => validateWorkflowDefinition(definition).issues.filter(({ severity }) => severity === 'error');
const names = (blocks: readonly WorkflowBlock[]) => blocks.map(({ name }) => name);
const ready = (offer: RecordingOffer | null) => {
  if (offer?.kind !== 'ready') throw new Error(`not offered: ${JSON.stringify(offer)}`);
  return offer;
};
const click: RecordedStep = { id: 'recorded_1', title: 'Click “All transactions”', does: 'Click “All transactions”',
  act: { kind: 'tap', locator: 'role=link[name="All transactions"]' }, checks: [{ locator: 'text=Dinners out', expect: { kind: 'visible' }, title: '“Dinners out” is on the page' }] };

describe('Record from here', () => {
  it('puts one click and one check right after the chosen step, and the saved test reads back the same without a model', () => {
    const { place, blocks } = ready(readRecordingOffer(DRAFT, 'second'));
    expect(names(blocks)).toEqual(['Open the app', 'Rename', 'Save']);

    const next = appendRecordedSteps(DRAFT, place, [click])!;
    expect(names(next.blocks)).toEqual(['Open the app', 'Rename', 'Save', 'Click “All transactions”', '“Dinners out” is on the page', 'Close']);
    expect(next.inputs).toEqual(DRAFT.inputs);
    const saved = buildWorkflowDefinitionCandidate(next);
    expect(errors(saved)).toEqual([]);
    const reopened = draftOf(JSON.parse(JSON.stringify(saved)));
    expect(names(reopened.blocks)).toEqual(names(next.blocks));
    expect(reopened.blocks.slice(3, 5)).toMatchObject([
      { kind: 'action', actionId: 'browser.automation.tap', input: { payload: { kind: 'literal', value: { locator: 'role=link[name="All transactions"]' } } } },
      { kind: 'action', actionId: 'browser.automation.check' },
    ]);
    expect(reopened.blocks.some(block => block.kind === 'step')).toBe(false);
  });

  it('runs the steps up to here on a page named by the App, which that Run therefore leaves open', () => {
    const { blocks } = ready(readRecordingOffer(DRAFT, 'second'));
    const prefix = buildRecordingPrefix(DRAFT, blocks, { browserSessionId: 'recording-session', viewId: 'recording-view' });
    expect(errors(prefix)).toEqual([]);
    const setup = prefix.blocks[0]!;
    const opening = setup.kind === 'group' ? setup.body[0] : null;
    expect(opening).toMatchObject({ input: { browserSessionId: literal('recording-session'), viewId: literal('recording-view'), profileId: literal('as-ledger-dev') } });
    expect(opening).not.toMatchObject({ input: { retireOnAbort: expect.anything() } });
    expect(prefix.blocks.slice(1)).toMatchObject([
      { input: { browserSessionId: literal('recording-session'), viewId: literal('recording-view') } },
      { input: { browserSessionId: literal('recording-session'), viewId: literal('recording-view') } }]);
  });

  it('keeps a password out of the test: the step asks for a saved secret', () => {
    const { place } = ready(readRecordingOffer(DRAFT, 'second'));
    const next = appendRecordedSteps(DRAFT, place, [
      { id: 'recorded_1', title: 'Type the secret in “Password”', does: '', act: { kind: 'secret' }, checks: [] },
      { id: 'recorded_2', title: 'Type “Dinners out”', does: '', act: { kind: 'setValue', locator: 'label=Name', value: 'Dinners out' }, checks: [] },
    ])!;
    expect(next.inputs.slice(1)).toMatchObject([{ inputType: { hostType: 'savedSecretReference' } }, { inputType: { hostType: 'agentParticipant' } }]);
    expect(errors(buildWorkflowDefinitionCandidate(next))).toEqual([]);
    expect(names(next.blocks).slice(3, 5)).toEqual(['Type the secret in “Password”', 'Type “Dinners out”']);
    // The Agent works on the page the test's own first step opened.
    expect(next.blocks[3]).toMatchObject({ kind: 'step', input: expect.arrayContaining([
      { kind: 'result', producer: { blockId: 'open_app', scope: { kind: 'current' } }, path: ['open_page', 'events', 'last', 'viewId'] }]) });
    expect(JSON.stringify(next.blocks[4])).toContain('"value":"Dinners out"');
  });

  it('adds to the draft as it is when the steps are kept, and to nothing when the step is gone', () => {
    const { place } = ready(readRecordingOffer(DRAFT, 'second'));
    const edited = { ...DRAFT, name: 'Renamed meanwhile', blocks: [...DRAFT.blocks.filter(({ id }) => id !== 'first'), press('fourth', 'Reload')] };
    expect(names(appendRecordedSteps(edited, place, [click])!.blocks)).toEqual(['Open the app', 'Save', 'Click “All transactions”', '“Dinners out” is on the page', 'Close', 'Reload']);
    expect(appendRecordedSteps({ ...DRAFT, blocks: DRAFT.blocks.filter(({ id }) => id !== 'second') }, place, [click])).toBeNull();
  });

  it('gives each recording ids and inputs of its own', () => {
    const { place } = ready(readRecordingOffer(DRAFT, 'second'));
    const secret: RecordedStep = { id: 'recorded_1', title: 'Type the secret', does: '', act: { kind: 'secret' }, checks: [] };
    const once = appendRecordedSteps(DRAFT, place, [secret])!;
    const twice = appendRecordedSteps(once, place, [secret])!;
    // The Agent that enters it is asked for once.
    expect(twice.inputs.map(({ name }) => name)).toEqual(['app_url', 'saved_secret', 'agent', 'saved_secret_2']);
    expect(new Set(twice.blocks.map(({ id }) => id)).size).toBe(twice.blocks.length);
  });

  const recordedViewport = { width: 1360, height: 820 };
  const declaredSize = { name: 'browser_size', valueType: 'json', required: false, default: { kind: 'preset', presetId: 'phone' } } as const;

  it('adds browser_size to a legacy test, preserving the existing literal as the default', () => {
    const emulation = { kind: 'literal', value: declaredSize.default } as const;
    const legacy = updateWorkflowBlock(DRAFT, open.id, () => ({ ...open, input: { ...open.input, emulation } }));
    const { place } = ready(readRecordingOffer(legacy, 'second'));
    const next = appendRecordedSteps(legacy, place, [click], recordedViewport)!;
    expect(next.inputs).toContainEqual(declaredSize);
    expect(findWorkflowBlock(next, open.id)).toMatchObject({ input: { emulation: { kind: 'input', name: 'browser_size' } } });
    expect(errors(buildWorkflowDefinitionCandidate(next))).toEqual([]);
  });

  it('keeps an existing browser_size declaration and its Browser Open binding when extending a recording', () => {
    const binding = { kind: 'input', name: declaredSize.name } as const;
    const draft = updateWorkflowBlock({ ...DRAFT, inputs: [...DRAFT.inputs, declaredSize] }, open.id, () => ({ ...open, input: { ...open.input, emulation: binding } }));
    const { place } = ready(readRecordingOffer(draft, 'second'));
    const next = appendRecordedSteps(draft, place, [click], recordedViewport)!;
    expect(next.inputs).toEqual(draft.inputs);
    expect(findWorkflowBlock(next, open.id)).toBe(findWorkflowBlock(draft, open.id));
  });

  it('leaves a binding authored while recording in place and adds no browser_size', () => {
    const { place } = ready(readRecordingOffer(DRAFT, 'second'));
    const ownSize = { ...declaredSize, name: 'own_size' };
    const edited = updateWorkflowBlock({ ...DRAFT, inputs: [...DRAFT.inputs, ownSize] }, open.id, () => ({
      ...open, input: { ...open.input, emulation: { kind: 'input', name: ownSize.name } },
    }));
    const next = appendRecordedSteps(edited, place, [click], recordedViewport)!;
    expect(next.inputs).toEqual(edited.inputs);
    expect(findWorkflowBlock(next, open.id)).toBe(findWorkflowBlock(edited, open.id));
  });

  it('is offered on a test’s step with a page, and says why where the page can’t stay', () => {
    expect(readRecordingOffer({ ...DRAFT, purpose: undefined }, 'second')).toBeNull();
    expect(readRecordingOffer({ ...DRAFT, blocks: DRAFT.blocks.slice(1) }, 'second')).toBeNull();
    // A step of the setup brings the whole setup along.
    expect(names(ready(readRecordingOffer(DRAFT, 'open_page')).blocks)).toEqual(['Open the app']);
    expect(readRecordingOffer({ ...DRAFT, alwaysAtEnd: [press('clean', 'Reset')] }, 'second')).toEqual({ kind: 'blocked', obstacle: 'cleanup' });
    const own = { ...DRAFT, blocks: [{ ...open, input: { ...open.input, viewId: literal('mine') } } as WorkflowBlock, ...DRAFT.blocks.slice(1)] };
    expect(readRecordingOffer(own, 'second')).toEqual({ kind: 'blocked', obstacle: 'ownBrowser' });
  });
});
