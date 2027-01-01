import { expect, it } from 'vitest';

import { readActionsThatGoAheadUnderAskMe } from './useActionsThatGoAheadUnderAskMe';

it('names only what a saved answer lets an Agent do that Ask me would ask about', () => {
    expect(readActionsThatGoAheadUnderAskMe({ v: 1, actions: {} })).toBeNull();
    // Sending to another Session changes something; listing Sessions never asked.
    const waived = readActionsThatGoAheadUnderAskMe({ v: 1, actions: {},
        approvalWaivedSurfaces: { 'session.message.send': ['agent'], 'session.list': ['agent'], 'session.stop': ['voice'], 'not.an.action': ['agent'] } });
    expect(waived).toBeTruthy();
    expect(waived).not.toContain(', ');
});
