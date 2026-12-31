// SDK governance and publication exceed Node's default heap on a full Action projection, and
// passed 8 GB in December 2026. The release computer has 16 GB.
export function pluginSdkPreparedScriptEnv(env) {
  return { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --max-old-space-size=12288`.trim() };
}
