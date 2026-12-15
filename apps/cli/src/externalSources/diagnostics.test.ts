import { test } from 'vitest';
import assert from 'node:assert/strict';
import {createDiagnostics} from './diagnostics';
const source={id:'private-source',name:'SECRET_NAME',adapter:'codex',enabled:true,color:'#123456'};
const session={id:'private-source\0PRIVATE_SESSION',sourceId:source.id,sessionId:'PRIVATE_SESSION',runId:'PRIVATE_RUN',sequence:1,kind:'started' as const,updatedAt:1,eventIds:[],retiredRuns:[],title:'SECRET_TITLE'};
const input={version:'0.4.0',platform:'darwin',arch:'arm64',sources:[source],sessions:[session],connections:{[source.id]:{directoryError:true,auth:{adapter:'codex',entrypoint:'desktop' as const,state:'error' as const,code:'timeout' as const,checkedAt:1}}},applicationLaunches:{[source.id]:{level:'application'}},errors:['config-invalid','SECRET_ERROR /Users/name/token']};
test('diagnostic report has only fixed metadata and anonymized identifiers',()=>{
 const report=createDiagnostics(input),text=JSON.stringify(report);
 for(const value of ['private-source','PRIVATE_SESSION','PRIVATE_RUN','SECRET_NAME','SECRET_TITLE','SECRET_ERROR','/Users','token'])assert.equal(text.includes(value),false,value);
 assert.equal(report.sources[0].adapter,'codex');assert.equal(report.sources[0].launch,'application');
 assert.deepEqual(report.sources[0].errors,['directory-unavailable','auth-timeout']);
 assert.equal(report.sessions[0].source,report.sources[0].id);assert.equal(report.counts.started,1);
 assert.deepEqual(report.errors,['config-invalid']);
});
test('each report randomizes hashes while a report keeps namespace relationships',()=>{
 const a=createDiagnostics(input),b=createDiagnostics(input);
 assert.notEqual(a.sources[0].id,b.sources[0].id);
 const report=createDiagnostics({...input,sources:[source,{...source,id:'other'}],sessions:[session,{...session,id:'other\0PRIVATE_SESSION',sourceId:'other'}]});
 assert.notEqual(report.sessions[0].id,report.sessions[1].id);
});
test('unknown adapters errors and launch levels cannot smuggle text',()=>{
 const report=createDiagnostics({...input,version:'SECRET_VERSION',platform:'SECRET_PLATFORM',arch:'SECRET_ARCH',sources:[{...source,adapter:'SECRET_ADAPTER'}],applicationLaunches:{[source.id]:{level:'SECRET_LEVEL'}}});
 const text=JSON.stringify(report);assert.equal(text.includes('SECRET'),false);assert.equal(report.sources[0].adapter,'custom');assert.equal(report.sources[0].launch,'unsupported');
});
