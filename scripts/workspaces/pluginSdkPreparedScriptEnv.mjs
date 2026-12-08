// SDK governance and publication exceed Node's default heap on a full Action projection.
export function pluginSdkPreparedScriptEnv(env) {
  return { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --max-old-space-size=8192`.trim() };
}
