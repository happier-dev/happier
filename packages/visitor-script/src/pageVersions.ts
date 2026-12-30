import { PAGE_EDITOR_PICTURE_EVENT, PAGE_EDITOR_PICTURE_KEY } from '@happier-dev/protocol/browser/control/pageEditorPicture';
import { deploymentPageAssetUrl, deploymentPageEnvironmentFromAnswer, deploymentPageFileBase, deploymentPageFileName } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { DeploymentPageEditRevisionV1Schema, type DeploymentPageEditRevisionV1 } from '@happier-dev/protocol/deployments/deploymentPageEditsV1';
import { browserTrackingRefused, createDeploymentVersions, type AnalyticsVersionContext, type createAnalyticsClient } from '@happier-dev/analytics';
import { createPageEditLoader, type PageEditResult, type PageEditSelection } from './pageEdits.js';

type Analytics = ReturnType<typeof createAnalyticsClient>;
type Consent = 'allowed' | 'refused' | 'unknown';
type VersionContext = ReadonlyMap<string, AnalyticsVersionContext>;
type VersionOutcome = 'assigned' | 'shown' | 'couldnt_show';

export function initBrowserPageVersions(options: {
  document: Document;
  endpoint: string;
  assetOrigin: string;
  declaredConsent: string | null;
  client?: Analytics;
}) {
  const environmentId = deploymentPageEnvironmentFromAnswer(options.endpoint);
  const endpoint = new URL(options.endpoint);
  const publisherPath = endpoint.pathname.split('/v1/deployments/environments/')[0];
  const homeScope = { homeUrl: endpoint.origin + publisherPath, environmentId: environmentId ?? '' };
  const assetScope = { homeUrl: options.assetOrigin === endpoint.origin ? homeScope.homeUrl : options.assetOrigin, environmentId: homeScope.environmentId };

  function deliveryAddress(address: string): string {
    if (!environmentId || assetScope.homeUrl === homeScope.homeUrl) return address;
    const filename = deploymentPageFileName(address, homeScope);
    return filename ? new URL(filename, deploymentPageFileBase(assetScope)).href : address;
  }
  const versions = createDeploymentVersions({ endpoint: options.endpoint });
  const { client } = options;
  let active: AbortController | undefined;
  let context: VersionContext = new Map();

  function consent(): Consent {
    if (client ? !client.isTrackingAllowed() : browserTrackingRefused()) return 'refused';
    if (options.declaredConsent === 'refused' || options.declaredConsent === 'allowed') return options.declaredConsent;
    return 'unknown';
  }

  function outcome(id: string, value: VersionOutcome) {
    const target = context.get(id);
    if (target?.kind === 'flag' && target.key === PAGE_EDITOR_PICTURE_KEY && value !== 'assigned') {
      options.document.dispatchEvent(new CustomEvent(PAGE_EDITOR_PICTURE_EVENT, { detail: value }));
      return;
    }
    if (target?.kind !== 'test') return;
    const versionContext = [...context.values()].map(entry => entry === target ? { ...target, outcome: value } : entry);
    client?.capture('$version', undefined, { versionContext });
  }

  function report(result: PageEditResult) {
    if (result.status === 'shown' || result.status === 'couldnt_show') outcome(result.id, result.status);
    if (result.status === 'event_missing') {
      client?.capture('$version_event_missing', { ruleId: result.ruleId, path: options.document.location.pathname });
    }
  }

  const loader = createPageEditLoader({
    document: options.document,
    assetScope,
    trackingAllowed: () => !!client && consent() !== 'refused',
    capture: name => client?.capture(name),
    report,
  });

  function end() {
    active?.abort();
    active = undefined;
    context = new Map();
    void loader.apply([]);
  }

  async function begin(path: string) {
    end();
    const view = new AbortController();
    active = view;
    const viewConsent = consent();
    try {
      const answer = await versions.load({ path, consent: viewConsent, signal: view.signal });
      if (view.signal.aborted || !answer) return;

      const entries = answer.versions.map(version => ({
        version,
        id: JSON.stringify([version.key, version.revision, version.versionId]),
      }));
      const versionContext = new Map<string, AnalyticsVersionContext>();
      for (const { id, version } of entries) {
        const assignment = viewConsent === 'allowed' ? version.assignment : undefined;
        if (assignment) {
          versionContext.set(id, {
            kind: 'test', testId: assignment.testId, round: assignment.round, allocationRevision: assignment.allocationRevision,
            version: version.versionId, visitorId: assignment.visitorId,
          });
        } else {
          versionContext.set(id, { kind: 'flag', key: version.key, revision: version.revision, version: version.versionId });
        }
      }
      context = versionContext;
      for (const [id, entry] of versionContext) if (entry.kind === 'test') outcome(id, 'assigned');

      const files = new Map<string, Promise<DeploymentPageEditRevisionV1 | undefined>>();
      async function loadRevision(address: string) {
        const url = environmentId && deploymentPageAssetUrl(deliveryAddress(address), assetScope, 'application/json');
        if (!url) return undefined;
        let file = files.get(url);
        if (!file) {
          file = fetch(url, { credentials: 'omit', redirect: 'error', signal: view.signal }).then(async response => {
            if (!response.ok) return undefined;
            const parsed = DeploymentPageEditRevisionV1Schema.safeParse(await response.json());
            if (!parsed.success) return undefined;
            const revision = parsed.data;
            return {
              ...revision,
              ...(revision.css ? { css: deliveryAddress(revision.css) } : {}),
              ...(revision.script ? { script: deliveryAddress(revision.script) } : {}),
              edits: revision.edits.map(edit => edit.kind === 'image' ? { ...edit, src: deliveryAddress(edit.src) }
                : edit.kind === 'insert' && edit.part.kind === 'image'
                  ? { ...edit, part: { ...edit.part, src: deliveryAddress(edit.part.src) } } : edit),
            };
          });
          files.set(url, file);
        }
        return file;
      }

      const selected = await Promise.all(entries.map(async ({ id, version }): Promise<PageEditSelection | undefined> => {
        if (version.value.kind !== 'page') return undefined;
        const revision = await loadRevision(version.value.address).catch(() => undefined);
        if (!revision) {
          if (!view.signal.aborted) outcome(id, 'couldnt_show');
          return undefined;
        }
        return { id, revision };
      }));
      if (view.signal.aborted) return;
      await loader.apply(selected.filter(selection => selection !== undefined));
    } catch {
      // The unmodified page remains available if the version owner or delivery cannot be reached.
    }
  }

  return {
    begin,
    end,
    readVersionContext: () => [...context.values()],
    dispose() {
      end();
      loader.dispose();
    },
  };
}
