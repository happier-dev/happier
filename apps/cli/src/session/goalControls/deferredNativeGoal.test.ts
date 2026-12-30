import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { expect, it } from 'vitest';

import { refuseDeferredNativeGoal, saveDeferredNativeGoal } from './deferredNativeGoal';

it('dates a waiting Goal by its sentence, and begins it anew when it is given again after a refusal', () => {
  const save = (metadata: Record<string, unknown>, now: number) => {
    const saved = saveDeferredNativeGoal(metadata, { objective: 'Ship the release' }, 'claude', now);
    if (!saved.ok) throw new Error(saved.errorCode);
    return saved.metadata;
  };
  const goal = (metadata: Record<string, unknown>) => readSessionWorkStateV1FromMetadata(metadata)!.items[0]!;

  const waiting = save(save({}, 100), 200);
  expect(goal(waiting)).toMatchObject({ createdAt: 100, goalApplication: { status: 'pending' } });
  const refused = refuseDeferredNativeGoal(waiting, { goalId: goal(waiting).id, revision: goal(waiting).revision, updatedAt: 300, errorCode: 'refused' });
  // The App's Start is keyed by this date, so the spent request of the refused Goal isn't answered again.
  expect(goal(save(refused, 400))).toMatchObject({ createdAt: 400, revision: goal(waiting).revision, goalApplication: { status: 'pending' } });
});
