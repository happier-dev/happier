import type { DeploymentPlatformTarget } from '@/components/projects/deployments/platformTargetLink';

type Plans = NonNullable<DeploymentPlatformTarget['plans']>;

const usd = (amount: string, unit: string) => ({ amount, currency: 'USD', unit });
const railway = { url: 'https://docs.railway.com/pricing/plans', checkedAt: '2026-11-20' };
const workers = { url: 'https://developers.cloudflare.com/workers/platform/pricing/', checkedAt: '2026-11-16' };

/**
 * The four deploy targets of the Where picker as their bundled plugins declare them (deploy-railway, deploy-vercel and
 * deploy-cloudflare manifests, Protocol DeploymentTargetPlanV1): mark, name, description and dated plans.
 */
export const DEPLOYMENT_TARGET_PLAN_FIXTURES: ReadonlyArray<Readonly<{
  key: string;
  pluginId: string;
  title: string;
  description: string;
  plans: Plans;
}>> = [
  { key: 'railway', pluginId: 'happier.deploy.railway', title: 'Railway', description: 'Run a web app or backend from GitHub', plans: [
    { id: 'free', title: 'Free', price: usd('0', 'month'), facts: [{ label: 'Memory limit', value: '0.5 GB per service' }],
      included: ['For small apps that can sleep when idle'], source: railway },
    { id: 'hobby', title: 'Hobby', price: usd('5', 'month'), facts: [{ label: 'Included resource usage', price: usd('5', 'month') }],
      included: ['Subscription fee counts toward resource usage'], source: railway },
    { id: 'pro', title: 'Pro', price: usd('20', 'month'), facts: [],
      included: ['Team collaboration', 'Subscription fee counts toward resource usage'], source: railway },
  ] },
  { key: 'vercel', pluginId: 'happier.deploy.vercel', title: 'Vercel', description: 'Hosting for web apps · builds from your repository', plans: [
    { id: 'hobby', title: 'Hobby', price: usd('0', 'month'), facts: [
      { label: 'Seats', value: '1 developer' }, { label: 'Transfer', value: '100 GB a month' },
      { label: 'CDN requests', value: '1M a month' }, { label: 'More usage', value: 'Not available' },
    ], source: { url: 'https://vercel.com/docs/plans/hobby', checkedAt: '2026-11-16' } },
    { id: 'pro', title: 'Pro', price: usd('20', 'month'), facts: [
      { label: 'Seats', value: '1 seat' }, { label: 'Extra seat', price: usd('20', 'month') },
      { label: 'Usage credit', price: usd('20', 'month') }, { label: 'Transfer', value: '1 TB a month' },
      { label: 'CDN requests', value: '1M a month' }, { label: 'More usage', value: 'On-demand billing' },
    ], included: ['Free viewer seats', 'Team collaboration', 'Spend management'],
    source: { url: 'https://vercel.com/docs/plans/pro-plan', checkedAt: '2026-11-16' } },
  ] },
  { key: 'cloudflare-workers', pluginId: 'happier.deploy.cloudflare', title: 'Cloudflare Workers', description: 'Code that runs on Cloudflare’s network', plans: [
    { id: 'workers-free', title: 'Free', price: usd('0', 'month'), facts: [
      { label: 'Requests', value: '100,000 a day' }, { label: 'CPU time', value: '10 ms per invocation' },
    ], source: workers },
    { id: 'workers-paid', title: 'Paid', price: usd('5', 'month'), facts: [
      { label: 'Requests', value: '10M a month' }, { label: 'CPU time', value: '30M ms a month' },
      { label: 'Extra requests', price: usd('0.30', '1M requests') }, { label: 'Extra CPU time', price: usd('0.02', '1M CPU ms') },
    ], source: workers },
  ] },
  { key: 'cloudflare-pages', pluginId: 'happier.deploy.cloudflare', title: 'Cloudflare Pages', description: 'Static and server-rendered sites', plans: [
    { id: 'free', title: 'Free', price: usd('0', 'month'), facts: [
      { label: 'Builds', value: '500 a month' }, { label: 'At a time', value: '1 build' }, { label: 'Projects', value: '100 per account' },
    ], source: { url: 'https://developers.cloudflare.com/pages/platform/limits/', checkedAt: '2026-11-16' } },
  ] },
];
