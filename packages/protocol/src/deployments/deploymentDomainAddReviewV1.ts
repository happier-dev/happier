import { DeploymentDomainAddInputV1Schema } from './deploymentDomainV1.js';
import { readDeploymentDomainTemporaryMachineIdV1 } from './deploymentDomainContentV1.js';

/** What a person decides about an address: which one it is and who can open it. Null fields are not known from the request. */
export type DeploymentDomainAddReviewV1 =
  | Readonly<{ reach: 'tailnet'; service: string }>
  | Readonly<{ reach: 'temporary'; service: string }>
  | Readonly<{ reach: 'internet' | 'server' | 'password' | 'unknown'; address: string; service: string | null; viaNamedTunnel?: true }>
  | Readonly<{ reach: 'redirect'; address: string; to: string }>;

/** Null when the request can't say which address opens what: only stored content, or a maintenance page. */
export function readDeploymentDomainAddReviewV1(input: unknown): DeploymentDomainAddReviewV1 | null {
  const parsed = DeploymentDomainAddInputV1Schema.safeParse(input);
  if (!parsed.success || !('content' in parsed.data) || !parsed.data.content) return null;
  const { content } = parsed.data;
  const { hostname, target, ingress } = content;
  const provider = ingress && 'kind' in ingress.provider ? ingress.provider.id : null;
  if (target.service !== undefined && readDeploymentDomainTemporaryMachineIdV1(content) !== undefined) {
    if (provider === 'tailscaleServe') return { reach: 'tailnet', service: target.service };
    if (provider === 'cloudflareQuick') return { reach: 'temporary', service: target.service };
  }
  if (hostname === null || target.kind === 'telemetry' || content.maintenancePage) return null;
  // The host runs a named tunnel only from a controller choice; without one the server's own listener answers.
  const config = ingress?.config;
  const namedTunnel = provider === 'cloudflareNamed' && typeof config === 'object' && config !== null && 'controller' in config;
  const address = `${hostname}${target.path ?? ''}`;
  // A Cloudflare Tunnel serves the app itself; only this server's own public listener redirects.
  if (target.redirectTo && !namedTunnel) return { reach: 'redirect', address, to: target.redirectTo };
  // A hosting platform doesn't apply the user name and password.
  const reach = target.kind === 'provider' ? 'internet' : content.basicAuth ? 'password'
    : namedTunnel ? 'internet' : ingress ? 'unknown' : 'server';
  return { reach, address, service: target.service ?? null, ...(namedTunnel ? { viaNamedTunnel: true as const } : {}) };
}

export function summarizeDeploymentDomainAddReviewV1(input: unknown): string {
  const review = readDeploymentDomainAddReviewV1(input);
  if (!review) return 'Adds or changes an address of this Environment.';
  if (review.reach === 'tailnet') return `Gives ${review.service} an address that only devices in your Tailscale network can open.`;
  if (review.reach === 'temporary') return `Gives ${review.service} a temporary address that anyone with the link can open.`;
  if (review.reach === 'redirect') return `${review.address} sends visitors to ${review.to}.`;
  const opens = `${review.address} opens ${review.service ?? 'the app'}${review.viaNamedTunnel ? ' via Cloudflare Tunnel' : ''}`;
  return review.reach === 'internet' ? `${opens} for anyone on the internet.`
    : review.reach === 'server' ? `${opens} for anyone who can reach this server.`
    : review.reach === 'password' ? `${opens} for people with the user name and password.` : `${opens}.`;
}
