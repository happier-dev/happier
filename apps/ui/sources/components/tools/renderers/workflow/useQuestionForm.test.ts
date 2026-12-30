import { expect, it } from 'vitest';

import { renderHook } from '@/dev/testkit';

import { useQuestionForm } from './useQuestionForm';

const scope = { serverId: 'question-form', accountId: 'question-form-person' };
const request = { id: 'request', turnId: 'turn', createdAt: 1 };

it('keeps answering in the set while its row in the list behind mounts again', async () => {
    const inSet = await renderHook(() => useQuestionForm(scope, 'session', request, true, 'set'));
    const row = await renderHook(() => useQuestionForm(scope, 'session', request, true, 'surface'));

    expect(inSet.getCurrent().canEdit).toBe(true);
    expect(row.getCurrent().canEdit).toBe(false);

    await inSet.unmount();
    expect(row.getCurrent().canEdit).toBe(true);
    await row.unmount();
});
