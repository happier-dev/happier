import type { ProjectDetectedApplicationV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';

/**
 * Product names for what the checkout detector reports. It reports package names (`next`, `@sveltejs/kit`) and
 * runtime ids (`node`); a name it reports that is not listed here is shown as reported, never hidden.
 */
const PRODUCT_NAMES: Readonly<Record<string, string>> = {
    next: 'Next.js',
    nuxt: 'Nuxt',
    astro: 'Astro',
    '@sveltejs/kit': 'SvelteKit',
    '@remix-run/react': 'Remix',
    vite: 'Vite',
    node: 'Node.js',
};

function productName(id: string): string {
    return PRODUCT_NAMES[id] ?? id;
}

/** A runtime with its version as people write it: `22`, or `20+` for an `>=20` engines range. */
function describeRuntime(runtime: NonNullable<ProjectDetectedApplicationV1['runtime']>): string {
    const atLeast = /^>=\s*(\d+(?:\.\d+)*)$/.exec(runtime.version.trim());
    return `${productName(runtime.name)} ${atLeast ? `${atLeast[1]}+` : runtime.version}`;
}

/** "Next.js · Node.js 22": the detected framework and runtime that are known, in one line; null when neither is. */
export function describeDetectedApplicationStack(
    app: Pick<ProjectDetectedApplicationV1, 'framework' | 'runtime'>,
): string | null {
    const parts = [app.framework ? productName(app.framework) : null, app.runtime ? describeRuntime(app.runtime) : null]
        .filter((part): part is string => part !== null);
    return parts.length > 0 ? parts.join(' · ') : null;
}
