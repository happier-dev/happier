import { describe, expect, it } from 'vitest';

import { AIBackendProfileSchema } from './backendProfileSchema.js';
import { getMissingRequiredConfigEnvVarNames } from './profileRequirements.js';

describe('getMissingRequiredConfigEnvVarNames', () => {
  it('lets a preview report only confirmed absences while Start still requires positive evidence', () => {
    const profile = AIBackendProfileSchema.parse({
      id: 'preview', name: 'Preview',
      envVarRequirements: [
        { name: 'ABSENT', kind: 'config', required: true },
        { name: 'UNOBSERVED', kind: 'config', required: true },
        { name: 'PRESENT', kind: 'config', required: true },
        { name: 'SECRET', kind: 'secret', required: true },
        { name: 'OPTIONAL', kind: 'config', required: false },
      ],
    });
    const answer = { ABSENT: false, PRESENT: true, SECRET: false, OPTIONAL: false };
    expect(getMissingRequiredConfigEnvVarNames(profile, answer)).toEqual(['ABSENT', 'UNOBSERVED']);
    expect(getMissingRequiredConfigEnvVarNames(profile, answer, { observedOnly: true })).toEqual(['ABSENT']);
    expect(getMissingRequiredConfigEnvVarNames(profile, null, { observedOnly: true })).toEqual([]);
  });
});
