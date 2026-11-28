import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArticleSchema } from '../src/core.js';
import { ensureHtmlArticle } from '../src/document-model.js';
import { applyStylePreset, captureSnippet, captureStylePreset, creationPreferences, insertSnippet } from '../src/local-presets.js';
import { htmlElements, htmlPlainText, htmlTree } from '../src/html-document.js';

const article = () => ensureHtmlArticle({ schemaVersion: 1, id: 'article-local', mode: 'raw', title: '完整标题', summary: '完整摘要', templateId: 'T01', settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), blocks: [{ id: 'body', type: 'paragraph', runs: [{ text: '第一段不丢失' }] }, { id: 'list', type: 'list', ordered: true, items: [[{ text: '第一项' }], [{ text: '第二项' }]] }, { id: 'photo', type: 'imageCard', assetId: 'img_local', caption: '原始图注' }] });

test('保存常用设置只提取创作偏好，不保存主题、正文或密钥', () => {
  const preferences = creationPreferences({ mode: 'polish', tone: 'formal', targetLength: 1200, topic: '私有主题', text: '私有正文', apiKey: 'secret', writingProfile: { audience: '行业新手', instructions: '短句为主', terminology: '统一名称' } });
  assert.equal(preferences.mode, 'polish');
  assert.equal(preferences.targetLength, 1200);
  assert.equal(preferences.topic, undefined);
  assert.ok(!JSON.stringify(preferences).includes('secret'));
  assert.equal(creationPreferences({ targetLength: -1 }).targetLength, 1000);
  assert.ok(ArticleSchema.safeParse({ ...article(), settings: { writingProfile: preferences.writingProfile } }).success);
});

test('收藏版式复用于新文章时保留全文顺序、列表和图片，不带入旧文章文字', () => {
  const source = article();
  const preset = captureStylePreset(source, '常用版式');
  const other = ensureHtmlArticle({ ...source, html: undefined, title: '另一篇标题', blocks: source.blocks.map(block => block.type === 'paragraph' ? { ...block, runs: [{ text: '另一篇正文' }] } : block) });
  const before = htmlPlainText(other.html);
  const next = applyStylePreset(other, preset);
  assert.equal(htmlPlainText(next.html), before);
  assert.equal(next.title, '另一篇标题');
  assert.ok(!next.html.includes('第一段不丢失'));
  assert.ok(next.html.includes('img_local'));
  assert.equal(preset.kind, 'style');
});

test('固定段落插入选择位置之后，并生成不冲突的HTML标识', () => {
  const source = article();
  const block = source.blocks.find(block => block.type === 'paragraph');
  const snippet = captureSnippet(source, block.id, new Map(), '固定介绍');
  const next = insertSnippet(source, snippet, block.id);
  assert.equal(next.blocks[0].runs[0].text, block.runs[0].text);
  assert.equal(next.blocks[1].runs[0].text, block.runs[0].text);
  const ids = htmlElements(htmlTree(next.html)).map(node => node.attribs['data-node-id']);
  assert.equal(ids.length, new Set(ids).size);
  assert.throws(() => captureSnippet(source, 'not-selected', new Map(), '固定介绍'), /请先/);
});
