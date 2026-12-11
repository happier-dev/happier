import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  cursorAskQuestionRequestSchema,
  cursorAskQuestionResponseSchema,
  cursorCreatePlanRequestSchema,
  cursorCreatePlanResponseSchema,
  cursorGenerateImageNotificationSchema,
  cursorOpaqueIdSchema,
  cursorTaskNotificationSchema,
  cursorTodoSchema,
  cursorUpdateTodosRequestSchema,
} from './extensions/schemas.js';
import { cursorListAvailableModelsResponseSchema } from './models/schemas.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('cursor ACP schemas DX-1 zero-zod contract', () => {
  it('imports zero zod modules in extensions/schemas.ts, extensions/taskMedia.ts, and models/schemas.ts', () => {
    for (const file of ['extensions/schemas.ts', 'extensions/taskMedia.ts', 'models/schemas.ts']) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]zod(?:\/[^'"]+)?['"]/u);
    }
  });

  it('strictly rejects malformed Cursor ACP extension and model DTOs', () => {
    expect(cursorOpaqueIdSchema.safeParse('   ').success).toBe(false);
    expect(cursorOpaqueIdSchema.safeParse('a'.repeat(513)).success).toBe(false);
    expect(cursorTodoSchema.safeParse({}).success).toBe(false);
    expect(cursorTodoSchema.safeParse({ content: '   ' }).success).toBe(false);
    expect(cursorUpdateTodosRequestSchema.safeParse({ todos: 'not-array' }).success).toBe(false);
    expect(cursorAskQuestionRequestSchema.safeParse({ questions: [] }).success).toBe(false);
    expect(cursorAskQuestionResponseSchema.safeParse({ outcome: { outcome: 'unknown' } }).success).toBe(false);
    expect(cursorAskQuestionResponseSchema.safeParse({
      outcome: { outcome: 'answered', answers: [{ questionId: 'q1', selectedOptionIds: ['   '] }] },
    }).success).toBe(false);
    expect(cursorCreatePlanRequestSchema.safeParse({
      todos: Array.from({ length: 1_500 }, () => ({ title: 'x' })),
      phases: [{ todos: Array.from({ length: 501 }, () => ({ title: 'y' })) }],
    }).success).toBe(false);
    expect(cursorCreatePlanResponseSchema.safeParse({
      outcome: { outcome: 'accepted', planUri: 'not-a-valid-url' },
    }).success).toBe(false);
    expect(cursorCreatePlanResponseSchema.safeParse({
      outcome: { outcome: 'accepted', planUri: 'https://cursor.sh/plan/1' },
    }).success).toBe(true);
    expect(cursorTaskNotificationSchema.safeParse({ durationMs: -1 }).success).toBe(false);
    expect(cursorTaskNotificationSchema.safeParse({ durationMs: Number.NaN }).success).toBe(false);
    expect(cursorTaskNotificationSchema.safeParse({ durationMs: 2_592_000_001 }).success).toBe(false);
    expect(cursorTaskNotificationSchema.safeParse({ subagentType: { custom: 123 } }).success).toBe(false);
    expect(cursorGenerateImageNotificationSchema.safeParse({
      referenceImagePaths: Array.from({ length: 65 }, () => 'a.png'),
    }).success).toBe(false);
    expect(cursorListAvailableModelsResponseSchema.safeParse({
      models: [{
        value: 'm1',
        name: 'Model 1',
        configOptions: [{ id: 'c1', name: 'C', type: 'checkbox', currentValue: 'v', options: [] }],
      }],
    }).success).toBe(false);
  });

  it('counts Unicode code points for Cursor ACP opaque id and status length bounds', () => {
    expect(cursorOpaqueIdSchema.safeParse('😀'.repeat(512)).success).toBe(true);
    expect(cursorOpaqueIdSchema.safeParse('😀'.repeat(513)).success).toBe(false);
    expect(cursorTodoSchema.safeParse({ content: 'ok', status: '😀'.repeat(64) }).success).toBe(true);
    expect(cursorTodoSchema.safeParse({ content: 'ok', status: '😀'.repeat(65) }).success).toBe(false);
    expect(cursorListAvailableModelsResponseSchema.safeParse({
      models: [{ value: '😀'.repeat(512), name: 'Model' }],
    }).success).toBe(true);
    expect(cursorListAvailableModelsResponseSchema.safeParse({
      models: [{ value: '😀'.repeat(513), name: 'Model' }],
    }).success).toBe(false);
  });
});
