import { expect, it } from 'vitest';

it('delivers Worklets callbacks through the native scheduler boundary in the core runner', async () => {
  const { scheduleOnRN } = await import('react-native-worklets');
  const received: string[] = [];
  scheduleOnRN((value: string) => received.push(value), 'core-runner');
  expect(received).toEqual([]);
  await Promise.resolve();
  expect(received).toEqual(['core-runner']);
});
