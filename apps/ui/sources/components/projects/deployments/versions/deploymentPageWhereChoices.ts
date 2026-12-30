import type { PageEditor } from '@/sync/domains/browser/pageEdits/types';

import type { DeploymentPages } from './useDeploymentPages';

function currentEnvironmentPath(address: string | null, currentUrl: string | null): string | null {
    if (!address || !currentUrl) return null;
    try {
        const current = new URL(currentUrl);
        return current.origin === new URL(address).origin ? current.pathname : null;
    } catch {
        return null;
    }
}

export function deploymentPageWhereChoices(result: Pick<DeploymentPages, 'address' | 'pages'>, currentUrl: string | null): PageEditor['whereChoices'] {
    const currentPath = currentEnvironmentPath(result.address, currentUrl);
    return [
        { where: 'thisPage', visitorsPerWeek: result.pages.find(page => page.path === currentPath)?.visitorsPerWeek ?? null },
        ...result.pages.filter(page => page.path !== currentPath)
            .map(page => ({ where: { pattern: page.path }, visitorsPerWeek: page.visitorsPerWeek })),
    ];
}
