import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchModels, getAIStatus, resolveAIConfig, resolveCredentials, resolveRequestAIConfig } from '../server/ai-config.js';

test('个人 AI 请求使用本次请求的密钥，不回退到平台密钥', async () => {
  const previous = Object.fromEntries(['AI_BASE_URL', 'AI_API_KEY', 'AI_MODEL'].map(key => [key, process.env[key]]));
  process.env.AI_BASE_URL = 'https://platform.example.com/v1';
  process.env.AI_API_KEY = 'platform-secret';
  process.env.AI_MODEL = 'platform-model';
  try {
    await assert.rejects(
      resolveRequestAIConfig({ aiProvider: 'personal', aiConfig: { baseUrl: 'https://personal.example.com/v1', model: 'personal-model' } }),
      error => error.code === 'INVALID_AI_KEY',
    );
    const config = await resolveRequestAIConfig({ aiProvider: 'personal', aiConfig: { baseUrl: 'https://personal.example.com/v1', apiKey: 'personal-secret', model: 'personal-model' } });
    assert.equal(config.apiKey, 'personal-secret');
    assert.equal(config.model, 'personal-model');
    assert.equal(getAIStatus().model, 'platform-model');
    assert.equal(Object.hasOwn(getAIStatus(), 'apiKey'), false);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('模型列表并发查询只发送一次上游请求，缓存区分密钥并支持主动刷新', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    await new Promise(resolve => setTimeout(resolve, 10));
    return Response.json({ data: [{ id: `model-${requests}` }] });
  });
  const config = { baseUrl: 'https://model-cache-test.invalid/v1', apiKey: 'first-key' };
  const models = await Promise.all(Array.from({ length: 20 }, () => fetchModels(config)));
  assert.equal(requests, 1);
  assert.ok(models.every(value => value[0] === 'model-1'));
  await fetchModels(config);
  assert.equal(requests, 1);
  await Promise.all(Array.from({ length: 10 }, () => fetchModels(config, { refresh: true })));
  assert.equal(requests, 2);
  await fetchModels({ ...config, apiKey: 'second-key' });
  assert.equal(requests, 3);
});

test('模型发现失败短暂缓存，主动刷新可立即重试', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return requests === 1 ? new Response('', { status: 503 }) : Response.json({ data: [{ id: 'recovered' }] });
  });
  const config = { baseUrl: 'https://model-failure-test.invalid/v1', apiKey: 'test-key' };
  await assert.rejects(fetchModels(config), { code: 'AI_MODELS_UPSTREAM_ERROR' });
  await assert.rejects(fetchModels(config), { code: 'AI_MODELS_UPSTREAM_ERROR' });
  assert.equal(requests, 1);
  assert.deepEqual(await fetchModels(config, { refresh: true }), ['recovered']);
});

test('未指定模型时，平台自动发现同样合并并发请求', async t => {
  const values = { AI_BASE_URL: 'https://platform-cache-test.invalid/v1', AI_API_KEY: 'platform-test-key', AI_MODEL: '' };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  Object.assign(process.env, values);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    await new Promise(resolve => setTimeout(resolve, 10));
    return Response.json({ data: [{ id: 'discovered' }] });
  });
  const results = await Promise.all(Array.from({ length: 20 }, () => resolveAIConfig()));
  assert.equal(requests, 1);
  assert.ok(results.every(config => config.model === 'discovered'));
});

test('公网个人 AI 使用 HTTPS，本地和局域网模型仍可使用 HTTP', () => {
  for (const host of ['localhost', '127.0.0.1', '192.168.1.20', '10.0.0.2', '172.16.1.2', '[::1]', '[fd00::1]', 'model.local', 'ollama']) {
    assert.ok(resolveCredentials({ baseUrl: `http://${host}:11434/v1`, apiKey: 'local-key' }));
  }
  assert.throws(() => resolveCredentials({ baseUrl: 'http://api.example.com/v1', apiKey: 'remote-key' }), { code: 'INSECURE_AI_URL' });
  assert.ok(resolveCredentials({ baseUrl: 'https://api.example.com/v1', apiKey: 'remote-key' }));
});
