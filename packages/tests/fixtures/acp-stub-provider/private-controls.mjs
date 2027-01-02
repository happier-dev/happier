import { createInterface } from 'node:readline';

let modelId = 'local-small';
let modeId = 'local-ask';
let detail = 'summary';
let heldPromptId;
const models = () => ({ currentModelId: modelId, availableModels: [
    { modelId: 'local-small', name: 'Private Small' },
    { modelId: 'local-large', name: 'Private Large' },
] });
const modes = () => ({ currentModeId: modeId, availableModes: [
    { id: 'local-ask', name: 'Private Ask', description: 'Ask' },
    { id: 'local-write', name: 'Private Write', description: 'Write' },
] });
const configOptions = () => [{ id: 'detail', name: 'Private Detail', type: 'select', currentValue: detail,
    options: [{ value: 'summary', name: 'Summary' }, { value: 'verbose', name: 'Verbose' }] }];
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');

for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (method === 'session/cancel' && heldPromptId !== undefined) {
        send({ id: heldPromptId, result: { stopReason: 'cancelled' } });
        heldPromptId = undefined;
    }
    if (id == null) continue;
    let result = {};
    switch (method) {
        case 'initialize':
            result = { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } };
            break;
        case 'session/new':
        case 'session/load':
            result = { sessionId: 'private-controls-test', models: models(), modes: modes(), configOptions: configOptions() };
            break;
        case 'session/set_model':
            modelId = params.modelId;
            result = { models: models() };
            break;
        case 'session/set_mode':
            modeId = params.modeId;
            break;
        case 'session/set_config_option':
            detail = params.value;
            result = { configOptions: configOptions() };
            break;
        case 'session/prompt':
            send({ method: 'session/update', params: { sessionId: params.sessionId,
                update: { sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: `agent choices ${modelId}/${modeId}/${detail}` } } } });
            if (params.prompt.some(chunk => chunk.type === 'text' && chunk.text.includes('use my choices'))) {
                heldPromptId = id;
                continue;
            }
            result = { stopReason: 'end_turn' };
            break;
    }
    send({ id, result });
}
