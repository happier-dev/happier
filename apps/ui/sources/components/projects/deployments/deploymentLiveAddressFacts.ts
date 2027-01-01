import { isDeploymentDomainAttachedV1, type DeploymentReceiptFactsV1 } from '@happier-dev/deployments';
import { readDeploymentDomainServingUrlV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { deploymentDomainAttention, type DomainAttention, type DomainItem } from './deploymentDomainAttention';

type LiveDomain = Pick<DomainItem, 'domain' | 'content' | 'health'>;

type LiveReceipt = Readonly<{
  deployment: Readonly<{ targetLinkId: string; state: string }>;
  content: Readonly<{
    platform?: unknown;
    sourceIntent?: Readonly<{
      kind: string;
      primaryService?: string;
      compose?: Readonly<{ primaryService?: string }>;
    }>;
  }>;
  facts: Pick<DeploymentReceiptFactsV1, 'urls'>;
}>;

/** The address a serving receipt is reached at, and what its Domain still needs from the person (null: nothing). */
export type DeploymentLiveAddress = Readonly<{
  url: string;
  attention: DomainAttention | null;
  /** The Domain behind an address, for its own recovery (Check again); a provider's observed URL has none. */
  domain: Readonly<{ id: string; revision: number; targetLinkId: string; preferCertificate: boolean;
    /** The service that answers here; null where a provider does. */
    service: string | null;
    /** Another service than the named primary answers here: it is reachable, but it is not where the app signs in. */
    otherService: boolean }> | null;
}>;

/** A version that runs: verified healthy, or running without a health check (the receipt's own notice says so). */
function servesLive(receipt: LiveReceipt): boolean {
  return receipt.deployment.state === 'succeeded' || receipt.deployment.state === 'running_unverified';
}

/** Whether the receipt page reads current Domains for this receipt's address; the same rule the resolver applies. */
export function deploymentLiveAddressDemand(receipt: LiveReceipt | null, serving: boolean): boolean {
  return serving && receipt !== null && servesLive(receipt) && !receipt.facts.urls?.[0];
}

/**
 * The address a serving receipt is live at: a platform's observed URL, else a current Domain that routes its
 * runtime link. A native app's primary service leads; without a Domain for it, or when the definition names none
 * (a pasted Compose file), another service's Domain is the address. Both pages read it here, once.
 */
export function resolveDeploymentLiveAddress(
  receipt: LiveReceipt,
  domains: readonly LiveDomain[],
  /** The receipt is its runtime link's active deployment; a historical receipt never borrows current Domains. */
  serving: boolean,
): DeploymentLiveAddress | null {
  if (!serving || !servesLive(receipt)) return null;
  const observed = receipt.facts.urls?.[0];
  if (observed) return { url: observed, attention: null, domain: null };
  const routed = domains.filter(
    (item) => routesReceipt(receipt, item) && (item.domain.state === 'active' || item.domain.state === 'warning'),
  );
  const primaryService = primaryServiceOf(receipt);
  const isOther = (item: LiveDomain) => primaryService !== undefined && item.content.target.kind !== 'provider'
    && item.content.target.service !== primaryService;
  const domain = routed.find((item) => !isOther(item)) ?? routed[0];
  const url = domain ? readDeploymentDomainServingUrlV1(domain.content) : null;
  if (!domain || !url) return null;
  // A Domain that needs a look is still the address, but it is not plainly live: the Domains row's own line travels with it.
  return { url, attention: deploymentDomainAttention(domain, domain.domain.state, true),
    domain: { service: domain.content.target.service ?? null, id: domain.domain.id, revision: domain.domain.revision, targetLinkId: domain.domain.targetLinkId,
      preferCertificate: domain.health?.needsYou?.cause === 'certificate', otherService: isOther(domain) } };
}

/**
 * Whether a serving receipt has an address to wait for while it has none: a platform reports one, and a native
 * release is reached only through a Domain routed to one of its services. Without either (a database on a Machine)
 * there is no address coming, so no surface says "not available yet".
 */
export function deploymentAddressExpected(receipt: LiveReceipt, domains: readonly LiveDomain[], serving: boolean): boolean {
  if (!serving || !servesLive(receipt)) return false;
  if (receipt.content.platform || receipt.facts.urls?.[0]) return true;
  // A Domain that failed or is being removed is not on its way; its own row says so.
  return domains.some((item) => routesReceipt(receipt, item) && item.domain.state !== 'failed' && item.domain.state !== 'removing');
}

function primaryServiceOf(receipt: LiveReceipt): string | undefined {
  const intent = receipt.content.sourceIntent;
  return intent?.kind === 'repository' ? intent.compose?.primaryService : intent?.primaryService;
}

/** A Domain attached to this receipt's runtime link that routes the platform, or one of its services, in any state. */
function routesReceipt(receipt: LiveReceipt, item: LiveDomain): boolean {
  if (!isDeploymentDomainAttachedV1(item.domain, { runtimeTargetLinkId: receipt.deployment.targetLinkId })) return false;
  if (receipt.content.platform) return item.content.target.kind === 'provider';
  return item.content.target.service !== undefined;
}

/** The address as people say it: no scheme, no trailing slash. */
export function formatDeploymentLiveAddress(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}
