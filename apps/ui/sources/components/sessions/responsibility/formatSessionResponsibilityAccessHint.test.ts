import { expect, it } from 'vitest';

import { formatSessionResponsibilityAccessHint } from './formatSessionResponsibilityAccessHint';

it('names a person’s access with the words the Share sheet uses', () => {
    expect((['view', 'edit', 'admin', 'owner'] as const).map(formatSessionResponsibilityAccessHint))
        .toEqual(['Can view', 'Can steer', 'Admin', 'Owner']);
    expect(formatSessionResponsibilityAccessHint(undefined)).toBeNull();
});
