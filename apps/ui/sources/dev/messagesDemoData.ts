// Demo message data for development and testing.

import { Message, ToolCall } from "@happier-dev/session-core/messages";

// Helper to create a tool call with proper timestamps
const createToolCall = (name: string, state: ToolCall['state'], input: any, result?: any, description?: string | null): ToolCall => ({
    name,
    state,
    input,
    createdAt: Date.now() - Math.random() * 10000,
    startedAt: state !== 'running' ? Date.now() - Math.random() * 10000 : null,
    completedAt: state === 'completed' || state === 'error' ? Date.now() - Math.random() * 5000 : null,
    description: description || null,
    result
});

// Reusable Read tool call constant
const createReadToolCall = (id: string, filePath: string, startLine: number, endLine: number, result: string): Message => ({
    id,
    localId: null,
    createdAt: Date.now() - Math.random() * 10000,
    kind: 'tool-call' as const,
    tool: createToolCall('Read', 'completed', {
        file_path: filePath,
        start_line: startLine,
        end_line: endLine
    }, result),
    children: []
});

// Helper function to create user messages that serve as descriptions
function createSectionTitle(id: string, text: string, timeOffset: number = 0): Message {
    return { id, localId: null, createdAt: Date.now() - timeOffset, kind: 'user-text', text }
}

