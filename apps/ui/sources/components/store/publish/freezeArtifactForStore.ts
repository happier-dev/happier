import { PROMPT_DOC_ARTIFACT_KIND_V2, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readCrewArtifactV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { projectPortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { readCrewPublicationSources } from './readCrewPublicationSources';
import { portableSetupOmissionLabel } from '@/components/profiles/portableSetupOmissionLabel';
import { freezeWave2StoreArtifactContentV1, getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import {
  projectBotTemplateArtifactHeaderV1,
  projectBotTemplateReleaseV1,
  readBotTemplateArtifactV1,
  type BotTemplateArtifactV1,
} from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { encodeBase64 } from '@/encryption/base64';
import { decodeRegistryAssetPackBodyV1, freezeRegistryWorkflowV1, freezeStoreWorkflowAutomationV1,
  hashRegistryCopyContentV1, isWave2CommunityArtifactKindV1, readStoreWorkflowPromptCandidatesV1, StorePublishedAsV1Schema, type StorePublishedAsV1, type StoreWorkflowAutomationV1 } from '@happier-dev/protocol/registries';
import { parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { retargetWorkflowDefinitionArtifactHeaderV1, WorkflowDefinitionArtifactBodyV1ReadSchema,
  WorkflowDefinitionArtifactHeaderV1ReadSchema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1,
  type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { listWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerActions';
import { accountWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerQuery';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { StorePublication } from './storePublication';

const sharedUtf8Encoder = new TextEncoder();

function readOwnedWorkflow(artifact: DecryptedArtifact | null | undefined) {
  if (artifact?.access !== 'owner' || typeof artifact.body !== 'string') return null;
  const header = WorkflowDefinitionArtifactHeaderV1ReadSchema.parse(artifact.rawHeader);
  const { definition } = WorkflowDefinitionArtifactBodyV1ReadSchema.parse(JSON.parse(artifact.body));
  return { definition, metadata: header.metadata };
}

async function freezeWorkflow(account: LazyActionAccountContext, artifact: DecryptedArtifact, version: string, signal: AbortSignal) {
  const root = readOwnedWorkflow(artifact);
  if (!root) return null;
  const members: { sourceRef: string; key: string; title: string; definition: WorkflowDefinitionV1 }[] = [];
  const promptCandidates = new Set<string>();
  const automations: StoreWorkflowAutomationV1[] = [];
  const visited = new Map<string, 'visiting' | 'included'>();

  async function visit(artifactId: string, workflow: NonNullable<ReturnType<typeof readOwnedWorkflow>>, memberKey?: string) {
    visited.set(artifactId, 'visiting');
    for (const id of readStoreWorkflowPromptCandidatesV1(workflow.definition)) promptCandidates.add(id);
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(workflow.definition))) {
      if (block.kind !== 'workflow') continue;
      const ref = parseWorkflowDefinitionRefV1(block.workflowRef);
      if (ref?.kind === 'plugin' || ref?.kind === 'builtin') continue;
      if (ref?.kind !== 'artifact' || visited.get(ref.artifactId) === 'visiting') return false;
      if (visited.has(ref.artifactId)) continue;
      const child = readOwnedWorkflow(await account.readArtifact(ref.artifactId, { fresh: true, ownerOnly: true, signal }));
      if (!child) return false;
      // The public key is bundle-local. Traversal order keeps a retried freeze byte-identical.
      const key = `00000000-0000-8000-8000-${visited.size.toString(16).padStart(12, '0')}`;
      if (!await visit(ref.artifactId, child, key)) return false;
      members.push({ sourceRef: ref.artifactId, key, title: child.metadata.title, definition: child.definition });
    }

    // A Session's rules are not part of the published Workflow.
    const sets = accountWorkflowTriggerSets(await listWorkflowTriggerSets({ workflow: artifactId }, { accountLifetime: account.accountLifetime, signal }));
    const existing = workflow.metadata.storeCopy?.automations ?? [];
    if (sets.length === 0) {
      automations.push(...existing.map(recipe => ({ ...recipe, ...(memberKey ? { memberKey } : {}) })));
    }
    for (const set of sets) {
      const recipe = freezeStoreWorkflowAutomationV1({ name: set.name || workflow.metadata.title, memberKey, triggers: set.triggers });
      if (recipe) automations.push(recipe);
    }
    visited.set(artifactId, 'included');
    return true;
  }

  if (!await visit(artifact.id, root)) return null;
  const prompts: NonNullable<Parameters<typeof freezeRegistryWorkflowV1>[0]['prompts']> = [];
  for (const sourceRef of promptCandidates) {
    const prompt = await account.readArtifact(sourceRef, { fresh: true, ownerOnly: true, signal });
    if (prompt?.access !== 'owner' || prompt.rawHeader?.kind !== PROMPT_DOC_ARTIFACT_KIND_V2 || typeof prompt.body !== 'string') continue;
    const { title } = PromptDocArtifactHeaderV1Schema.parse(prompt.rawHeader);
    const { markdown } = PromptDocBodyV1Schema.parse(JSON.parse(prompt.body));
    // A surviving Prompt keeps its public member key when another reference is added, removed, or reordered.
    const digest = hashRegistryCopyContentV1([artifact.id, sourceRef]);
    const key = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
    prompts.push({ sourceRef, key, title, markdown });
  }
  return freezeRegistryWorkflowV1({ version, definition: root.definition, members, prompts, automations });
}

function readArtifactPublishedAs(header: Readonly<Record<string, unknown>>): StorePublishedAsV1 | undefined {
  const metadata = header.metadata;
  const candidate = metadata && typeof metadata === 'object' && 'publishedAs' in metadata
    ? (metadata as Record<string, unknown>).publishedAs
    : header.publishedAs;
  const parsed = StorePublishedAsV1Schema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/** Record source-item publication identity on the owning Artifact so later edits publish the next version. */
export async function recordArtifactPublishedAs(
  scope: ServerAccountScope,
  artifactId: string,
  publishedAs: StorePublishedAsV1,
  signal?: AbortSignal,
): Promise<boolean> {
  const valid = StorePublishedAsV1Schema.parse(publishedAs);
  const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
  try {
    const artifact = await account.readArtifact(artifactId, { fresh: true, ownerOnly: true, signal });
    if (!artifact || artifact.access !== 'owner' || !artifact.rawHeader || artifact.body === undefined || artifact.headerVersion === undefined || artifact.bodyVersion === undefined) {
      return false;
    }
    const rawHeader = artifact.rawHeader;
    const expectedRevision = { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion };
    let nextHeader: Record<string, unknown>;
    if (rawHeader.kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1) {
      const { revision } = retargetWorkflowDefinitionArtifactHeaderV1({
        artifactId,
        header: rawHeader,
        expectedRevision,
        nextRevision: { headerVersion: artifact.headerVersion + 1, bodyVersion: artifact.bodyVersion + 1 },
      });
      nextHeader = { ...rawHeader, revision, metadata: { ...(rawHeader.metadata as Record<string, unknown>), publishedAs: valid } };
    } else {
      nextHeader = { ...rawHeader, publishedAs: valid };
    }
    const result = await account.updateArtifactDocument({
      artifactId,
      expectedRevision,
      header: nextHeader,
      ...(rawHeader.kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 ? { body: artifact.body } : {}),
      signal,
    }, artifact);
    return result.ok;
  } finally {
    account.dispose();
  }
}

/** Freeze exactly the saved revision in the Account that opened Share. */
export async function freezeArtifactForStore(
  scope: ServerAccountScope, artifactId: string, signal: AbortSignal,
): Promise<Readonly<{ name: string; publication: StorePublication; publishedAs?: StorePublishedAsV1 }> | null> {
  const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
  try {
    const artifact = await account.readArtifact(artifactId, { fresh: true, ownerOnly: true, signal });
    const header = artifact?.rawHeader;
    if (!artifact || artifact.access !== 'owner' || !header || artifact.bodyVersion === undefined) return null;
    const policy = getArtifactKindPolicyV1(typeof header.kind === 'string' ? header.kind : null);
    if (!policy.storePublishAllowed) return null;
    const { registryKind } = policy;
    const body = artifact.body;
    const version = String(artifact.bodyVersion);
    let removed: StorePublication['removed'];
    let crewFacts: StorePublication['crew'];
    let payload: StorePublication['payload'] | null;
    if (registryKind === 'workflow') {
      payload = await freezeWorkflow(account, artifact, version, signal);
    } else if (registryKind === 'designTemplate' || registryKind === 'designSystem' || registryKind === 'asset') {
      const bytes = body && typeof body === 'object'
        ? await account.readArtifactBinary(artifactId, body, signal, artifact) : undefined;
      if (registryKind === 'asset') {
        payload = decodeRegistryAssetPackBodyV1(bytes ?? sharedUtf8Encoder.encode(typeof body === 'string' ? body : ''));
      } else {
        const { freezePublishedDesignArtifactV1 } = await import('@happier-dev/plugins-design/published-content');
        const contentBase64 = encodeBase64(freezePublishedDesignArtifactV1(registryKind, { header, body }, bytes));
        payload = registryKind === 'designTemplate' ? { kind: registryKind, version, contentBase64 }
          : { kind: registryKind, state: 'published', version, contentBase64 };
      }
    } else if (registryKind === 'theme') {
      if (typeof body !== 'string') return null;
      let parsedBody: unknown;
      try { parsedBody = JSON.parse(body); } catch { return null; }
      const themeResult = parseThemeProfileDocument(parsedBody);
      if (!themeResult.ok) return null;
      const mode = themeResult.document.profile.assetAppearance === 'light' ? 'light' as const : 'dark' as const;
      const label = artifact.title?.trim() || 'Theme';
      payload = {
        kind: 'theme',
        state: 'ready',
        version,
        listing: { includes: [{ key: 'default', label, mode }] },
        themes: [{ key: 'default', label, mode, document: themeResult.document }],
        ref: { kind: 'version', version },
      };
    } else if (registryKind && isWave2CommunityArtifactKindV1(registryKind)) {
      if (typeof body !== 'string' || typeof header.kind !== 'string') return null;
      const { publishedAs: _publishedAs, storeCopy: _storeCopy, ...cleanHeader } = header;
      let candidate = { artifactId, header: cleanHeader, body };
      if (registryKind === 'botTemplate') {
        let botArtifact: BotTemplateArtifactV1 | null;
        try {
          botArtifact = readBotTemplateArtifactV1({ header: cleanHeader, body });
        } catch {
          return null;
        }
        if (!botArtifact) return null;
        if (botArtifact.state === 'draft') {
          const released: BotTemplateArtifactV1 = {
            v: 1,
            state: 'released',
            release: projectBotTemplateReleaseV1(botArtifact, {
              version: `${artifact.bodyVersion}.0.0`,
              releasedAtMs: artifact.updatedAt ?? Date.now(),
              changelog: '',
            }),
          };
          candidate = { artifactId, header: projectBotTemplateArtifactHeaderV1(released), body: JSON.stringify(released) };
        }
      }
      if (registryKind === 'crew') {
        const crew = readCrewArtifactV1(candidate);
        if (!crew) return null;
        const { copy, removed: omissions, mcpServerIds } = await projectPortableCrewV1(crew, readCrewPublicationSources(scope, signal));
        candidate = { ...candidate, body: JSON.stringify(copy) };
        crewFacts = { crewId: artifactId, copy, omissions, authoredNeeds: crew.needs, mcpServerIds,
          roles: copy.roles.length, presets: copy.presets.length,
          rows: copy.crew.members.length + Number(!!copy.crew.lead),
          ...(copy.crew.needs ? { needs: copy.crew.needs } : {}) };
      }
      const portable = freezeWave2StoreArtifactContentV1(registryKind, candidate);
      if (portable) {
        const { removed: omitted, losesLocalContent: _local, ...content } = portable;
        payload = { kind: registryKind, version, artifactKind: header.kind, ...content };
        removed = (crewFacts?.omissions ?? omitted)?.map(field => ({ label: portableSetupOmissionLabel(field) }));
      } else {
        payload = null;
      }
    } else {
      return null;
    }
    account.assertCurrent();
    const publishedAs = readArtifactPublishedAs(header);
    return payload ? {
      name: artifact.title ?? '',
      publication: { registryKind, payload, ...(registryKind === 'asset' || removed ? { removed: removed ?? [] } : {}),
        ...(crewFacts ? { crew: crewFacts } : {}) },
      ...(publishedAs ? { publishedAs } : {}),
    } : null;
  } finally { account.dispose(); }
}
