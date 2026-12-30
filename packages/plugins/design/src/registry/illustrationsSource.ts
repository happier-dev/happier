import type { PluginRegistrySourceContributionV1 } from '@happier-dev/plugin-sdk';

export const DESIGN_ILLUSTRATIONS_SOURCE = {
    id: 'illustrations',
    title: { key: 'plugins.design.text.designIllustrations', fallback: 'Design illustrations' },
    format: 'happier-catalog',
    kinds: ['asset'],
    packageContent: { path: 'src/registry/illustrations.json' },
} satisfies PluginRegistrySourceContributionV1;