export const debugMessages: Message[] = [
    // A context-only wake: three worker updates delivered to an orchestrator (ORC §3.2, lab D1).
    {
        id: 'worker-wake-session', localId: null, createdAt: Date.now() - 12 * 60_000, kind: 'agent-event',
        event: { type: 'worker-update', update: {
            v: 1, workerKind: 'session', workerId: 'demo-worker-runbook', ownerState: 'settled', wake: 'finished',
            engine: { agentId: 'claude' }, headline: 'Support runbook for retries', canInspect: true,
            result: 'Runbook drafted and published as #2490. Its review converged in one round: 2 findings fixed, none disputed.',
            transcriptPointer: { kind: 'session', sessionId: 'demo-worker-runbook' },
        } },
    },
    {
        id: 'worker-wake-needs-you', localId: null, createdAt: Date.now() - 3 * 60_000, kind: 'agent-event',
        event: { type: 'worker-update', update: {
            v: 1, workerKind: 'session', workerId: 'demo-worker-checkout', ownerState: 'needs_input', wake: 'needs_you',
            engine: { agentId: 'codex' }, headline: 'Checkout UI retry states', canInspect: true,
            result: "Wants to run pnpm test:e2e --project=webkit in checkout-web. An orchestrator can't answer approvals for you.",
            transcriptPointer: { kind: 'session', sessionId: 'demo-worker-checkout' },
        } },
    },
    {
        id: 'worker-wake-run', localId: null, createdAt: Date.now() - 41_000, kind: 'agent-event',
        event: { type: 'worker-update', update: {
            v: 1, workerKind: 'execution_run', workerId: 'demo-run-second-opinion', ownerState: 'succeeded', wake: 'finished',
            engine: { agentId: 'codex', modelId: 'gpt-6.1-sol' }, headline: 'Second opinion', canInspect: false,
            result: 'The rollout plan is complete for the v2 scope. One risk: the ledger backfill has no resume point.',
            transcriptPointer: { kind: 'execution_run', sessionId: 'demo-lead', runId: 'demo-run-second-opinion' },
        } },
    },
    // A failed Run says why, or, without a cause, that none was recorded; codes wait under Technical details.
    ...([['reason', { phase: 'turn', failureReason: 'unknown', providerErrorCode: 'provider.invalid-request', httpStatus: 400,
        providerErrorMessage: 'studio/none is not a valid model ID. The Provider "Studio" has no model "studio/none" in its model list. See its models in Settings > Providers.' }],
        ['unknown', undefined]] as const).map(([id, failureCause]): Message => ({
        id: `worker-wake-run-failed-${id}`, localId: null, createdAt: Date.now() - 40_000, kind: 'agent-event',
        event: { type: 'worker-update', update: {
            v: 1, workerKind: 'execution_run', workerId: `demo-run-failed-${id}`, ownerState: 'failed', wake: 'needs_you',
            engine: { agentId: 'opencode' }, headline: 'Background run failed', canInspect: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'opencode_provider_session_error', source: 'agent_session_error',
                occurredAt: 1, ...(failureCause ? { failureCause } : {}) },
            transcriptPointer: { kind: 'execution_run', sessionId: 'demo-lead', runId: `demo-run-failed-${id}` },
        } },
    })),
    // User message
    {
        id: 'user-1',
        localId: null,
        createdAt: Date.now() - 200000,
        kind: 'user-text',
        text: 'Can you help me debug my application and make some improvements?'
    },
    
    // Agent message
    {
        id: 'agent-1',
        localId: null,
        createdAt: Date.now() - 190000,
        kind: 'agent-text',
        text: 'I\'ll help you debug and improve your application. Let me start by examining the codebase and running various analysis tools.'
    },

    // Wide markdown table + code fence repros (useful when visually checking horizontal scrolling).
    {
        id: 'agent-wide-markdown-table',
        localId: null,
        createdAt: Date.now() - 189500,
        kind: 'agent-text',
        text: `Wide markdown table repro:

| col_0 | col_1 | col_2 | col_3 | col_4 | col_5 | col_6 | col_7 | col_8 | col_9 | col_10 | col_11 | col_12 | col_13 | col_14 | col_15 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | b | c | d | e | f | g | h | i | j | k | l | m | n | o | TABLE_SENTINEL_RIGHT |`,
    },

    {
        id: 'agent-wide-markdown-code',
        localId: null,
        createdAt: Date.now() - 189000,
        kind: 'agent-text',
        text: `Wide markdown code block repro:

\`\`\`text
00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000 CODE_SENTINEL_RIGHT
\`\`\``,
    },

    {
        id: 'agent-nested-markdown-code',
        localId: null,
        createdAt: Date.now() - 188500,
        kind: 'agent-text',
        text: "Nested code block wrapping:\n\n7. List example\n\n   ```yaml\n   description: nested long description nested long description nested long description nested long description nested long description nested long description nested long description nested long description nested long description nested long description nested long description nested long description NESTED_LIST_END\n   ```\n8. Following list item with [a link](https://example.com).\n\n   > Quoted example\n   >\n   > ```python\n   > def example():\n   >     return \"quoted long line quoted long line quoted long line quoted long line quoted long line quoted long line quoted long line quoted long line quoted long line quoted long line quoted long line quoted long line NESTED_QUOTE_END\"\n   > ```\n\n- [x] Completed task\n\n  ```text\n  Task code\n  ```",
    },

    // Agent message with markdown table (simple repro for mobile rendering issue)
    {
        id: 'agent-table-demo',
        localId: null,
        createdAt: Date.now() - 185000,
        kind: 'agent-text',
        text: `Here is a summary of the analysis results:

| File | Errors | Warnings | Status |
|------|--------|----------|--------|
| App.tsx | 0 | 2 | ✓ Pass |
| Button.tsx | 3 | 1 | ✗ Failed validation with multiple type errors |
| helpers.ts | 1 | 0 | ✗ Fail |
| VeryLongComponentNameThatMightCauseLayoutIssues.tsx | 0 | 0 | ✓ Pass |

The main issues are in Button.tsx and helpers.ts.`
    },

    // Simple minimal table repro
    {
        id: 'agent-table-minimal',
        localId: null,
        createdAt: Date.now() - 184000,
        kind: 'agent-text',
        text: `Minimal table test:

| A | B |
|---|---|
| 1 | 2 |`
    },

    // Code snippet demo - test horizontal scrolling
    {
        id: 'agent-code-demo',
        localId: null,
        createdAt: Date.now() - 183000,
        kind: 'agent-text',
        text: `Here's a function that handles the complex data transformation:

\`\`\`typescript
export async function processUserDataWithValidationAndTransformation(
    userData: UserData,
    options: ProcessingOptions = { validate: true, transform: true, normalize: true }
): Promise<ProcessedUserData> {
    const { validate, transform, normalize } = options;

    if (validate) {
        const validationResult = await validateUserData(userData);
        if (!validationResult.isValid) {
            throw new ValidationError(validationResult.errors.join(', '));
        }
    }

    let processedData = { ...userData };

    if (transform) {
        processedData = applyTransformations(processedData, TRANSFORMATION_RULES);
    }

    if (normalize) {
        processedData = normalizeFieldNames(processedData, FIELD_MAPPING);
    }

    return processedData as ProcessedUserData;
}
\`\`\`

This function handles validation, transformation, and normalization in a single pass.`
    },
    createSectionTitle('missing-tool-call-title', 'What happens when a tool call Message has zero tools? If the empty tools array would render anything, it would show up between these two messages\nvvvvvvvvvvvvvvvvvvvv'),
    
    // Note: This message type is no longer valid - a tool-call message must have a tool
    // Keeping for reference but should be removed or converted to agent-text
    createSectionTitle('missing-tool-call-after', '^^^^^^^^^^^^^^^^^^^^'),

    // Bash tool - running
    {
        id: 'bash-running',
        localId: null,
        createdAt: Date.now() - 180000,
        kind: 'tool-call',
        tool: createToolCall('Bash', 'running', {
            description: 'Running the tests',
            command: 'npm test -- --coverage'
        }, undefined, 'Running the tests'),
        children: []
    },

    // Bash tool - completed
    {
        id: 'bash-completed',
        localId: null,
        createdAt: Date.now() - 170000,
        kind: 'tool-call',
        tool: createToolCall('Bash', 'completed', {
            command: 'npm run build'
        }, 'Successfully built the application\n\n> app@1.0.0 build\n> webpack --mode=production\n\nHash: 4f2b42c7bb332e42ef96\nVersion: webpack 5.74.0\nTime: 2347ms\nBuilt at: 12/07/2024 2:34:15 PM'),
        children: []
    },

    // Bash tool - error
    {
        id: 'bash-error',
        localId: null,
        createdAt: Date.now() - 160000,
        kind: 'tool-call',
        tool: createToolCall('Bash', 'error', {
            description: 'Check for TypeScript errors',
            command: 'npx tsc --noEmit'
        }, 'Error: TypeScript compilation failed\n\nsrc/components/Button.tsx(23,5): error TS2322: Type \'string\' is not assignable to type \'number\'.\nsrc/utils/helpers.ts(45,10): error TS2554: Expected 2 arguments, but got 1.', 'Check for TypeScript errors'),
        children: []
    },

    // Edit tool - running
    {
        id: 'edit-running',
        localId: null,
        createdAt: Date.now() - 150000,
        kind: 'tool-call',
        tool: createToolCall('Edit', 'running', {
            file_path: '/src/components/Button.tsx',
            old_string: 'const count: number = "0";',
            new_string: 'const count: number = 0;'
        }),
        children: []
    },

    // Edit tool - completed
    {
        id: 'edit-completed',
        localId: null,
        createdAt: Date.now() - 140000,
        kind: 'tool-call',
        tool: createToolCall('Edit', 'completed', {
            file_path: '/src/components/Button.tsx',
            old_string: 'const count: number = "0";',
            new_string: 'const count: number = 0;'
        }, 'File updated successfully'),
        children: []
    },

    // Edit tool - completed (larger diff)
    {
        id: 'edit-large',
        localId: null,
        createdAt: Date.now() - 130000,
        kind: 'tool-call',
        tool: createToolCall('Edit', 'completed', {
            file_path: '/src/utils/helpers.ts',
            old_string: 'export function calculateTotal(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}',
            new_string: 'export function calculateTotal(items: Item[]): number {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}'
        }, 'File updated successfully'),
        children: []
    },

    // Edit tool - error
    {
        id: 'edit-error',
        localId: null,
        createdAt: Date.now() - 120000,
        kind: 'tool-call',
        tool: createToolCall('Edit', 'error', {
            file_path: '/src/utils/nonexistent.ts',
            old_string: 'something',
            new_string: 'something else'
        }, 'Error: File not found: /src/utils/nonexistent.ts'),
        children: []
    },

    // Read tool - running
    {
        id: 'read-running',
        localId: null,
        createdAt: Date.now() - 110000,
        kind: 'tool-call',
        tool: createToolCall('Read', 'running', {
            file_path: '/src/index.tsx',
            start_line: 1,
            end_line: 50
        }),
        children: []
    },

    // Read tool examples
    createReadToolCall('read-1', '/src/index.tsx', 1, 20, 
`import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement
);

root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);`),

    createReadToolCall('read-2', '/src/App.tsx', 10, 30,
`function App() {
  const [count, setCount] = useState(0);
  
  return (
    <div className="App">
      <header className="App-header">
        <p>Count: {count}</p>
        <button onClick={() => setCount(count + 1)}>
          Increment
        </button>
      </header>
    </div>
  );
}`),

    // Write tool
    {
        id: 'write-completed',
        localId: null,
        createdAt: Date.now() - 80000,
        kind: 'tool-call',
        tool: createToolCall('Write', 'completed', {
            file_path: '/src/components/NewComponent.tsx',
            content: `import React from 'react';

interface NewComponentProps {
  title: string;
  description?: string;
}

export const NewComponent: React.FC<NewComponentProps> = ({ title, description }) => {
  return (
    <div className="new-component">
      <h2>{title}</h2>
      {description && <p>{description}</p>}
    </div>
  );
};`
        }, 'File created successfully'),
        children: []
    },

    // Write tool - error
    {
        id: 'write-error',
        localId: null,
        createdAt: Date.now() - 70000,
        kind: 'tool-call',
        tool: createToolCall('Write', 'error', {
            file_path: '/restricted/file.txt',
            content: 'Some content'
        }, 'Error: Permission denied: Cannot write to /restricted/file.txt'),
        children: []
    },

    // Grep tool - running
    {
        id: 'grep-running',
        localId: null,
        createdAt: Date.now() - 60000,
        kind: 'tool-call',
        tool: createToolCall('Grep', 'running', {
            pattern: 'TODO|FIXME',
            include_pattern: '*.ts,*.tsx',
            output_mode: 'lines',
            '-n': true
        }),
        children: []
    },

    // Grep tool - completed with results
    {
        id: 'grep-completed',
        localId: null,
        createdAt: Date.now() - 50000,
        kind: 'tool-call',
        tool: createToolCall('Grep', 'completed', {
            pattern: 'TODO|FIXME',
            include_pattern: '*.ts,*.tsx',
            output_mode: 'lines',
            '-n': true
        }, {
            mode: 'lines',
            numFiles: 3,
            filenames: ['/src/App.tsx', '/src/utils/helpers.ts', '/src/components/Button.tsx'],
            content: `/src/App.tsx:15:  // TODO: Add error boundary
/src/App.tsx:23:  // FIXME: Handle loading state properly
/src/utils/helpers.ts:8:  // TODO: Add input validation
/src/components/Button.tsx:12:  // TODO: Add disabled state styling`,
            numLines: 4
        }),
        children: []
    },

    // Grep tool - completed with no results
    {
        id: 'grep-empty',
        localId: null,
        createdAt: Date.now() - 40000,
        kind: 'tool-call',
        tool: createToolCall('Grep', 'completed', {
            pattern: 'DEPRECATED',
            include_pattern: '*.ts,*.tsx',
            output_mode: 'lines',
            '-n': true
        }, {
            mode: 'lines',
            numFiles: 0,
            filenames: [],
            content: 'No matches found',
            numLines: 0
        }),
        children: []
    },

    // TodoWrite tool
    {
        id: 'todo-write',
        localId: null,
        createdAt: Date.now() - 30000,
        kind: 'tool-call',
        tool: createToolCall('TodoWrite', 'completed', {
            todos: [
                { id: '1', content: 'Fix TypeScript errors in Button component', status: 'completed', priority: 'high' },
                { id: '2', content: 'Add error boundary to App component', status: 'in_progress', priority: 'medium' },
                { id: '3', content: 'Implement loading state', status: 'pending', priority: 'medium' },
                { id: '4', content: 'Add input validation to helpers', status: 'pending', priority: 'low' }
            ]
        }, undefined),
        children: []
    },

    // Glob tool
    {
        id: 'glob-completed',
        localId: null,
        createdAt: Date.now() - 20000,
        kind: 'tool-call',
        tool: createToolCall('Glob', 'completed', {
            pattern: '**/*.test.{ts,tsx}'
        }, [
            '/src/App.test.tsx',
            '/src/components/Button.test.tsx',
            '/src/utils/helpers.test.ts',
            '/src/utils/validators.test.ts'
        ]),
        children: []
    },

    // LS tool
    {
        id: 'ls-completed',
        localId: null,
        createdAt: Date.now() - 10000,
        kind: 'tool-call',
        tool: createToolCall('LS', 'completed', {
            path: '/src/components'
        }, `- Button.tsx
- Button.test.tsx
- Button.css
- Header.tsx
- Header.test.tsx
- Header.css
- Footer.tsx
- Footer.test.tsx
- Footer.css
- index.ts`),
        children: []
    },

    // Complex nested example - Task with children
    {
        id: 'task-with-children',
        localId: null,
        createdAt: Date.now() - 5000,
        kind: 'tool-call',
        tool: createToolCall('Task', 'completed', {
            description: 'Analyze codebase',
            prompt: 'Please analyze the codebase for potential improvements'
        }, undefined, 'Analyze codebase'),
        children: [
            {
                id: 'task-child-1',
                localId: null,
                createdAt: Date.now() - 4000,
                kind: 'tool-call',
                tool: createToolCall('Grep', 'completed', {
                    pattern: 'TODO',
                    output_mode: 'count'
                }, { count: 15 }),
                children: []
            },
            {
                id: 'task-child-2',
                localId: null,
                createdAt: Date.now() - 3000,
                kind: 'tool-call',
                tool: createToolCall('Read', 'completed', {
                    file_path: '/package.json'
                }, '{\n  "name": "my-app",\n  "version": "1.0.0"\n}'),
                children: []
            }
        ]
    }
];
