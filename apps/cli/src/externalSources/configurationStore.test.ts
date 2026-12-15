import { test } from 'vitest';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';
import{ConfigRepository}from'./configuration';import{CoreStore}from'./eventStore';
test('CoreStore reads versioned source configuration and refuses future versions',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'sourcepet-config-store-'));try{const repository=new ConfigRepository(root);await repository.initialize();const sources=[{id:'codex',name:'Codex',adapter:'codex',color:'#123456',enabled:true}];await repository.saveSources(sources);assert.deepEqual(await new CoreStore(root).loadSources(),sources);await fs.writeFile(path.join(root,'sources.json'),JSON.stringify({configVersion:2,sources}));await assert.rejects(new CoreStore(root).loadSources());}finally{await fs.rm(root,{recursive:true,force:true});}
});
