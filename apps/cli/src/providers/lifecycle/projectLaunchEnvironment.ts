import type { SessionEnvOverlayV1 } from '@happier-dev/protocol';
import { isSessionControlEnvKey } from '@/session/runtime/control/sessionControlEnvironment';

export function projectProviderLaunchEnvironment(overlay: SessionEnvOverlayV1) {
    const environment: Record<string, string> = Object.create(null);
    const unsetEnvKeysByIdentity = new Map<string, string>();
    for (const entry of overlay) {
        if (isSessionControlEnvKey(entry.name)) continue;
        const identity = entry.name.toLowerCase();
        for (const existingName of Object.keys(environment)) {
            if (existingName.toLowerCase() === identity) delete environment[existingName];
        }
        if (entry.value === null) unsetEnvKeysByIdentity.set(identity, entry.name);
        else {
            unsetEnvKeysByIdentity.delete(identity);
            environment[entry.name] = entry.value;
        }
    }
    return { environment: Object.freeze(environment), unsetEnvKeys: Object.freeze([...unsetEnvKeysByIdentity.values()]) };
}
