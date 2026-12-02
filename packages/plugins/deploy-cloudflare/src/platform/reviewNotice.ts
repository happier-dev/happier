import { CLOUDFLARE_BUILD_NODE_VERSION } from './cloudflareToolchain.js';

/** Inspect, Create and Prepare disclose the same source consequences. */
export function cloudflareReviewNotice(target: 'pages' | 'workers', sourceMethod: 'gitIntegration' | 'upload'): string {
  if (target === 'pages') {
    const deployment = sourceMethod === 'upload'
      ? 'Uploads build on the selected Machine.'
      : 'Deploys the latest commit on the configured branch.';
    return `A Pages source is final at creation. ${deployment}`;
  }
  return sourceMethod === 'upload'
    ? `Builds on the selected Machine with Node ${CLOUDFLARE_BUILD_NODE_VERSION.split('.')[0]} and Wrangler.`
    : 'Cloudflare Workers Builds deploys the configured repository branch.';
}
