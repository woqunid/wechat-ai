import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import express from 'express';
import { registerStaticAssets } from '../server/static-assets.js';
import viteConfig from '../vite.config.js';

test('构建压缩最终落盘内容，避免后续构建处理导致压缩包与原文件不一致', async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'wechat-compress-test-'));
  t.after(async () => {
    assert.ok(path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep + 'wechat-compress-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const source = 'console.log("最终版本");'.repeat(100);
  await fs.writeFile(path.join(directory, 'index-hash.js'), source);
  const plugin = viteConfig.plugins.find(plugin => plugin.name === 'compressed-assets');
  await plugin.writeBundle({ dir: directory }, { main: { type: 'chunk', fileName: 'index-hash.js', code: 'old bundle content' } });
  assert.equal(brotliDecompressSync(await fs.readFile(path.join(directory, 'index-hash.js.br'))).toString(), source);
  assert.equal(gunzipSync(await fs.readFile(path.join(directory, 'index-hash.js.gz'))).toString(), source);
});

test('静态资源协商压缩、保留正确类型和条件请求，HTML 每次检查更新', async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'wechat-static-test-'));
  t.after(async () => {
    assert.ok(path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep + 'wechat-static-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const assets = path.join(directory, 'assets');
  await fs.mkdir(assets);
  const source = 'console.log("压缩资源验证");'.repeat(100);
  const filename = path.join(assets, 'index-testhash.js');
  await Promise.all([
    fs.writeFile(filename, source),
    fs.writeFile(filename + '.br', brotliCompressSync(source)),
    fs.writeFile(filename + '.gz', gzipSync(source)),
    fs.writeFile(path.join(assets, 'plain-testhash.css'), 'body{color:red}'),
    fs.writeFile(path.join(directory, 'index.html'), '<!doctype html><title>Test</title>'),
  ]);
  const app = express();
  registerStaticAssets(app, directory);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [accept, encoding] of [['br, gzip', 'br'], ['gzip', 'gzip'], ['br;q=0.1, gzip;q=1', 'gzip'], ['identity', null], ['gzip;q=0', null]]) {
    const response = await fetch(base + '/assets/index-testhash.js?v=1', { headers: { 'Accept-Encoding': accept } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), encoding);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.match(response.headers.get('cache-control'), /max-age=31536000.*immutable/);
    assert.match(response.headers.get('vary'), /Accept-Encoding/);
    assert.equal(await response.text(), source);
    const cachedStatus = await new Promise((resolve, reject) => {
      http.get(base + '/assets/index-testhash.js?v=1', { headers: { 'Accept-Encoding': accept, 'If-None-Match': response.headers.get('etag') } }, cached => {
        cached.resume();
        cached.once('end', () => resolve(cached.statusCode));
      }).on('error', reject);
    });
    assert.equal(cachedStatus, 304);
  }
  const uncompressed = await fetch(base + '/assets/plain-testhash.css', { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(uncompressed.headers.get('content-encoding'), null);
  assert.equal(await uncompressed.text(), 'body{color:red}');
  const head = await fetch(base + '/assets/index-testhash.js', { method: 'HEAD', headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(head.headers.get('content-encoding'), 'gzip');
  assert.equal(await head.text(), '');
  const html = await fetch(base + '/');
  assert.equal(html.headers.get('cache-control'), 'no-cache');
});
