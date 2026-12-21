import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const heldTurnPrompt = 'Begin this disposable QA turn.';
const steerPrompt = 'Steer the disposable QA turn.';

function holdFirstCollaborationTurn(script) {
  const scheduledStart = String.raw`    setTimeout(() => {
      write(JSON.stringify({ method: "turn/started", params: { threadId, turn: projectTurn(turnId, turnId, "inProgress", "notLoaded") } }) + "\n");
    }, turnDelayMs + 5);`;
  const afterCompletion = `    return;
  }
  if (msg.method === "turn/steer") {`;
  const steerAcknowledgment = String.raw`    write(JSON.stringify({ id: msg.id, result: { threadId, turn: { id: expectedTurnId } } }) + "\n");`;
  assert(script.includes(scheduledStart) && script.includes(afterCompletion) && script.includes(steerAcknowledgment),
    'fake_vendor_turn_hooks_changed');

  const heldStart = String.raw`    const start = () => {
      write(JSON.stringify({ method: "turn/started", params: { threadId, turn: projectTurn(turnId, turnId, "inProgress", "notLoaded") } }) + "\n");
    };
    const finish = () => {`;
  const holdOrSchedule = String.raw`    };
    if (promptText.includes(${JSON.stringify(heldTurnPrompt)})) {
      activeTurn.finishCollaborationTurn = finish;
      start();
      await appendFile(requestLogPath, JSON.stringify({ method: "fixture/steer-turn-held", params: { threadId, turnId } }) + "\n");
    } else {
      setTimeout(start, turnDelayMs + 5);
      finish();
    }
${afterCompletion}`;
  const releaseAfterAcceptance = String.raw`${steerAcknowledgment}
    if (activeTurn?.finishCollaborationTurn && activeTurn.threadId === threadId) {
      const finish = activeTurn.finishCollaborationTurn;
      delete activeTurn.finishCollaborationTurn;
      const { clientUserMessageId } = msg.params;
      if (typeof clientUserMessageId === "string") {
        write(JSON.stringify({ method: "item/started", params: { threadId, turnId: expectedTurnId, item: {
          id: "collaboration-steer-user", type: "userMessage", clientId: clientUserMessageId,
          content: steerInput,
        } } }) + "\n");
      }
      finish();
      await appendFile(requestLogPath, JSON.stringify({ method: "fixture/steer-accepted", params: {
        threadId, turnId: expectedTurnId, clientUserMessageId,
      } }) + "\n");
    }`;
  return script.replace(scheduledStart, () => heldStart)
    .replace(afterCompletion, () => holdOrSchedule)
    .replace(steerAcknowledgment, () => releaseAfterAcceptance);
}

export async function prepareCollaborator({source,scratch,env}) {
  const {writeFakeCodexAppServerScript,readFakeCodexAppServerRequestLog}=await source('packages/tests/src/testkit/codexAppServerRemoteHarness.ts');
  const workspace=join(scratch,'collaboration');
  await mkdir(workspace,{mode:0o700});
  const requestLogPath=join(workspace,'vendor.jsonl');
  const server=await writeFakeCodexAppServerScript({dir:workspace,requestLogPath,distinctThreadStarts:true,
    assistantReply:'Discardable collaboration fixture result.',turnResponseUsage:{inputTokens:9,outputTokens:4,totalTokens:13}});
  await writeFile(server,holdFirstCollaborationTurn(await readFile(server,'utf8')));
  Object.assign(env,{HAPPIER_CODEX_APP_SERVER_BIN:server,HAPPIER_CODEX_PATH:server,HAPPIER_CODEX_BACKEND_MODE:'appServer'});
  return {workspace,requests:()=>readFakeCodexAppServerRequestLog(requestLogPath)};
}

