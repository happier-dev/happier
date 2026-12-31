import { afterEach, expect, it } from 'vitest';

import { simulatePage } from './simulatedPage.testHelpers';
import { createStepRecorder, type StepRecorder, type StepRecorderState } from './stepRecorder';

const words = { click: (name: string | null) => `Click ${name ?? 'here'}`, type: (text: string) => `Type ${text}`, typeSecret: (field: string | null) => `Secret in ${field}`,
  typeUnread: (field: string | null) => `Type in ${field}`, press: (key: string) => `Press ${key}`, says: (text: string) => `Says ${text}`, shows: (text: string) => `Shows ${text}` };
let recorder: StepRecorder;
afterEach(() => { recorder.dispose(); });
function start() {
  const { page, execute } = simulatePage();
  let state: StepRecorderState = { steps: [], offers: [], missed: false, typing: false };
  recorder = createStepRecorder({ page: { browserSessionId: 'session', viewId: 'view' }, readGeneration: () => page.generation, execute, words, onChange: next => { state = next; } });
  return { page, state: () => state, typed: (text: string) => recorder.type(() => { page.focused!.value += text; }) };
}

it('writes a click down as what it pressed, and offers what the page shows since then', async () => {
  const { page, state } = start();
  page.onTap = () => { page.lines = ['Rename', 'Dinners out', 'Saved']; };
  await recorder.tap({ x: 10, y: 5 });
  recorder.pageChanged();
  await recorder.finish();
  expect(state().steps).toMatchObject([{ title: 'Click Save', act: { kind: 'tap', locator: 'role=button[name="Save"]' }, checks: [] }]);
  expect(state().offers.map(({ title, locator }) => [title, locator])).toEqual([['Shows Dinners out', 'text=Dinners out'], ['Shows Saved', 'text=Saved']]);

  recorder.addCheck(state().offers[0]!);
  recorder.rename(state().steps[0]!.id, 'Save the new name');
  expect(state().steps[0]).toMatchObject({ title: 'Save the new name', does: 'Click Save', checks: [{ title: 'Shows Dinners out' }] });
  expect(state().offers.map(({ title }) => title)).toEqual(['Shows Saved']);
});

it('makes one step of pressing a field and typing in it', async () => {
  const { state, typed } = start();
  await recorder.tap({ x: 20, y: 5 });
  await typed('Dinners');
  await typed(' out');
  expect(state().typing).toBe(true);
  await recorder.finish();
  expect(state().steps).toMatchObject([{ title: 'Type Dinners out', act: { kind: 'setValue', locator: 'label=Name', value: 'Dinners out' } }]);
  expect(state().offers).toMatchObject([{ locator: 'label=Name', expect: { kind: 'value', value: 'Dinners out' }, title: 'Says Dinners out' }]);
});

it('never learns a typed password', async () => {
  const { page, state, typed } = start();
  await recorder.tap({ x: 30, y: 5 });
  await typed('hunter2');
  await recorder.tap({ x: 10, y: 5 });
  expect(state().steps.map(({ title, act }) => [title, act.kind])).toEqual([['Secret in Password', 'secret'], ['Click Save', 'tap']]);
  expect(JSON.stringify([state(), page.requests])).not.toContain('hunter2');
});

it('says so when a press did nothing, and records nothing for it', async () => {
  const { page, state } = start();
  page.tapStatus = 'failed';
  await recorder.tap({ x: 10, y: 5 });
  expect(state()).toMatchObject({ steps: [], missed: true });
  page.tapStatus = 'succeeded';
  await recorder.tap({ x: 10, y: 5 });
  expect(state()).toMatchObject({ steps: [{ title: 'Click Save' }], missed: false });
});

it('keeps nothing while the connection is away, rather than leaving typed text out', async () => {
  const { page, state, typed } = start();
  await recorder.tap({ x: 20, y: 5 });
  await typed('Dinners out');
  page.away = true;
  expect(await recorder.finish()).toBeNull();
  expect(state()).toMatchObject({ missed: true, typing: true });
  page.away = false;
  expect(await recorder.finish()).toMatchObject([{ title: 'Type Dinners out' }]);
});

it('presses a control nothing names at its place, and leaves finding it again to an Agent', async () => {
  const { page, state } = start();
  await recorder.tap({ x: 40, y: 7 });
  expect(page.requests.at(-1)).toEqual({ actionId: 'browser.automation.tap', payload: { x: 40, y: 7 } });
  expect(state().steps).toMatchObject([{ title: 'Click here', act: { kind: 'tap', locator: null } }]);
});

it('records Enter as a key of its own after what was typed', async () => {
  const { page, state, typed } = start();
  await recorder.tap({ x: 20, y: 5 });
  await typed('Dinners out');
  let sent = false;
  await recorder.key({ key: 'Enter', modifiers: [] }, () => { sent = true; });
  // The key goes to the page once, as the step the test will repeat.
  expect(sent).toBe(false);
  expect(page.requests.at(-1)).toEqual({ actionId: 'browser.automation.press', payload: { key: 'Enter' } });
  expect(state().steps.map(({ title }) => title)).toEqual(['Type Dinners out', 'Press Enter']);
});
