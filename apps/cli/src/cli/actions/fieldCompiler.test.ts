import { describe, expect, it } from 'vitest';
import { compileActionCliFieldsFromJsonSchema } from './fieldCompiler';

describe('union caller fields', () => {
  it.each(['anyOf', 'oneOf'])('projects %s arm fields without making branch-only fields globally required', keyword => {
    const fields = compileActionCliFieldsFromJsonSchema({ jsonSchema: {
      [keyword]: [
        { type: 'object', properties: { kind: { const: 'app' }, environments: { type: 'array', items: { type: 'object' } },
          value: { type: 'string' } }, required: ['kind', 'environments'] },
        { type: 'object', properties: { kind: { enum: ['skill', 'agent'] }, keys: { type: 'array', items: { type: 'string' } },
          value: { type: 'number' } }, required: ['kind'] },
      ],
    } });
    expect(fields.find(field => field.path === 'kind')).toMatchObject({ kind: 'enum', required: true, choices: ['app', 'skill', 'agent'] });
    expect(fields.find(field => field.path === 'environments')).toMatchObject({ kind: 'json', required: false });
    expect(fields.find(field => field.path === 'keys')).toMatchObject({ kind: 'string_list', required: false });
    expect(fields.find(field => field.path === 'value')).toMatchObject({ kind: 'json', required: false });
  });

  it('takes plain text for a name that may also be sealed, and follows a shared definition', () => {
    const fields = compileActionCliFieldsFromJsonSchema({ jsonSchema: {
      type: 'object',
      properties: {
        name: { anyOf: [{ $ref: '#/$defs/Text' }, { type: 'object', properties: { ciphertext: { type: 'string' } } }] },
        title: { $ref: '#/$defs/Text' },
        level: { anyOf: [{ $ref: '#/$defs/Level' }, { type: 'null' }] },
        cover: { $ref: '#/$defs/MaybeText' },
        choice: { anyOf: [{ enum: ['auto'] }, { type: 'object', properties: { id: { type: 'string' } } }] },
        unknown: { $ref: '#/$defs/Missing' },
      },
      $defs: { Text: { type: 'string' }, Level: { type: 'string', enum: ['normal', 'high'] },
        MaybeText: { anyOf: [{ $ref: '#/$defs/Text' }, { type: 'null' }] } },
    } });
    expect(Object.fromEntries(fields.map(field => [field.path, field.kind]))).toEqual({
      name: 'string', title: 'string', level: 'enum', cover: 'string', choice: 'json', unknown: 'json',
    });
    expect(fields.find(field => field.path === 'level')?.choices).toEqual(['normal', 'high']);
  });
});
