import { HOME_HUB_LAYOUT_ACTION_IDS } from '@happier-dev/protocol/actions/specs/homeHub';
import { buildHomeHubLayoutResult, getHomeHubDefaultLayoutV1, HOME_HUB_BUILTIN_DEFINITIONS } from '@happier-dev/protocol/home';
import type { DemoBackend } from './demoBackend';

export function registerDemoHome(backend: DemoBackend) {
    const [get] = HOME_HUB_LAYOUT_ACTION_IDS;
    backend.registerAction(get, () => ({
        ok: true,
        result: buildHomeHubLayoutResult(getHomeHubDefaultLayoutV1(), HOME_HUB_BUILTIN_DEFINITIONS, []),
    }));
}
