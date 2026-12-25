import { describe, expect, it } from 'vitest';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  createDeploymentReceiptHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { projectDeploymentReceiptFactsV1 } from '@happier-dev/deployments';
import {
  deploymentAddressExpected,
  deploymentLiveAddressDemand,
  resolveDeploymentLiveAddress,
} from './deploymentLiveAddressFacts';

const domain = (
  targetLinkId: string,
  state: 'active' | 'warning',
  needsYou: unknown = null,
) =>
  ({
    domain: {
      v: 1 as const,
      id: 'shop-domain',
      environmentId: 'environment',
      targetLinkId,
      revision: 1,
      state,
      contentArtifactId: 'domain-content',
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
      createdByAccountId: 'account-owner',
      createdAtMs: 1,
      updatedAtMs: 1,
    },
    title: 'shop.example.test',
    content: {
      hostname: 'shop.example.test',
      target: { service: 'app', containerPort: 3000 },
    },
    health: needsYou
      ? {
          availability: 'observed',
          unavailableReason: null,
          observedAt: 1,
          vantage: 'outside',
          certificate: { state: 'not_checked', expiresAt: null },
          needsYou,
        }
      : undefined,
  }) as unknown as Parameters<typeof resolveDeploymentLiveAddress>[1][number];

const serving = (state: 'succeeded' | 'running_unverified' | 'failed') => {
  const header = createDeploymentReceiptHeaderV1({ state });
  const receipt = createDeploymentReceiptDetailV1({
    deployment: { ...header, contentArtifactId: header.contentArtifactId ?? 'artifact-receipt' },
  });
  return { ...receipt, facts: projectDeploymentReceiptFactsV1(receipt) };
};

describe('the live address (FIRST-DEPLOY-URL-1112, DEPLOY-ACCEPT-143 A1/A2)', () => {
  it('uses the platform target Domain when workers.dev supplies no address', () => {
    const base = serving('succeeded');
    const receipt = { ...base, content: { platform: {} }, facts: { ...base.facts, urls: [] } };
    const providerDomain = { ...domain(receipt.deployment.targetLinkId, 'active'),
      content: { hostname: 'shop.example.test', target: { kind: 'provider' as const } } };
    expect(deploymentLiveAddressDemand(receipt, true)).toBe(true);
    expect(resolveDeploymentLiveAddress(receipt, [providerDomain], true)?.url).toBe('https://shop.example.test/');
    expect(resolveDeploymentLiveAddress(receipt, [domain(receipt.deployment.targetLinkId, 'active')], true)).toBeNull();
    const addressed = { ...receipt, facts: { ...receipt.facts, urls: ['https://app.actual.workers.dev'] } };
    expect(deploymentLiveAddressDemand(addressed, true)).toBe(false);
    expect(resolveDeploymentLiveAddress(addressed, [providerDomain], true)?.url).toBe('https://app.actual.workers.dev');
  });

  it('serves at the Domain of an app whose definition names no primary service', () => {
    // A Compose file pasted in the App is stored without a primary service.
    const base = serving('running_unverified');
    const receipt = { ...base, content: { sourceIntent: { kind: 'stored' } } };
    const link = receipt.deployment.targetLinkId;
    const web = { ...domain(link, 'active'),
      content: { hostname: 'web.example.test', target: { service: 'web', containerPort: 80 } } };
    const telemetry = { ...domain(link, 'active'),
      content: { hostname: 'telemetry.example.test', target: { kind: 'telemetry' as const } } };
    expect(resolveDeploymentLiveAddress(receipt, [telemetry, web], true)?.url).toBe('https://web.example.test/');
    expect(deploymentAddressExpected(receipt, [web], true)).toBe(true);
    // A telemetry endpoint is not where people reach the app.
    expect(resolveDeploymentLiveAddress(receipt, [telemetry], true)).toBeNull();
    expect(deploymentAddressExpected(receipt, [telemetry], true)).toBe(false);
  });

  it("leads with the primary service's Domain and uses another service's when the primary has none", () => {
    const receipt = serving('succeeded');
    const primary = domain(receipt.deployment.targetLinkId, 'active');
    const admin = { ...primary, content: { hostname: 'admin.example.test', target: { service: 'admin', containerPort: 8080 } } };
    expect(resolveDeploymentLiveAddress(receipt, [admin, primary], true)?.url).toBe('https://shop.example.test/');
    expect(resolveDeploymentLiveAddress(receipt, [admin], true)?.url).toBe('https://admin.example.test/');
    expect(deploymentAddressExpected(receipt, [admin], true)).toBe(true);
  });

  it.each(['succeeded', 'running_unverified'] as const)(
    'reads one serving %s receipt as live for every surface',
    (state) => {
      const receipt = serving(state);
      // The receipt page reads Domains only when this says so; the Overview resolves from the same answer.
      expect(deploymentLiveAddressDemand(receipt, true)).toBe(true);
      expect(
        resolveDeploymentLiveAddress(
          receipt,
          [domain(receipt.deployment.targetLinkId, 'active')],
          true,
        )?.url,
      ).toBe('https://shop.example.test/');
    },
  );

  it('is never live for a receipt that does not serve or did not succeed', () => {
    const failed = serving('failed');
    expect(deploymentLiveAddressDemand(failed, true)).toBe(false);
    expect(
      resolveDeploymentLiveAddress(
        failed,
        [domain(failed.deployment.targetLinkId, 'active')],
        true,
      ),
    ).toBeNull();
    const historical = serving('succeeded');
    expect(deploymentLiveAddressDemand(historical, false)).toBe(false);
    expect(
      resolveDeploymentLiveAddress(
        historical,
        [domain(historical.deployment.targetLinkId, 'active')],
        false,
      ),
    ).toBeNull();
  });

  it("carries a warning Domain's state and cause instead of reading it as plainly live", () => {
    const receipt = serving('succeeded');
    const healthy = resolveDeploymentLiveAddress(
      receipt,
      [domain(receipt.deployment.targetLinkId, 'active')],
      true,
    );
    expect(healthy?.attention).toBeNull();
    const warning = resolveDeploymentLiveAddress(
      receipt,
      [
        domain(receipt.deployment.targetLinkId, 'warning', {
          cause: 'dns',
          reason: 'dns_missing',
          vantage: 'outside',
        }),
      ],
      true,
    );
    expect(warning?.url).toBe('https://shop.example.test/');
    expect(warning?.attention?.variant).not.toBeUndefined();
    // The lifecycle word and the health cause speak together.
    expect(warning?.attention?.label).toContain('Needs a look');
    expect(warning?.attention?.label).toContain('DNS');
  });

  it('expects an address only where one is coming: a platform, or a Domain routed to this service', () => {
    // A database on a Machine with no Domain has no address to wait for (PAGE-ACCEPT-176 P6).
    const native = serving('succeeded');
    expect(deploymentAddressExpected(native, [], true)).toBe(false);
    const active = domain(native.deployment.targetLinkId, 'active');
    const settingUp = { ...active, domain: { ...active.domain, state: 'pending' } } as unknown as typeof active;
    expect(deploymentAddressExpected(native, [settingUp], true)).toBe(true);
    expect(deploymentAddressExpected(native, [domain('another-link', 'active')], true)).toBe(false);
    const base = serving('succeeded');
    const platform = { ...base, content: { platform: {} }, facts: { ...base.facts, urls: [] } };
    expect(deploymentAddressExpected(platform, [], true)).toBe(true);
    // A historical receipt never waits for an address.
    expect(deploymentAddressExpected(platform, [], false)).toBe(false);
  });
});
