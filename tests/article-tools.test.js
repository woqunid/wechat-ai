import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleLocation, ensureHtmlArticle, reconcileHtmlArticle } from '../src/document-model.js';
import { publicationChecks } from '../src/publication-check.js';
import { coverCrop } from '../src/cover-canvas.js';
import { htmlPlainText } from '../src/html-document.js';
import { AssistRequestSchema, AssistResponseSchemas, outlineText } from '../src/assistant-tools.js';

const article = () => ensureHtmlArticle({ schemaVersion: 1, id: 'article-tools', mode: 'raw', title: '标题', summary: '', templateId: 'T01', settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), blocks: [{ id: 'body', type: 'paragraph', runs: [{ text: '这是一段用于验证内容完整性的正文，需要始终保留。' }] }] });

test('标题摘要修改保留原有版式，原来没有摘要时可以新增', () => {
  const original = article();
  const next = reconcileHtmlArticle(original, { ...original, title: '更新标题', summary: '新增摘要' });
  assert.equal(next.title, '更新标题');
  assert.equal(next.summary, '新增摘要');
  assert.ok(next.html.includes('新增摘要'));
  assert.ok(articleLocation(next, 'summary').startsWith('html:'));
  assert.deepEqual(next.blocks, original.blocks);
  assert.ok(htmlPlainText(next.html).includes('这是一段用于验证内容完整性的正文'));
});

test('发布前检查定位占位、重复及素材中没有的数字，不修改文章', () => {
  const source = article();
  const paragraph = source.blocks[0];
  const value = { ...source, blocks: [...source.blocks, { ...paragraph, id: 'duplicate' }, { id: 'pending', type: 'paragraph', runs: [{ text: '待补充：参与者共300人。' }] }] };
  const before = JSON.stringify(value);
  const checks = publicationChecks(value, new Map(), '原始活动材料：参与者共200人。');
  assert.ok(checks.some(check => check.key === 'block:duplicate' && check.message.includes('重复')));
  assert.ok(checks.some(check => check.key === 'block:pending' && check.message.includes('占位')));
  assert.ok(checks.some(check => check.message.includes('300人')));
  assert.equal(JSON.stringify(value), before);
});

test('封面裁剪在宽图、竖图和放大后都保持比例并限制在原图范围内', () => {
  for (const [width, height] of [[2400, 1200], [900, 1600], [1200, 1200]]) for (const ratio of [2.35, 1]) for (const zoom of [1, 3]) {
    const crop = coverCrop(width, height, ratio, zoom, 1, 1);
    assert.ok(Math.abs(crop.width / crop.height - ratio) < 0.0001);
    assert.ok(crop.x >= 0 && crop.y >= 0);
    assert.ok(crop.x + crop.width <= width + 0.0001);
    assert.ok(crop.y + crop.height <= height + 0.0001);
  }
});

test('创作辅助限制输出长度，未配置文章不能伪装成有效正文', () => {
  const result = AssistResponseSchemas.outline.parse({ title: '写作方向', sections: [{ heading: '先介绍问题', points: ['已有背景'] }, { heading: '再说明做法', points: ['已有建议'] }] });
  assert.ok(outlineText(result).includes('2. 再说明做法'));
  assert.ok(!AssistResponseSchemas.headlines.safeParse({ titles: ['字'.repeat(65)], summaries: ['摘要'] }).success);
  assert.ok(!AssistRequestSchema.safeParse({ task: 'headlines', article: {} }).success);
});
