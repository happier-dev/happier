import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { CheckStart } from './viewCheck';

/** "What should I look at?": the person picks a number, and its check opens. `start` is the limit it begins with, so only numbers are offered then. */
export async function addNumberCheck(lifetime: ServerAccountScopeLifetime, start?: CheckStart): Promise<void> {
    const [{ showCheckNumberPickSheet }, { showQualifiedCheckSheet, showViewCheckSheet }] = await Promise.all([import('./CheckNumberPickSheet'), import('./ViewCheckSheet')]);
    showCheckNumberPickSheet({ lifetime, onPick: ({ artifactId, title }) => showViewCheckSheet({ artifactId, name: title, start }),
        onPickPluginReading: (choice) => showQualifiedCheckSheet({ ...choice, lifetime, start }),
        onPickScript: (source, once) => fireAndForget(import('./ScriptCheckSheet').then(({ showScriptCheckSheet }) => showScriptCheckSheet({ source, once, lifetime, start }))),
        onPickDiscussion: start ? undefined : (discussion) => fireAndForget(import('./DiscussionCheckSheet').then(({ showDiscussionCheckSheet }) => showDiscussionCheckSheet({ discussion, lifetime }))),
        onPickEvent: start ? undefined : (event) => fireAndForget(import('./EventCheckSheet').then(({ showEventCheckSheet }) => showEventCheckSheet({ event, lifetime }))) });
}
