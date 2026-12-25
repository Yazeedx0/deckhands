import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { CLAUDE_CODE_VERSION } from '../src/containers.ts';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('the app, the container, and the SDK all use the same Claude Code version', () => {
  const sdk = JSON.parse(read('node_modules/@anthropic-ai/claude-agent-sdk/package.json')) as { claudeCodeVersion: string };
  expect(CLAUDE_CODE_VERSION).toBe(sdk.claudeCodeVersion);
  expect(read('docker/agent/Dockerfile')).toContain(`ARG CLAUDE_CODE_VERSION=${sdk.claudeCodeVersion}\n`);
});
