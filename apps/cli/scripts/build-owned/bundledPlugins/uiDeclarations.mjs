/** Semantic bundled UI projection. The app inventory supplies compiler facts,
 * while the build-owned declaration projector owns their interpretation. */
export async function projectBundledPluginUiDeclaration({ packageName, packageVersion, manifest, artifactGraphs }) {
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
  const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
  const { normalizePluginAccountCollectionContractsV1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
  const { normalizeStrictJsonValue } = await import('@happier-dev/protocol/json/strictJsonValue');
  const { compactPluginJsonSchemaV2 } = await import('@happier-dev/protocol/plugins/actions/compactPluginJsonSchema');
  const declaration = PluginPortableReleaseManifestV1Schema.safeParse(manifest);
  if (!declaration.success) {
    const issues = declaration.error.issues.map(({ path, message }) =>
      path.length ? `${path.join('.')}: ${message}` : message);
    throw new Error(`Invalid bundled plugin manifest for '${packageName}': ${issues.join('; ')}`);
  }
  const normalizedManifest = { ...declaration.data, version: packageVersion };
  // JSON publication must not silently omit opaque schema members (for
  // example enum: undefined) and thereby change their authored meaning.
  normalizeStrictJsonValue(normalizedManifest);
  const compactContributes = compactDeclarationContributesSchemas(normalizedManifest.contributes, compactPluginJsonSchemaV2);
  const compactedManifest = compactContributes === normalizedManifest.contributes
    ? normalizedManifest
    : { ...normalizedManifest, contributes: compactContributes };
  const pluginId = compactedManifest.id;
  return {
    pluginId, pluginVersion: packageVersion, packageName,
    ...((compactedManifest.contributes.machineProvisioners?.length ?? 0) > 0 ? { hasMachineProvisioners: true } : {}),
    ...((compactedManifest.contributes.deploymentTargets?.length ?? 0) > 0 ? { hasDeploymentTargets: true } : {}),
    ...((compactedManifest.contributes.machineRecipes?.length ?? 0) > 0 ? { hasMachineRecipes: true } : {}),
    displayName: typeof compactedManifest.displayName === 'string' ? compactedManifest.displayName : compactedManifest.displayName.fallback,
    normalizedManifest: compactedManifest,
    artifactGraphs,
    declaredExecution: {
      daemonActions: compactedManifest.contributes.actions?.some(action => !action.execution || action.execution.target === 'daemon') === true,
      contributionPoints: (compactedManifest.contributes.pluginContributionPoints?.length ?? 0) > 0,
    },
    entriesById: projectPluginPortableUiDeclarationsV1(compactedManifest, artifactGraphs),
    collectionContracts: normalizePluginAccountCollectionContractsV1({ pluginId,
      contributions: compactedManifest.contributes.accountCollections }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) =>
      ({ pluginId, collectionId, schemaVersion, contractDigest })),
  };
}

