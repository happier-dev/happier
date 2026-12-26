import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { normalizePublicReleaseChannel, resolveNpmDistTagForChannel } from './lib/public-release-rings.mjs';
import { parsePluginSelection, selectPluginVersions } from './plugin-publication.mjs';
import { resolveNpmReleaseInputs } from './resolve-npm-release-inputs.mjs';

const enabled = (value) => value === true || value === 'true';
const binaryProducts = { cli: 'Cli', stack: 'Stack', server: 'Server' };

export function selectNpmGraphTargets({ plan, environment: channel, publishChannelsProtocol: channels }) {
  const rolling = channel === 'dev' || channel === 'alpha';
  const publishPlugins = rolling ? [] : parsePluginSelection(plan.publish_plugins ?? []);
  const resumeComplete = enabled(plan.resume_npm_complete);
  // Alpha has no bump plan to ask: every alpha carries the SDK packages beside its CLI.
  const alphaSdks = channel === 'alpha' && !resumeComplete;
  const publishPluginSdk = alphaSdks || (!rolling && enabled(plan.publish_plugin_sdk));
  const publishSdk = alphaSdks || (!rolling && enabled(plan.publish_sdk));
  const publishChannelsProtocol = !rolling && enabled(channels);
  const publish = {
    cli: rolling ? !resumeComplete : !resumeComplete && enabled(plan.publish_cli),
    stack: !rolling && !resumeComplete && enabled(plan.publish_stack),
    server: !rolling && !resumeComplete && enabled(plan.publish_server),
  };
  if (!Object.values(publish).some(Boolean) && !publishPluginSdk && !publishSdk
      && !publishChannelsProtocol && publishPlugins.length === 0) return null;
  return { publish, publishPluginSdk, publishSdk, publishChannelsProtocol, publishPlugins };
}

export function projectNpmGraphInputs(request, targets = selectNpmGraphTargets(request)) {
  if (!targets) return null;
  const { plan, candidates, environment: channel, sourceSha } = request;
  const { publish, publishPluginSdk, publishSdk, publishChannelsProtocol, publishPlugins } = targets;
  // The npm job allocates alpha SDK versions from what npm already has.
  if (channel !== 'alpha' && ((publishPluginSdk && !plan.plugin_sdk_version) || (publishSdk && !plan.sdk_version))) {
    throw new Error('[release] npm publication requires the admitted SDK version');
  }

  const versions = {};
  for (const product of Object.keys(binaryProducts)) {
    if (!publish[product]) continue;
    const candidate = candidates?.[product];
    if (candidate?.verified !== true || candidate.sourceSha !== sourceSha || !candidate.version) {
      throw new Error(`[release] npm publication requires the exact verified ${product} candidate`);
    }
    versions[`${product}Version`] = candidate.version;
  }

  return {
    ...resolveNpmReleaseInputs({
      channel, npmTag: resolveNpmDistTagForChannel(normalizePublicReleaseChannel(channel)),
      sourceRef: 'auto', authorizedSha: sourceSha, publishCli: publish.cli, publishStack: publish.stack,
      publishServer: publish.server, publishPluginSdk, publishSdk, publishChannelsProtocol, publishPlugins,
    }),
    ...Object.fromEntries(Object.entries(binaryProducts).map(([id, suffix]) => [`publish${suffix}`, publish[id]])),
    ...versions,
    publishPluginSdk, publishSdk, publishChannelsProtocol, publishPlugins,
    pluginSdkVersion: (publishPluginSdk && plan.plugin_sdk_version) || '',
    sdkVersion: (publishSdk && plan.sdk_version) || '',
    pluginVersions: selectPluginVersions(request.pluginVersions ?? {}, publishPlugins),
    approvePublicSdkRelease: request.approvePublicSdkRelease === true,
    ...(request.publicSdkApproval && { publicSdkApproval: request.publicSdkApproval }),
    sourceContractsResult: request.sourceContractsResult ?? '',
    promotionSourceRef: plan.source_ref,
    launcherRunId: (publish.cli || publish.stack) ? request.launcherRunId || '' : '',
  };
}

export function admitNpmGraphResult(inputs, results) {
  // The npm job names why it left the SDK packages out; its other packages still have to be there.
  const sdksAdmitted = !results.public_sdk_refusal;
  const packages = {
    cli: inputs.publishCli && inputs.cliVersion,
    stack: inputs.publishStack && inputs.stackVersion,
    server_runner: inputs.publishServer && inputs.serverVersion,
    plugin_sdk: sdksAdmitted && inputs.publishPluginSdk && (inputs.pluginSdkVersion || true),
    plugin_ui: sdksAdmitted && inputs.publishPluginSdk && (inputs.pluginSdkVersion || true),
    sdk: sdksAdmitted && inputs.publishSdk && (inputs.sdkVersion || true),
    channels_protocol: inputs.publishChannelsProtocol && true,
  };
  for (const [id, version] of Object.entries(packages)) {
    if (!version) continue;
    if (results[`${id}_result`] !== 'success' || !results[`${id}_version`]
        || (version !== true && results[`${id}_version`] !== version)
        || !results[`${id}_integrity`]?.startsWith('sha512-')) {
      throw new Error(`[release] npm ${id} publication did not return its admitted version and integrity`);
    }
  }
  const plugins = JSON.parse(results.plugins_json || '[]');
  for (const id of inputs.publishPlugins) {
    const record = plugins.find((plugin) => plugin.id === id);
    if (record?.result !== 'success' || !record.version || !record.integrity?.startsWith('sha512-')
        || (inputs.pluginVersions[id] && inputs.pluginVersions[id] !== record.version)) {
      throw new Error(`[release] npm ${id} publication did not return its admitted version and integrity`);
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { CHANNEL: environment, PLAN_JSON, GITHUB_OUTPUT } = process.env;
  const targets = selectNpmGraphTargets({ plan: JSON.parse(PLAN_JSON), environment });
  appendFileSync(GITHUB_OUTPUT, `targets=${JSON.stringify(targets)}\n`);
}
