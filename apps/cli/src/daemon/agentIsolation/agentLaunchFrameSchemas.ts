import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { isRelativeMaterialPath } from './agentLaunchFrame';

const nonNullString = z.string().refine((value) => !value.includes('\0'));
const absolutePath = nonNullString.refine(isAbsolute);
export const relativeMaterialPath = nonNullString.refine(isRelativeMaterialPath);
const base64Bytes = z.string().refine((value) => Buffer.from(value, 'base64').toString('base64') === value);

export const AgentLaunchNativeIdentitySchema = z.object({
  username: nonNullString,
  agentUid: z.number().int().positive(),
  agentGid: z.number().int().positive(),
  home: absolutePath,
}).strict();

/** A host-bound transient alias parent; the shim executes its exact UID grant. */
export const AgentLaunchNativeSocketDirectorySchema = z.object({
  path: absolutePath,
  daemonUid: z.number().int().nonnegative(),
}).strict();

const accountSettingsApplicationSchema = z.object({
  pluginId: nonNullString,
  pluginVersion: nonNullString,
  cliVersion: nonNullString,
  localAgentId: nonNullString,
  account: z.record(z.string(), StrictJsonValueSchema),
}).strict();

export const AgentLaunchMaterializationSchema = z.object({
  /** Incumbent lease's retained Agent-owned runtime home, never the canonical Agent HOME. */
  runtimeHome: absolutePath,
  accountSettingsApplication: accountSettingsApplicationSchema.optional(),
  environment: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u), nonNullString),
  selectedMaterials: z.array(z.object({ relativePath: relativeMaterialPath, contentBase64: base64Bytes }).strict()),
}).strict().refine((payload) => new Set(payload.selectedMaterials.map((file) => file.relativePath)).size === payload.selectedMaterials.length);
