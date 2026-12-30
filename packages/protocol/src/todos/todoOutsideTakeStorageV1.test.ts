import { expect, it } from 'vitest';
import { createTodoItemV1, TodoItemV1StoredSchema, updateTodoItemV1 } from './todoSessionLinkV1.js';

it('retains the qualified address on edits and keeps released Tasks editable', () => {
  const about = {
    source: { pluginId: 'example.issues', localId: 'tracker' }, kindId: 'issue',
    collisionScope: 'organization', entryId: 'one',
  };
  const outside = createTodoItemV1({ id: 'outside', title: 'Initial title', about }, 1);
  expect(updateTodoItemV1(TodoItemV1StoredSchema.parse(outside), { title: 'New title' }, 2))
    .toMatchObject({ title: 'New title', about });
  const old = TodoItemV1StoredSchema.parse({ id: 'old', title: 'Old', createdAt: 1, updatedAt: 1, done: false });
  expect(updateTodoItemV1(old, { notes: 'Updated' }, 2)).toEqual({ ...old, notes: 'Updated', updatedAt: 2 });
});
