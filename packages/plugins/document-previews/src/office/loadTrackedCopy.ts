import directory, { importModule } from './docxodus.assets.json?hosted-package';

import { createTrackedCopy, type RuntimeLoader } from './createTrackedCopy.js';
import notices from './docxodus-notices.json';

/** The runtime's licences travel with it. */
export const makeTrackedCopy = Object.assign(createTrackedCopy(new URL('wasm/', new URL(directory, import.meta.url)),
    () => importModule('wasm/_framework/dotnet.js') as Promise<RuntimeLoader>), { notices });
