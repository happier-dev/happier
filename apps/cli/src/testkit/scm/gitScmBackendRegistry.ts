import { createScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';

/** Real registered Git runtime for tests outside a running daemon's plugin activation. */
export function createTestGitScmBackendRegistry() {
    const registration = createGitScmBackendRuntimeRegistration();
    const runtime = registration.runtime!;
    const backend = createRegisteredScmBackendAdapter({
        definition: { id: registration.id, kind: 'git' },
        qualifiedId: `happier.scm.backend.git:${registration.id}`,
        executableDefinition: { repoModes: runtime.repoModes, capabilities: runtime.capabilities, commands: runtime.commands },
        registration,
        hostingProviderRuntimeServices: { resolveScmHostingProviderRegistry: async () => createScmHostingProviderRegistry({ providers: [] }) },
    });
    return createScmBackendRegistry([backend]);
}
