import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDocs } from '../src/docs.js';
import { createApiRouter } from '../src/httpApi.js';
import { withRequestAuthority } from '../src/requestAuthority.js';
import { tmpHome } from './tmphome.js';

const limit = 2 * 1024 * 1024;
const canInspectMetadata = process.platform === 'darwin' || (process.platform === 'linux' && existsSync('/usr/bin/python3'));

function fixture(authentication) {
  const home = tmpHome();
  const extra = tmpHome();
  const app = express();
  app.use('/api', createApiRouter({ token: 'good', docs: createDocs({ home, extraRoots: [extra] }), authentication }));
  const client = request(app);
  const read = (path) => client.get('/api/file').set('Authorization', 'Bearer good').query({ path, edit: 1 });
  const save = (path, revision, content) => client.put('/api/file').set('Authorization', 'Bearer good').send({ path, revision, content });
  const file = join(home, 'notes.md');
  writeFileSync(file, '# original\n');
  return { client, home, extra, file, read, save };
}

describe.skipIf(!canInspectMetadata)('inline file editing', () => {
  it.each([['notes.markdown', 'markdown', '\r\n'], ['index.HTM', 'html', '\r'], ['index.html', 'html', '\n']])(
    'returns a complete snapshot and atomically preserves BOM, line endings and permissions for %s', async (name, type, ending) => {
      const { client, home, read, save } = fixture();
      const file = join(home, name);
      const original = `\uFEFFalpha${ending}beta${ending}`;
      writeFileSync(file, original);
      chmodSync(file, 0o640);
      const before = statSync(file);
      const old = await read(file).query({ mtime: before.mtimeMs }).expect(200);
      expect(old.body).toEqual({ name, type, content: 'alpha\nbeta\n', size: before.size,
        mtimeMs: before.mtimeMs, birthtimeMs: before.birthtimeMs, revision: expect.any(String) });
      const preview = await client.get('/api/file').set('Authorization', 'Bearer good').query({ path: file }).expect(200);
      expect(preview.body.content).toBe(original.slice(1));
      expect(preview.body).not.toHaveProperty('revision');

      const saved = await save(file, old.body.revision, '新文字\nbeta\n').expect(200);
      const after = statSync(file);
      expect(after.ino).not.toBe(before.ino);
      expect(after.mode & 0o777).toBe(0o640);
      expect(after.uid).toBe(before.uid);
      expect(after.gid).toBe(before.gid);
      expect(readFileSync(file, 'utf8')).toBe(`\uFEFF新文字${ending}beta${ending}`);
      expect(saved.body).toEqual({ name, type, content: '新文字\nbeta\n', size: after.size,
        mtimeMs: after.mtimeMs, birthtimeMs: after.birthtimeMs, revision: expect.any(String) });
      expect(saved.body.revision).not.toBe(old.body.revision);
      expect((await read(file).expect(200)).body).toEqual(saved.body);
      expect(readdirSync(home).sort()).toEqual([name, 'notes.md'].sort());
    },
  );

  it.skipIf(process.platform !== 'darwin')('does not replace a document with extended metadata', async () => {
    const { file, read, save } = fixture();
    const revision = (await read(file).expect(200)).body.revision;
    execFileSync('/usr/bin/xattr', ['-w', 'com.handmux.file-edit-test', 'keep', file]);
    await read(file).expect(403);
    await save(file, revision, 'do not overwrite').expect(403);
    expect(execFileSync('/usr/bin/xattr', ['-p', 'com.handmux.file-edit-test', file], { encoding: 'utf8' }).trim()).toBe('keep');
    expect(readFileSync(file, 'utf8')).toBe('# original\n');
  });

  it.skipIf(process.platform !== 'linux' || !existsSync('/usr/bin/python3'))('does not discard Linux user xattrs', async () => {
    const { file, read, save } = fixture();
    const revision = (await read(file).expect(200)).body.revision;
    execFileSync('/usr/bin/python3', ['-I', '-S', '-c',
      'import os,sys; os.setxattr(sys.argv[1], "user.handmux_test", b"keep")', file]);
    await read(file).expect(403);
    await save(file, revision, 'do not overwrite').expect(403);
    const attributes = execFileSync('/usr/bin/python3', ['-I', '-S', '-c',
      'import os,sys; sys.stdout.buffer.write(os.getxattr(sys.argv[1], "user.handmux_test"))', file]);
    expect(attributes.toString()).toBe('keep');
    expect(readFileSync(file, 'utf8')).toBe('# original\n');
  });

  it('refuses stale revisions, serializes concurrent writes and never creates a missing target', async () => {
    const { file, read, save } = fixture();
    const { body: { revision } } = await read(file).expect(200);
    writeFileSync(file, '# external\n');
    await save(file, revision, 'stale').expect(409);
    expect(readFileSync(file, 'utf8')).toBe('# external\n');

    const current = (await read(file).expect(200)).body.revision;
    const results = await Promise.all([save(file, current, 'first'), save(file, current, 'second')]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(readFileSync(file, 'utf8')).toBe(results.find(({ status }) => status === 200).body.content);
    unlinkSync(file);
    await save(file, current, 'missing').expect(404);
    await read(file).expect(404);
  });

  it('keeps ineligible paths and non-uniform or non-UTF-8 documents read-only', async () => {
    const { home, extra, file, read, save } = fixture();
    const { body: { revision } } = await read(file).expect(200);
    mkdirSync(join(home, '.hidden'));
    mkdirSync(join(home, 'folder'));
    mkdirSync(join(home, 'directory.md'));
    symlinkSync(file, join(home, 'alias.md'));
    symlinkSync(join(home, 'folder'), join(home, 'alias'));
    linkSync(file, join(home, 'linked.md'));
    const paths = [join(extra, 'outside.md'), join(home, '.hidden', 'note.md'), join(home, '.note.md'),
      join(home, 'plain.txt'), join(home, 'folder', 'inside.md'), join(home, 'locked.md')];
    for (const path of paths) writeFileSync(path, 'text');
    chmodSync(join(home, 'locked.md'), 0o444);
    for (const path of [...paths.filter((path) => path !== join(home, 'folder', 'inside.md')),
      join(home, 'alias.md'), join(home, 'alias', 'inside.md'), join(home, 'linked.md'), file, join(home, 'directory.md')]) {
      const response = await read(path);
      expect(response.status, path).toBeGreaterThanOrEqual(400);
      expect(response.status, path).toBeLessThan(500);
      expect((await save(path, revision, 'should not write')).status, path).toBe(response.status);
    }
    unlinkSync(join(home, 'linked.md'));
    for (const data of [Buffer.from([0xff, 0xfe, 0x61, 0]), Buffer.from([0xc3, 0x28]), 'a\r\nb\n', 'a\0b']) {
      writeFileSync(file, data);
      await read(file).expect(415);
    }
  });

  it('authenticates before parsing and retains authority through the dedicated JSON parser', async () => {
    const { client, file, read } = fixture();
    await client.get('/api/file').query({ path: file, edit: 1 }).expect(401);
    await client.put('/api/file').type('json').send('{').expect(401);
    await client.put('/api/file').set('Authorization', 'Bearer good').type('json').send('{').expect(400);
    await read(file).expect(200);

    const revoked = fixture((_req, _res, next) => withRequestAuthority(() => {
      throw Object.assign(new Error('not active'), { status: 401, code: 'auth_required' });
    }, next));
    const { body: { revision } } = await revoked.read(revoked.file).expect(200);
    await revoked.save(revoked.file, revision, 'denied').expect(401);
    expect(readFileSync(revoked.file, 'utf8')).toBe('# original\n');
    expect(readdirSync(revoked.home)).toEqual(['notes.md']);
  });

  it('bounds both file bytes and JSON independently of the global router parser', async () => {
    const { client, file, read, save } = fixture();
    const initial = (await read(file).expect(200)).body.revision;
    const content = '\t'.repeat(limit);
    const saved = await save(file, initial, content).expect(200);
    expect(saved.body.size).toBe(limit);
    await save(file, saved.body.revision, `${content}x`).expect(413);
    await client.put('/api/file').set('Authorization', 'Bearer good').type('json')
      .send(`{"path":${JSON.stringify(file)},"revision":${JSON.stringify(saved.body.revision)},"content":"${'\\u0009'.repeat(limit)}"}`)
      .expect(200);
    await client.put('/api/file').set('Authorization', 'Bearer good').type('json')
      .send(`{"path":${JSON.stringify(file)},"padding":"${'x'.repeat(13 * 1024 * 1024)}"}`).expect(413);
    writeFileSync(file, 'x'.repeat(limit + 1));
    await read(file).expect(413);
  });

  it('validates normalized text and the final on-disk byte size before replacing the file', async () => {
    const { file, read, save } = fixture();
    writeFileSync(file, '\uFEFFone\r\ntwo');
    const { body: { revision } } = await read(file).expect(200);
    for (const content of ['lone\rsplit', 'nul\0', '\ud800']) await save(file, revision, content).expect(400);
    await save(file, revision, '\n'.repeat(limit / 2)).expect(413);
    expect(readFileSync(file, 'utf8')).toBe('\uFEFFone\r\ntwo');
    expect((await save(file, revision, '').expect(200)).body.content).toBe('');
    expect(readFileSync(file, 'utf8')).toBe('\uFEFF');
  });
});
