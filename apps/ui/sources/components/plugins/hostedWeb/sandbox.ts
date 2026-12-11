export type PluginHostedWebSandboxPolicy = Readonly<{
    scripts: boolean;
    sameOrigin: boolean;
    popups: boolean;
    topNavigation: boolean;
    mixedContent: boolean;
}>;

export type PluginHostedWebFrameGrants = Readonly<{ sandbox: string; allow?: 'fullscreen' }>;

/** One decision for what a hosted frame may do; trusted plugin documents may also download and go fullscreen. */
export function resolvePluginHostedWebFrameGrants(policy: PluginHostedWebSandboxPolicy, pluginAuthored?: boolean): PluginHostedWebFrameGrants {
    const entries: string[] = [];
    if (policy.scripts) entries.push('allow-scripts');
    if (policy.sameOrigin) entries.push('allow-same-origin');
    if (policy.popups) entries.push('allow-popups');
    if (policy.topNavigation) entries.push('allow-top-navigation-by-user-activation');
    if (pluginAuthored !== true) return { sandbox: entries.join(' ') };
    entries.push('allow-downloads');
    return { sandbox: entries.join(' '), allow: 'fullscreen' };
}
