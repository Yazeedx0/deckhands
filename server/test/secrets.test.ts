import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Keychain } from '../src/secrets.ts';

// A stand-in for macOS's `security`, so tests never touch the real Keychain.
let dir: string;
let keychain: Keychain;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'secrets-'));
  writeFileSync(join(dir, 'security'), `#!/bin/bash
echo "$@" >> "${dir}/arguments"
if [ "$1" = "-i" ]; then sed -E 's/.*-X ([0-9a-f]+).*/\\1/' | xxd -r -p > "${dir}/saved"
elif [ -f "${dir}/saved" ]; then cat "${dir}/saved"; echo; else exit 44; fi\n`);
  chmodSync(join(dir, 'security'), 0o755);
  keychain = new Keychain(join(dir, 'security'));
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

test('a saved secret is read back exactly, and never shows up in the process list', () => {
  const secret = 'p"a\'ss $(x) \\ ü\nline two';
  keychain.set('project-values', secret);
  expect(keychain.get('project-values')).toBe(secret);
  const commandLines = readFileSync(join(dir, 'arguments'), 'utf8');
  const encoded = Buffer.from(secret).toString('base64');
  for (const form of ['line two', encoded, Buffer.from(secret).toString('hex'), Buffer.from(encoded).toString('hex')]) expect(commandLines).not.toContain(form);
});
test('a secret that was never saved is simply missing', () => { expect(keychain.get('nothing')).toBeUndefined(); });
test('the owner’s Claude token is read as it was typed', () => {
  writeFileSync(join(dir, 'saved'), 'sk-ant-oat01-abc');
  expect(keychain.claudeToken()).toBe('sk-ant-oat01-abc');
});
test('odd names are refused', () => { expect(() => keychain.set('a" -w x', 'y')).toThrow(/name/); });
