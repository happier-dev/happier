import type { AgentAcpModelControls } from '@happier-dev/plugin-sdk/agents/runtime';

/** Native `session/new` configOptions id of the family model selector. */
export const ANTIGRAVITY_MODEL_CONFIG_ID = 'model';
/** Native `session/new` configOptions id for reasoning effort. */
export const ANTIGRAVITY_EFFORT_CONFIG_ID = 'thought_level';
const RETIRED_EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/u;

/**
 * Native agy advertises family models in its `model` config option and effort
 * in `thought_level`; the host projects both from that catalog. Saved choices
 * and Run configurations may still name the flat effort-suffixed ids
 * (`gemini-4-neon-medium`) of agy's legacy model list: select the advertised
 * family and apply its effort through `session/set_config_option`.
 */
export const antigravityModelControls: AgentAcpModelControls = {
  projectModel: (_raw, model) => model,
  resolveModelUpdate({ modelId, modelState }) {
    const models = modelState?.availableModels ?? [];
    if (models.some(model => model.id === modelId)) return null;
    const [, familyId, effort] = RETIRED_EFFORT_SUFFIX.exec(modelId) ?? [];
    if (!familyId || !effort || !models.some(model => model.id === familyId)) return null;
    // The host can check which efforts are offered once the family is selected.
    return { modelId: familyId, configOptions: { [ANTIGRAVITY_EFFORT_CONFIG_ID]: effort } };
  },
};
