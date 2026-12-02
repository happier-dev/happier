/** Inspect, Create and Prepare disclose the same source consequences. */
export function cloudflareReviewNotice(target: 'pages' | 'workers', sourceMethod: 'gitIntegration' | 'upload'): string {
  if (target === 'pages') {
    const deployment = sourceMethod === 'upload'
      ? 'Uploads build on the selected Machine.'
      : 'Deploys the latest commit on the configured branch.';
    return `A Pages source is final at creation. ${deployment}`;
  }
  return sourceMethod === 'upload'
    ? 'Pushing to the repository will not deploy this Worker.'
    : 'Cloudflare Workers Builds deploys the configured repository branch.';
}