function compactDeclarationContributesSchemas(contributes, compactSchema) {
  let changed = false;
  const actions = Array.isArray(contributes.actions)
    ? contributes.actions.map((action) => {
      const nextInput = action.inputSchema ? compactSchema(action.inputSchema) : action.inputSchema;
      const nextResult = action.resultSchema ? compactSchema(action.resultSchema) : action.resultSchema;
      if (nextInput === action.inputSchema && nextResult === action.resultSchema) return action;
      changed = true;
      return {
        ...action,
        ...(nextInput !== undefined ? { inputSchema: nextInput } : {}),
        ...(nextResult !== undefined ? { resultSchema: nextResult } : {}),
      };
    })
    : contributes.actions;
  const pluginContributionPoints = Array.isArray(contributes.pluginContributionPoints)
    ? contributes.pluginContributionPoints.map((point) => {
      if (!Array.isArray(point.protocols)) return point;
      let pointChanged = false;
      const protocols = point.protocols.map((protocol) => {
        let protocolChanged = false;
        const operations = protocol.operations
          ? Object.fromEntries(Object.entries(protocol.operations).map(([role, operation]) => {
            const nextInputSchema = operation?.input?.schema ? compactSchema(operation.input.schema) : operation?.input?.schema;
            const nextResultSchema = operation?.resultSchema ? compactSchema(operation.resultSchema) : operation?.resultSchema;
            if (nextInputSchema === operation?.input?.schema && nextResultSchema === operation?.resultSchema) return [role, operation];
            protocolChanged = true;
            return [role, {
              ...operation,
              ...(nextInputSchema !== undefined ? { input: { ...operation.input, schema: nextInputSchema } } : {}),
              ...(nextResultSchema !== undefined ? { resultSchema: nextResultSchema } : {}),
            }];
          }))
          : protocol.operations;
        const surfaces = protocol.surfaces
          ? Object.fromEntries(Object.entries(protocol.surfaces).map(([role, surface]) => {
            const nextInputSchema = surface?.inputSchema ? compactSchema(surface.inputSchema) : surface?.inputSchema;
            if (nextInputSchema === surface?.inputSchema) return [role, surface];
            protocolChanged = true;
            return [role, { ...surface, inputSchema: nextInputSchema }];
          }))
          : protocol.surfaces;
        if (!protocolChanged) return protocol;
        pointChanged = true;
        return { ...protocol, operations, surfaces };
      });
      if (!pointChanged) return point;
      changed = true;
      return { ...point, protocols };
    })
    : contributes.pluginContributionPoints;
  if (!changed) return contributes;
  return { ...contributes, actions, pluginContributionPoints };
}

/** Publish target-owned points, bound Actions and their exact renderer chains. */
export function projectBundledPluginUiTargetDeclarations({ normalizedManifest, entriesById }) {
  const { id, contributes } = normalizedManifest;
  const contributionsByTarget = new Map();
  if (contributes.pluginContributionPoints.length > 0) contributionsByTarget.set(id, []);
  for (const contribution of contributes.targetedPluginContributions) {
    const targetPluginId = contribution.target.pluginId;
    let rows = contributionsByTarget.get(targetPluginId);
    if (!rows) {
      rows = [];
      contributionsByTarget.set(targetPluginId, rows);
    }
    rows.push(contribution);
  }
  const declarations = [];
  for (const [targetPluginId, rows] of contributionsByTarget) {
    const ownsTarget = targetPluginId === id;
    const surfaceBindings = rows.flatMap(row => Object.values(row.surfaces ?? {}));
    // A child with its own points is given its full semantic context.
    if (!ownsTarget && surfaceBindings.length > 0 && contributes.pluginContributionPoints.length > 0) continue;
    const actionIds = new Set(rows.flatMap(row => Object.values(row.operations)));
    const rendererIds = new Set(surfaceBindings.flatMap(({ renderer, fallbackRenderers }) => [renderer, ...(fallbackRenderers ?? [])]));
    const rendererEntriesById = Object.fromEntries([...rendererIds].flatMap(rendererId => {
      const key = `uiRenderer:${id}:${rendererId}`;
      return entriesById[key] ? [[key, entriesById[key]]] : [];
    }));
    declarations.push({ targetPluginId, manifest: { id, contributes: {
      actions: contributes.actions.filter(action => actionIds.has(action.id)),
      targetedPluginContributions: rows,
      pluginContributionPoints: ownsTarget ? contributes.pluginContributionPoints : [],
      ui: { renderers: contributes.ui.renderers.filter(renderer => rendererIds.has(renderer.id)) },
    }, ...(Object.keys(rendererEntriesById).length === 0 ? {} : { rendererEntriesById }) } });
  }
  return declarations;
}

