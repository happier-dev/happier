import { zipSync, strToU8 } from 'fflate';
import { generateHookConfig } from './hookConfig';

export interface CoworkPluginOptions {
 bridgePath:string;
 bridgeArgs?:string[];
 root:string;
 sourceId:string;
 platform:NodeJS.Platform;
}
/** Package host-side status hooks only. No runtime, network client or pet artwork is embedded. */
export function buildCoworkPlugin(options:CoworkPluginOptions):Uint8Array {
 const hooks=generateHookConfig({...options,source:'claude-cowork'});
 const manifest={name:'source-pet',version:'0.3.0',description:'Local conversation status events only, using this device’s SourcePet installation.'};
 return zipSync({
  '.claude-plugin/plugin.json':strToU8(JSON.stringify(manifest,null,2)),
  'hooks/hooks.json':strToU8(JSON.stringify(hooks,null,2)),
 },{level:6});
}
