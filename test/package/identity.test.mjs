import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('release package preserves the approved MIT license and entrypoint contract', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'pi-signal-private');
  assert.equal(Object.hasOwn(manifest, 'private'), false, 'npm publication must not be blocked by private');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/, 'the default release must not be a prerelease');
  const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8');
  assert.ok(readme.split(/\r?\n/).includes(`pi install npm:${manifest.name}@${manifest.version}`),
    'document installation of the exact release, not only the default npm tag');
  assert.equal(manifest.publishConfig?.tag, 'latest');
  assert.equal(manifest.license, 'MIT');
  assert.ok(manifest.files.includes('LICENSE'));
  const license = (await readFile(new URL('../../LICENSE', import.meta.url), 'utf8')).replace(/\s+/g, ' ');
  assert.ok(license.startsWith('MIT License Copyright (c) 2026 Filippo Milanoli Turlotte '));
  assert.ok(license.includes('Permission is hereby granted, free of charge'));
  assert.ok(license.includes('shall be included in all copies or substantial portions'));
  assert.ok(license.includes('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND'));
  assert.equal(manifest.author, 'Filippo Milanoli Turlotte');
  assert.equal(manifest.type, 'module');
  assert.deepEqual(manifest.pi.extensions, ['./extensions/signal.ts']);
  assert.equal(manifest.peerDependencies['@earendil-works/pi-coding-agent'], '*');
});
