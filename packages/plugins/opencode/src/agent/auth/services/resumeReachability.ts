import { createAcpSessionLoadResumeReachabilityProbe } from '@happier-dev/plugin-sdk/agents/runtime';
import { OPEN_CODE_SYSTEM_TOOL_ID } from '../../systemTool.js';

export const verifyOpenCodeResumeReachable = createAcpSessionLoadResumeReachabilityProbe(
  { toolId: OPEN_CODE_SYSTEM_TOOL_ID, args: ['acp'] },
  { inspectionUnavailable: 'opencode_resume_inspection_unavailable', unreachable: 'opencode_resume_unreachable' },
);
