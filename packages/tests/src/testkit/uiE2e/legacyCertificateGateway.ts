import { createStrictHomeGatewayFixture } from '../tls/strictHomeGateway';
import { connectToStrictHomeGateway } from '../tls/strictHomeGatewayClient';

const gatewayPeer = '127.0.0.1';

export const legacyCertificateGatewayHomeEnv = {
  HAPPIER_SERVER_TRUST_PROXY: gatewayPeer,
  HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: 'subject_cn',
  HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: 'legacy_headers',
} as const;

export async function startLegacyCertificateGateway(homeUrl: string, webPort: number) {
  const gateway = await createStrictHomeGatewayFixture({
    listenAddress: gatewayPeer,
    host: 'localhost',
    homeUrl,
    ordinaryHomeUrl: homeUrl,
    webUrl: `http://${gatewayPeer}:${webPort}`,
    nginxForwardedFormat: 'legacy_headers',
  });
  const origin = gateway.origins.optional;
  const { chainPath, keyPath } = gateway.identities.A;
  return {
    origin,
    serverCaPath: gateway.serverCaPath,
    stop: gateway.stop,
    async enrollAccount() {
      const client = await connectToStrictHomeGateway(gateway, 'optional', 'A');
      const enrollment = await client.send(`${origin}/v1/auth/mtls`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provisionPlain: true }),
      });
      return enrollment.status;
    },
    clientCertificates: [{ origin, certPath: chainPath, keyPath }],
  };
}
