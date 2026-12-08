import agent37 from '../../../../../packages/plugins/machine-agent37/package.json' with { type: 'json' };
import daytona from '../../../../../packages/plugins/machine-daytona/package.json' with { type: 'json' };
import e2b from '../../../../../packages/plugins/machine-e2b/package.json' with { type: 'json' };
import fly from '../../../../../packages/plugins/machine-fly/package.json' with { type: 'json' };
import freestyle from '../../../../../packages/plugins/machine-freestyle/package.json' with { type: 'json' };
import maritime from '../../../../../packages/plugins/machine-maritime/package.json' with { type: 'json' };
import railway from '../../../../../packages/plugins/machine-railway/package.json' with { type: 'json' };
import superserve from '../../../../../packages/plugins/machine-superserve/package.json' with { type: 'json' };
import upstash_box from '../../../../../packages/plugins/machine-upstash-box/package.json' with { type: 'json' };
import vercel from '../../../../../packages/plugins/machine-vercel/package.json' with { type: 'json' };

// The provider packages own their targets and aliases. These literal loaders also
// tell Bun and the Node runtime bundler which optional implementations to include.
export const hostedMachineProviderImports = [
    { metadata: agent37, load: () => import('@happier-dev/plugins-machine-agent37') },
    { metadata: daytona, load: () => import('@happier-dev/plugins-machine-daytona') },
    { metadata: e2b, load: () => import('@happier-dev/plugins-machine-e2b') },
    { metadata: fly, load: () => import('@happier-dev/plugins-machine-fly') },
    { metadata: freestyle, load: () => import('@happier-dev/plugins-machine-freestyle') },
    { metadata: maritime, load: () => import('@happier-dev/plugins-machine-maritime') },
    { metadata: railway, load: () => import('@happier-dev/plugins-machine-railway') },
    { metadata: superserve, load: () => import('@happier-dev/plugins-machine-superserve') },
    { metadata: upstash_box, load: () => import('@happier-dev/plugins-machine-upstash-box') },
    { metadata: vercel, load: () => import('@happier-dev/plugins-machine-vercel') },
] as const;
