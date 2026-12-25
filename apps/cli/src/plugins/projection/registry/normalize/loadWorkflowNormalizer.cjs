// A literal require keeps the Workflow normalizer in the retained daemon's
// dependency graph while deferring evaluation until a Workflow needs it.
// The packed CLI's build leaves only a require inside `try` as it is; it turns
// any other into an import of a default export, which Protocol doesn't have.
exports.load = () => {
  try {
    return require('@happier-dev/protocol/workflows/workflowPluginSourceV1').normalizePluginWorkflowContributionV1;
  } catch (error) {
    throw error;
  }
};
