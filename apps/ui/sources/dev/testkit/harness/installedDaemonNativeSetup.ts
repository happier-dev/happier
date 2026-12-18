import { fileURLToPath } from 'node:url';
import { prepareCliSourceNativeCustody } from '../../../../../stack/scripts/utils/dev_targets/native_custody_preparation.mjs';

export default async function setup() {
    await prepareCliSourceNativeCustody(fileURLToPath(new URL('../../../../../../', import.meta.url)),
        process.env, { sessionTargets: false });
}
