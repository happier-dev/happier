import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { CommitOnBlurField } from './CommitOnBlurField';

afterEach(standardCleanup);

async function openField() {
  const answers: ((saved: boolean) => void)[] = [];
  const onCommit = vi.fn((_value: string, _startedFrom: string) => new Promise<boolean>(resolve => { answers.push(resolve); }));
  const onBlurred = vi.fn();
  const field = (value: string) => <CommitOnBlurField testID="field" accessibilityLabel="Text" value={value} onCommit={onCommit} onBlurred={onBlurred} />;
  const screen = await renderScreen(field('First'));
  const input = () => screen.findByTestId('field')!;
  return {
    onCommit, onBlurred, text: () => input().props.value,
    receive: (value: string) => screen.update(field(value)),
    type: (value: string) => act(async () => { input().props.onChangeText(value); }),
    leave: () => act(async () => { input().props.onBlur(); }),
    answer: (saved: boolean) => act(async () => { answers.shift()!(saved); }),
  };
}

it('keeps a refused text when the newer one arrives afterwards', async () => {
  const field = await openField();
  await field.type('Mine');
  await field.leave();
  await field.answer(false);
  await field.receive('Theirs');
  expect(field.text()).toBe('Mine');
  expect(field.onBlurred).not.toHaveBeenCalled();
});

it('keeps typing that went on during the save and starts it from the saved text', async () => {
  const field = await openField();
  await field.type('Second');
  await field.leave();
  await field.type('Third');
  await field.receive('Second');
  await field.answer(true);
  expect(field.text()).toBe('Third');
  expect(field.onBlurred).not.toHaveBeenCalled();
  await field.leave();
  expect(field.onCommit).toHaveBeenLastCalledWith('Third', 'Second');
  await field.receive('Third');
  await field.answer(true);
  expect(field.onBlurred).toHaveBeenCalledTimes(1);
});
