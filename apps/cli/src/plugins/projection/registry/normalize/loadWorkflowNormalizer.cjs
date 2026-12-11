// A literal require keeps the Workflow normalizer in the retained daemon's
// dependency graph while deferring evaluation until a Workflow needs it.
exports.load = () => require('@happier-dev/protocol/workflows/workflowPluginSourceV1').normalizePluginWorkflowContributionV1;