export async function collaboration({source,origin,serverId,machineId,credentials,cli,act,safe,ownedSessions,native,sayMcp,emit}) {
  const { fetchSessionV2 }=await source('packages/tests/src/testkit/sessions.ts');
  const { waitFor }=await source('packages/tests/src/testkit/timing.ts');
  const { FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS }=await source('packages/tests/src/testkit/fakeClaude.ts');
  const { AGENT_BACKENDS_LIST_ACTION_ID_V1,EXECUTION_RUN_GET_ACTION_ID_V1,SESSION_MESSAGE_SEND_ACTION_ID_V1 }=await source('packages/protocol/src/actions/actionIds.ts');
  const { prepareActionCompletionV1 }=await source('packages/protocol/src/actions/actionCompletion.ts');
  const { delegateStartCompletion }=await source('packages/protocol/src/actions/specs/executionRunCompletion.ts');
  const { AgentsBackendsListOutputSchema }=await source('packages/protocol/src/actions/agentBackendInventory.ts');
  const { ExecutionRunGetResponseSchema }=await source('packages/protocol/src/execution/runs/responseSchemas.ts');
  const { buildBackendTargetKeyV2,readBackendTargetRefV2 }=await source('packages/protocol/src/backends/targets/backendTargetRefV2.ts');
  const timing={timeoutMs:FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,failFast:true};
  const exactly=async (agent)=>{
    const born=await cli('session','create','--agent',agent,'--path',native.workspace,'--machine-id',machineId,
      '--server-id',serverId,'--title','Usage disposable collaboration','--terminal-json','{"mode":"plain"}');
    const id=born?.data?.session?.id??born?.data?.data?.sessionId??born?.data?.sessionId;
    assert(born?.ok&&id,safe(born?.error?.code)??'collaboration_session_not_created');
    ownedSessions.add(id);
    return id;
  };
  const direct=await exactly('codex');
  const initial=await act(SESSION_MESSAGE_SEND_ACTION_ID_V1,{sessionId:direct,message:heldTurnPrompt,localId:randomUUID(),reply:'none'});
  assert.equal(initial.status,'accepted','new_turn_receipt_missing');
  let heldTurn;
  await waitFor(async()=>{
    heldTurn=(await native.requests()).find(row=>row.method==='fixture/steer-turn-held')?.params;
    return Boolean(heldTurn?.threadId && heldTurn?.turnId);
  },{...timing,context:'collaboration_vendor_turn_held'});
  let hostTurnId;
  await waitFor(async()=>{
    const row=await fetchSessionV2(origin,credentials.token,direct);
    hostTurnId=row.latestTurnId;
    return hostTurnId!=null && row.latestTurnStatus==='in_progress';
  },{...timing,context:'collaboration_native_turn_open'});
  const steerLocalId=randomUUID();
  const steered=await act(SESSION_MESSAGE_SEND_ACTION_ID_V1,{sessionId:direct,message:steerPrompt,
    localId:steerLocalId,reply:'none',requestedAction:{v:1,kind:'steer_now'}});
  assert.equal(steered.status,'accepted','steering_receipt_missing');

  const threadRequests=async()=> (await native.requests()).filter(row=>row.params?.threadId===heldTurn.threadId);
  await waitFor(async()=>{
    const rows=await threadRequests();
    assert.equal(rows.filter(row=>row.method==='turn/start').length,1,'steer_started_second_native_turn');
    assert.equal(rows.filter(row=>row.method==='turn/interrupt').length,0,'steer_interrupted_native_turn');
    const receipt=rows.find(row=>row.method==='fixture/steer-accepted');
    if (!receipt) return false;
    assert(receipt.params.turnId===heldTurn.turnId && receipt.params.clientUserMessageId===steerLocalId,
      'vendor_steer_receipt_mismatch');
    return true;
  },{...timing,context:'collaboration_vendor_steer_accepted'});
  await waitFor(async()=>{
    const row=await fetchSessionV2(origin,credentials.token,direct);
    assert(row.latestTurnId===hostTurnId,'steer_replaced_host_turn');
    return row.latestTurnStatus==='completed';
  },{...timing,context:'collaboration_steered_turn_closed'});
  const rows=await threadRequests();
  const steerRequests=rows.filter(row=>row.method==='turn/steer');
  assert.equal(steerRequests.length,1,'vendor_steering_not_unique');
  assert(steerRequests[0].params.expectedTurnId===heldTurn.turnId && steerRequests[0].params.clientUserMessageId===steerLocalId
    && steerRequests[0].params.input?.some(item=>item.type==='text' && item.text.includes(steerPrompt)),
  'vendor_steer_identity_mismatch');
  assert.equal(rows.filter(row=>row.method==='turn/start').length,1,'steer_started_second_native_turn');
  assert.equal(rows.filter(row=>row.method==='turn/interrupt').length,0,'steer_interrupted_native_turn');
  emit('collaboration_verified_steer',{vendorReads:steerRequests.length,sameTurn:true});
  const parent=await exactly('claude');
  const target=buildBackendTargetKeyV2({kind:'agent',identity:{pluginId:'happier.agent.codex',localId:'codex'}});
  const backends=AgentsBackendsListOutputSchema.parse(await act(AGENT_BACKENDS_LIST_ACTION_ID_V1,{machineId,includeDisabled:true},true));
  const selected=backends.items.find(item=>item.targetKey===target);
  emit('collaboration_delegate_inventory',{present:!!selected,enabled:selected?.enabled});
  assert(selected?.enabled,'delegate_target_not_enabled_on_owned_machine');
  const childStarts=(await native.requests()).filter(row=>row.method==='turn/start').length;
  const delegated=await sayMcp(parent,'subagents.delegate.start',{sessionId:parent,backendTargetKeys:[selected.targetKey],
    instructions:'Review the disposable QA collaboration fixture.',childSelection:'agentDefault',
    permissionMode:'read_only',notifyParentOnCompletion:true});
  const toolResult=delegated.result??delegated;
  const refusal=toolResult.results?.find(item=>item.ok===false)??toolResult;
  emit('collaboration_delegate_receipt',{status:safe(toolResult.status??toolResult.kind??delegated.kind),
    code:safe(refusal.errorCode??delegated.errorCode),
    cause:safe(refusal.failureCause?.phase??refusal.details?.reason),
    launchCode:safe(refusal.details?.launchError?.code),
    accepted:delegated.ok===true||toolResult.ok===true});
  const completion=prepareActionCompletionV1(delegateStartCompletion,delegated);
  assert(completion.kind==='awaiting'&&completion.state.awaitedRuns?.length===1,'delegation_run_receipt_missing');
  const [address]=completion.state.awaitedRuns;
  assert(completion.state.output.sessionId===parent,'delegation_run_bound_to_wrong_session');
  emit('collaboration_delegate_parent_confirmed',{accepted:true});
  const {run}=ExecutionRunGetResponseSchema.parse(await act(EXECUTION_RUN_GET_ACTION_ID_V1,{
    sessionId:parent,runId:address.runId,
  }));
  assert(run.runId===address.runId&&run.intent==='delegate'&&run.launchOrigin?.kind==='session'
    &&run.launchOrigin.sessionId===parent&&buildBackendTargetKeyV2(readBackendTargetRefV2(run.backendTarget))===target,
  'delegation_run_origin_mismatch');
  await waitFor(async()=> (await native.requests()).filter(row=>row.method==='turn/start').length>childStarts,
    {...timing,context:'collaboration_child_vendor_turn'});
  emit('collaboration_verified_run_origin',{sessionOrigin:true,selectedTarget:true});
  return {acceptedSteer:steerRequests.length,directedRun:true,originSessionId:parent};
}
