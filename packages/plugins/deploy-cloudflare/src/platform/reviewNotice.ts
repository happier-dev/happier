/** Inspect, Create and Prepare disclose the same source consequences. */
export function cloudflareReviewNotice(target: 'pages' | 'workers', sourceMethod: 'gitIntegration' | 'upload'): string {
  const uploadNotice = 'Uploads build on the selected Machine.';
  if (target === 'pages') {
    const deployment = sourceMethod === 'upload'
      ? uploadNotice
      : 'Deploys the latest commit on the configured branch.';
    return `A Pages source is final at creation. ${deployment}`;
  }
  return sourceMethod === 'upload'
    ? uploadNotice
    : 'Cloudflare Workers Builds deploys the configured repository branch.';
}