/** Discovery is a projection of the admitted declaration, never an executable manifest. */
export async function projectBundledPluginUiFirstPaintDeclaration(declaration) {
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
  const { derivePluginContributionRegistrationRights } = await import('@happier-dev/protocol/plugins/contributions/catalog');
  const { resolvePluginLocalizedStringV2Text } = await import('@happier-dev/protocol/plugins/contributions/public-types');
  const { normalizedManifest, entriesById, artifactGraphs, ...identity } = declaration;
  const contributes = normalizedManifest.contributes;
  // Design's Actions use the full declaration acquired by the mounted surface.
  // Keep the navigation index available before that surface opens.
  const deferDesignDetails = normalizedManifest.id === 'happier.design';
  const discoveryActions = deferDesignDetails ? [] : contributes.actions ?? [];
  const clientFamilies = new Set(derivePluginContributionRegistrationRights(contributes)
    .filter(right => right.target.realm === 'client').map(right => right.family));
  const emptyUi = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: normalizedManifest.id,
    version: normalizedManifest.version, displayName: normalizedManifest.displayName,
    runtime: { apiVersion: 1 }, contributes: {} }).contributes.ui;
  const actions = discoveryActions.filter(action => action.execution.target === 'account')
    .map(({ inputSchema, resultSchema, ...descriptor }) => descriptor);
  // Account Actions already carry these facts in the discovery manifest.
  const actionPresentations = discoveryActions.filter(action => action.execution.target !== 'account')
    .map(({ id, title, dangerLevel, inputHints, confirmation, confirmVerb, irreversible }) => ({
      id, title, dangerLevel,
      ...(inputHints ? { inputHints } : {}),
      ...(confirmation ? { confirmation } : {}),
      ...(confirmVerb ? { confirmVerb } : {}),
      ...(irreversible ? { irreversible } : {}),
    }));
  const healthCheckKindTitles = (contributes.healthCheckKinds ?? []).map(({ id, title }) =>
    ({ id, title: resolvePluginLocalizedStringV2Text(title) }));
  const presentationManifest = { ...normalizedManifest, contributes: {
    ...Object.fromEntries(Object.entries(contributes).filter(([key]) => key !== 'ui')
      .map(([key, value]) => [key, Array.isArray(value) && !clientFamilies.has(key) ? [] : value])),
    actions,
    resources: contributes.resources,
    connectedAccountDescriptors: contributes.connectedAccountDescriptors,
    secretSources: contributes.secretSources,
    ui: emptyUi,
  } };
  const discoveryEntry = value => {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(discoveryEntry);
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !(value.kind === 'declarative' && key === 'model'))
      .map(([key, child]) => [key, discoveryEntry(child)]));
  };
  const entries = Object.fromEntries(Object.entries(entriesById).filter(([, entry]) => entry.contributionKind !== 'translations')
    .map(([id, entry]) => [id, discoveryEntry(entry)]));
  // Navigation and Action labels must stay localized before a body is opened.
  // Keep only keys actually referenced by these descriptors, in every locale.
  const keys = new Set();
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.key === 'string' && typeof value.fallback === 'string') keys.add(value.key);
    // Canonical view/badge projection flattens localized text into these fields.
    if (typeof value.titleKey === 'string') keys.add(value.titleKey);
    if (typeof value.labelKey === 'string') keys.add(value.labelKey);
    for (const child of Object.values(value)) visit(child);
  };
  visit(entries);
  visit(presentationManifest);
  visit(actionPresentations);
  for (const [id, entry] of Object.entries(entriesById)) {
    if (entry.contributionKind !== 'translations') continue;
    entries[id] = { ...entry, ...(entry.bundles ? { bundles: Object.fromEntries(Object.entries(entry.bundles)
      .map(([locale, bundle]) => [locale, Object.fromEntries(Object.entries(bundle).filter(([key]) => keys.has(key)))])) } : {}) };
  }
  return { ...identity, entriesById: entries, presentationManifest,
    ...(deferDesignDetails ? {} : { artifactGraphs }),
    ...(actionPresentations.length > 0 ? { actionPresentations } : {}),
    ...(healthCheckKindTitles.length > 0 ? { healthCheckKindTitles } : {}),
    targetedPluginIds: [...new Set((contributes.targetedPluginContributions ?? []).map(row => row.target.pluginId))].sort() };
}
