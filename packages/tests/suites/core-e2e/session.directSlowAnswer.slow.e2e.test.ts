// @happier-test-preparation host-native

import { it } from 'vitest';
import { expectSlowAnswerOnOpenPage, startSlowAnswerComputer } from '../../src/testkit/slowDirectAnswer';

it.each(['plain', 'e2ee'] as const)('shows a %s owner of a Direct Session a slow answer on the open page, with the work and Stop before it', async encryptionMode => {
  const { owner, machine } = await startSlowAnswerComputer(`owner-${encryptionMode}`, encryptionMode);
  await expectSlowAnswerOnOpenPage(owner, machine);
}, 900_000);
