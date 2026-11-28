import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import express from 'express';
import { registerAssistRoutes } from '../server/assist-routes.js';

const nativeFetch = globalThis.fetch;
const inputs = [];
let server, base;
before(async () => {
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://assist-fixture.invalid/')) return nativeFetch(url, options);
    const body = JSON.parse(options.body);
    const input = JSON.parse(body.input ? body.input[1].content[0].text : body.messages[1].content);
    inputs.push(input);
    const result = input.task === 'outline' ? { title: '大纲标题', sections: [{ heading: '背景', points: ['使用现有材料'] }, { heading: '建议', points: ['清楚表达'] }] } : input.task === 'headlines' ? { titles: ['标题一', '标题二', '标题三'], summaries: ['摘要一', '摘要二'] } : { issues: [{ text: input.source === 'invalid-anchor' ? '正文里没有的文字' : '原始正文', suggestion: '可以更清楚地表达', reason: '表述略含糊', kind: 'wording' }] };
    return Response.json({ output_text: JSON.stringify(result) });
  };
  const app = express(); app.use(express.json()); registerAssistRoutes(app);
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { globalThis.fetch = nativeFetch; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
const article = { schemaVersion: 1, id: 'assist-test', mode: 'raw', title: '文章标题', summary: '', templateId: 'T01', settings: {}, blocks: [{ id: 'body', type: 'paragraph', runs: [{ text: '原始正文' }] }], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
const call = body => nativeFetch(`${base}/api/articles/assist`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ ...body, aiProvider: 'personal', aiConfig: { baseUrl: 'https://assist-fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model' } }) });

test('大纲和标题摘要复用个人AI配置，返回结构化结果', async () => {
  const outline = await call({ task: 'outline', topic: '如何清楚地写文章', source: '给定原始素材' });
  assert.equal(outline.status, 200);
  assert.equal((await outline.json()).result.sections.length, 2);
  const headlines = await call({ task: 'headlines', article });
  assert.equal(headlines.status, 200);
  assert.equal((await headlines.json()).result.titles.length, 3);
  assert.ok(inputs.find(input => input.task === 'headlines').article.includes('原始正文'));
});

test('校对只能引用正文中的原文，无效定位会被拒绝', async () => {
  const valid = await call({ task: 'proofread', article, source: '原始素材' });
  assert.equal(valid.status, 200);
  const invalid = await call({ task: 'proofread', article, source: 'invalid-anchor' });
  assert.equal(invalid.status, 502);
  assert.equal((await invalid.json()).error.code, 'AI_ASSIST_FAILED');
});

test('素材过长、缺少文章和未知任务在调用AI前被拒绝', async () => {
  const count = inputs.length;
  for (const body of [{ task: 'outline', topic: '短' }, { task: 'headlines' }, { task: 'proofread', source: '字'.repeat(30001) }, { task: 'publish', article }]) assert.equal((await call(body)).status, 400);
  assert.equal(inputs.length, count);
});
