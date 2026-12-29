import base from './vitest.config';

export default {
    ...base,
    test: { ...base.test, include: ['test/officeActions.real.ts'], testTimeout: 30_000 },
};
