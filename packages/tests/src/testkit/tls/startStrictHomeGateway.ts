import { parseArgs } from 'node:util';

import { createStrictHomeGatewayFixture } from './strictHomeGateway';

const { values } = parseArgs({
  options: {
    kind: { type: 'string', default: 'nginx' },
    home: { type: 'string' },
    'ordinary-home': { type: 'string' },
    web: { type: 'string' },
    'ordinary-web': { type: 'string' },
    host: { type: 'string' },
    'listen-address': { type: 'string' },
    port: { type: 'string' },
  },
});
if (!values.home || !values['ordinary-home']
  || (values.kind !== 'nginx' && values.kind !== 'caddy' && values.kind !== 'traefik')) {
  throw new Error('Provide --kind nginx|caddy|traefik --home <source Home URL> --ordinary-home <control Home URL>');
}

const stopController = new AbortController();
const requestStop = () => stopController.abort();
process.once('SIGINT', requestStop);
process.once('SIGTERM', requestStop);
process.stdin.once('end', requestStop);
process.stdin.resume();

try {
  const gateway = await createStrictHomeGatewayFixture({
    kind: values.kind,
    homeUrl: values.home,
    ordinaryHomeUrl: values['ordinary-home'],
    webUrl: values.web,
    ordinaryWebUrl: values['ordinary-web'],
    host: values.host,
    listenAddress: values['listen-address'],
    protectedPort: values.port ? Number(values.port) : undefined,
  });
  try {
    console.log(JSON.stringify({
      fixturePid: process.pid,
      origins: gateway.origins,
      images: gateway.images,
      serverCaPath: gateway.serverCaPath,
      passwordFile: gateway.passwordFile,
      malformedPkcs12Path: gateway.malformedPkcs12Path,
      identities: gateway.identities,
      observationsContainer: gateway.observationsContainer,
    }, null, 2));
    if (!stopController.signal.aborted) {
      await new Promise<void>((resolve) => stopController.signal.addEventListener('abort', () => resolve(), { once: true }));
    }
  } finally {
    await gateway.stop();
  }
} finally {
  process.removeListener('SIGINT', requestStop);
  process.removeListener('SIGTERM', requestStop);
  process.stdin.removeListener('end', requestStop);
  process.stdin.pause();
}
