import { isExactHostedImage } from '../docker/hosted-images.mjs';
import { formatPublicReleaseChannel, normalizePublicReleaseChannel, resolvePublicReleaseSourceRef } from './lib/public-release-rings.mjs';

const hosted = {
  'hosted-server': { component: 'server', services: ['api', 'worker'], registries: 'ghcr' },
  'hosted-ui': { component: 'ui', services: ['ui'], registries: 'dockerhub,ghcr' },
};

export function projectDeliveryGraphInputs(request) {
  const { product, sourceSha, environment } = request;
  const ring = normalizePublicReleaseChannel(environment);
  if (!ring) throw new Error('[release] delivery requires a release channel');
  const channel = formatPublicReleaseChannel(ring);
  if (Object.hasOwn(hosted, product)) {
    if (request.validatedSourceSha !== sourceSha) throw new Error('[release] hosted deploy requires the exact validated candidate');
    const { component, registries, services } = hosted[product];
    return { component, environment, docker: {
      channel, sourceRef: sourceSha, registries, hostedServices: services.join(','),
      serverVersion: request.serverVersion || '',
      cliVersion: '', pushLatest: true, buildRelay: false, buildDevBox: false, buildSqliteHelper: false,
    } };
  }
  if (product === 'docker') {
    if (request.rehearsal) return { docker: {
      channel, sourceRef: sourceSha, registries: 'ghcr', hostedServices: 'ui',
      serverVersion: '', cliVersion: '', pushLatest: false,
      buildRelay: false, buildDevBox: false, buildSqliteHelper: true, buildVoiceBridge: true,
    } };
    const publicationRing = channel === 'dev' || channel === 'alpha' ? ring : 'stable';
    return { docker: {
      channel: formatPublicReleaseChannel(publicationRing), sourceRef: resolvePublicReleaseSourceRef(publicationRing),
      promotionSourceRef: request.promotionSourceRef,
      registries: 'dockerhub,ghcr', hostedServices: '',
      serverVersion: request.serverVersion || '', cliVersion: request.cliVersion || '',
      pushLatest: request.pushLatest, buildRelay: request.buildRelay, buildDevBox: request.buildDevBox,
      buildSqliteHelper: request.buildSqliteHelper,
    } };
  }
  if (product === 'homebrew') {
    if (!request.cliVersion) throw new Error('[release] Homebrew requires the verified CLI version');
    return { cliVersion: request.cliVersion };
  }
  return { environment, forceDeploy: request.forceDeploy };
}

export function projectDeployNodeRequest(node, request) {
  const { component, services } = hosted[node.product];
  const result = request.dependencies?.[`${node.product}:image`];
  if (result?.sourceSha !== request.sourceSha) throw new Error('[release] hosted image result requires the admitted source');
  const images = result.images ?? {};
  if (Object.keys(images).length !== services.length
      || services.some((service) => !isExactHostedImage(service, images[service], { requireDigest: true }))) {
    throw new Error('[release] hosted deploy requires the exact digest for each selected service');
  }
  return { environment: request.environment, component, images };
}
