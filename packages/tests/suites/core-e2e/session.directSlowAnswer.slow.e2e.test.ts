// @happier-test-preparation host-native

import { it } from 'vitest';
import { expectSlowAnswerOnOpenPage, startSlowAnswerComputer } from '../../src/testkit/slowDirectAnswer';

it('shows the owner of a Direct Session a slow answer on the open page, with the work and Stop before it', async () => {
  const { owner, machine } = await startSlowAnswerComputer('owner');
  await expectSlowAnswerOnOpenPage(owner, machine);
}, 900_000);
