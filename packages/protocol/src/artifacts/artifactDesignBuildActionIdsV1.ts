export const DESIGN_BUILD_SAVE_ACTION_REF_V1 = { pluginId: 'happier.design', localId: 'built/save' } as const;

// Both list Actions take the checkout address directly, without a Work reference.
export const DESIGN_REPO_LIST_LOCAL_IDS_V1 = { fromProject: 'work/list-repo', onCheckout: 'repo/list' } as const;
