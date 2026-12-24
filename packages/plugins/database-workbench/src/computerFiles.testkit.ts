import type { DatabaseEnginesServiceV1 } from '@happier-dev/plugin-sdk';

/** The host's answer for the computer's own owner: built-in engines only, and database files may be opened. */
export const computerOwnerEngines: DatabaseEnginesServiceV1 = {
    list: () => [],
    async open() { throw new Error('No contributed database engine in this fixture'); },
    mayUseComputerFiles: async () => true,
};
