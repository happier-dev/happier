export const releasedClaudePreset = { name: 'Released editor preset', createdAt: 1, updatedAt: 1, isBuiltIn: false };

export function releasedTypedClaudePreset(input: { address: string; model: string; token: string; minimaxToken: string }) {
  return {
    ...releasedClaudePreset,
    id: 'editor-typed',
    envVarRequirements: [],
    environmentVariables: [
      { name: 'ANTHROPIC_BASE_URL', value: input.address },
      { name: 'ANTHROPIC_AUTH_TOKEN', value: input.token },
      { name: 'ANTHROPIC_MODEL', value: input.model },
      { name: 'MINIMAX_AUTH_TOKEN', value: input.minimaxToken },
    ],
  };
}
