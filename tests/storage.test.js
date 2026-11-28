import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { deleteArticleHistory, deleteDraft, DRAFT_LIFETIME, HISTORY_LIFETIME, listArticleHistory, listDrafts, loadAIEditAttachments, loadAIEditConversation, loadDraft, loadInputs, loadWorkspaceSession, pruneArticleHistory, saveAIEditAttachments, saveAIEditConversation, saveArticleHistory, saveDraft, saveInputs } from '../src/storage.js';

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

const article = (id = 'article-first') => ({
  id, title: '已定稿的文章', templateId: 'T06',
  html: '<section style="padding:24px;color:#26332f;"><p style="line-height:1.8;">完整正文</p><img data-asset-id="img_first" style="width:65%;"></section>',
  blocks: [{ id: 'image', type: 'imageCard', assetId: 'img_first' }],
  settings: { accountName: '公众号' },
});
const assets = () => new Map([['img_first', { id: 'img_first', url: 'https://example.com/image.png', cacheUrl: '/uploads/img_first.png', expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), blob: new Blob(['image']), previewUrl: 'blob:temporary' }]]);

beforeEach(async () => {
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('weave-local');
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
});

test('升级原有数据库时保留当前草稿并新增历史仓库', async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('weave-local', 3);
    request.onupgradeneeded = () => {
      for (const name of ['assets', 'drafts', 'inputs', 'snapshots', 'aiEditAttachments']) request.result.createObjectStore(name, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise((resolve, reject) => {
    const transaction = db.transaction('drafts', 'readwrite');
    transaction.objectStore('drafts').put({ id: 'current', article: article() });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  db.close();
  assert.deepEqual(await listArticleHistory(), []);
  assert.deepEqual((await loadDraft()).article, article());
});

test('手动保存完整 HTML 和样式，仅保存引用图片的元数据', async () => {
  const source = article();
  const images = assets();
  images.set('img_unused', { id: 'img_unused' });
  const saved = await saveArticleHistory(source, images);
  assert.equal(saved.expiresAt - saved.savedAt, HISTORY_LIFETIME);
  source.html = '未保存的改动';
  const [record] = await listArticleHistory();
  assert.equal(record.article.html, article().html);
  assert.equal(record.assets.length, 1);
  assert.equal(record.assets[0].cacheUrl, '/uploads/img_first.png');
  assert.ok(!Object.hasOwn(record.assets[0], 'blob'));
  assert.ok(!Object.hasOwn(record.assets[0], 'previewUrl'));
  assert.deepEqual(Object.keys(record).sort(), ['article', 'assets', 'expiresAt', 'id', 'savedAt', 'title']);
});

test('自动草稿不会覆盖手动历史，再次保存更新同一条记录并续期', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    const source = article();
    const saved = await saveArticleHistory(source, assets());
    await saveDraft({ article: { ...source, html: '未确认的样式' } });
    assert.equal((await listArticleHistory())[0].article.html, source.html);
    now += 86_400_000;
    const changed = { ...source, title: '更新后的标题', html: '<p style="color:#334455;">最终样式</p>' };
    await saveArticleHistory(changed, assets());
    const records = await listArticleHistory();
    assert.equal(records.length, 1);
    assert.equal(records[0].article.html, changed.html);
    assert.equal(records[0].title, changed.title);
    assert.equal(records[0].expiresAt, saved.expiresAt + 86_400_000);
  } finally { Date.now = originalNow; }
});

test('历史按保存时间倒序排列，删除草稿不影响历史', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    await saveArticleHistory(article('first'), assets());
    now += 1000;
    await saveArticleHistory(article('second'), assets());
    await saveDraft({ article: article('current') });
    await deleteDraft('current');
    assert.deepEqual((await listArticleHistory()).map(record => record.id), ['second', 'first']);
    await deleteArticleHistory('second');
    assert.deepEqual((await listArticleHistory()).map(record => record.id), ['first']);
    await deleteArticleHistory('first');
    assert.deepEqual(await listArticleHistory(), []);
  } finally { Date.now = originalNow; }
});

test('第 30 天到期边界自动清理，未到期记录保留', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    const first = await saveArticleHistory(article('first'), assets());
    now += 1000;
    await saveArticleHistory(article('second'), assets());
    await pruneArticleHistory(first.expiresAt - 1);
    assert.equal((await listArticleHistory()).length, 2);
    now = first.expiresAt;
    assert.deepEqual((await listArticleHistory()).map(record => record.id), ['second']);
    now += 1000;
    assert.deepEqual(await listArticleHistory(), []);
  } finally { Date.now = originalNow; }
});

test('升级旧草稿保留原始素材、快照和附件，首页默认空白且不强制进入编辑', async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('weave-local', 4);
    request.onupgradeneeded = () => {
      for (const name of ['assets', 'drafts', 'inputs', 'snapshots', 'aiEditAttachments']) request.result.createObjectStore(name, { keyPath: 'id' });
      request.result.createObjectStore('history', { keyPath: 'id' }).createIndex('expiresAt', 'expiresAt');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const source = { ...article(), updatedAt: new Date(Date.now() - 60 * 86_400_000).toISOString() };
  const input = { topic: '旧版创作素材', text: '原文', files: [], images: [] };
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(['drafts', 'inputs', 'snapshots', 'aiEditAttachments'], 'readwrite');
    transaction.objectStore('drafts').put({ id: 'current', article: source });
    transaction.objectStore('inputs').put({ id: 'current', input });
    transaction.objectStore('snapshots').put({ id: 'current', snapshot: article('snapshot') });
    transaction.objectStore('aiEditAttachments').put({ id: source.id, attachments: [{ id: 'attachment' }] });
    transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error);
  });
  db.close();
  const [record] = await listDrafts();
  assert.equal(record.id, source.id);
  assert.ok(record.expiresAt > Date.now());
  assert.deepEqual(record.article, source);
  assert.deepEqual(record.generationInput, input);
  assert.equal(record.snapshot.id, 'snapshot');
  assert.deepEqual(await loadAIEditAttachments(source.id), [{ id: 'attachment' }]);
  assert.equal(await loadInputs(), undefined);
  assert.equal(await loadWorkspaceSession(), undefined);
});

test('新文章先保存正文和素材再清空表单，失败则保留输入和页面', async () => {
  const input = { topic: '新文章素材', text: '原文', files: [], images: [] };
  await saveInputs(input);
  const record = await saveDraft({ article: article(), generationInput: input, snapshot: null }, { page: 'edit', clearInput: true });
  assert.equal(record.expiresAt - record.updatedAt, DRAFT_LIFETIME);
  assert.equal(await loadInputs(), undefined);
  assert.deepEqual((await loadDraft(record.id)).generationInput, input);
  assert.deepEqual(await loadWorkspaceSession(), { id: 'current', page: 'edit', articleId: record.id });
  await saveInputs(input);
  const previous = await loadWorkspaceSession();
  await assert.rejects(saveDraft({ article: { ...article(), id: undefined } }, { page: 'edit', clearInput: true }));
  assert.deepEqual((await loadInputs()).input, input);
  assert.deepEqual(await loadWorkspaceSession(), previous);
});

test('多篇草稿独立保存，返回首页保存最后修改且刷新不再自动进入编辑', async () => {
  const first = await saveDraft({ article: article('first'), generationInput: { text: '第一篇素材' } }, { page: 'edit', clearInput: true });
  await saveDraft({ ...first, article: { ...first.article, html: '<p>最后一刻修改</p>' } }, { page: 'create' });
  assert.equal((await loadWorkspaceSession()).page, 'create');
  assert.equal((await loadDraft('first')).article.html, '<p>最后一刻修改</p>');
  await saveDraft({ article: article('second'), generationInput: { text: '第二篇素材' } }, { page: 'edit', clearInput: true });
  assert.deepEqual(new Set((await listDrafts()).map(record => record.id)), new Set(['first', 'second']));
  assert.equal((await loadWorkspaceSession()).articleId, 'second');
  assert.equal((await loadDraft('first')).generationInput.text, '第一篇素材');
});

test('读取、继续编辑、返回和保存快照不续期，修改文章内容后重新计时', async () => {
  const originalNow = Date.now;
  let now = originalNow(); Date.now = () => now;
  try {
    const saved = await saveDraft({ article: article(), generationInput: { text: '素材' }, snapshot: null });
    now += 86_400_000;
    const reopened = await saveDraft(await loadDraft(saved.id), { page: 'edit' });
    const returned = await saveDraft({ ...reopened, snapshot: article('snapshot') }, { page: 'create' });
    assert.equal(returned.updatedAt, saved.updatedAt);
    assert.equal(returned.expiresAt, saved.expiresAt);
    assert.equal((await listDrafts())[0].expiresAt, saved.expiresAt);
    const changed = await saveDraft({ ...returned, article: { ...returned.article, title: '新的标题' } });
    assert.equal(changed.updatedAt, now);
    assert.equal(changed.expiresAt, now + DRAFT_LIFETIME);
  } finally { Date.now = originalNow; }
});

test('草稿到期边界清理附件和编辑位置，保留未到期草稿与手动历史', async () => {
  const originalNow = Date.now;
  let now = originalNow(); Date.now = () => now;
  try {
    const first = await saveDraft({ article: article('first') }, { page: 'edit' });
    await saveAIEditAttachments('first', [{ id: 'first-attachment' }]);
    await saveAIEditConversation('first', [{ id: 'm1', role: 'user', text: '旧对话' }], null);
    now += 1000;
    await saveDraft({ article: article('second') });
    await saveArticleHistory(article('first'), assets());
    assert.equal((await listDrafts(first.expiresAt - 1)).length, 2);
    now = first.expiresAt;
    assert.deepEqual((await listDrafts()).map(record => record.id), ['second']);
    assert.deepEqual(await loadAIEditAttachments('first'), []);
    assert.deepEqual((await loadAIEditConversation('first')).messages, []);
    assert.equal((await loadWorkspaceSession()).page, 'create');
    assert.equal((await listArticleHistory()).length, 1);
  } finally { Date.now = originalNow; }
});

test('AI 对话按文章保存，刷新后恢复待应用方案并结束中断的请求', async () => {
  const copy = article('copy');
  const generationRequest = { id: 'u2', role: 'user', text: '改短', status: 'answered', webSearch: true, requestBase: copy, requestSource: copy };
  const sources = [{ title: '搜索来源', url: 'https://example.com/update', publishedDate: '2026-11-28' }];
  await saveAIEditConversation('first', [
    { id: 'u1', role: 'user', text: '第一轮', status: 'answered', requestBase: copy, requestSource: copy },
    { id: 'a1', role: 'assistant', text: '已应用', status: 'applied', appliedBase: copy, appliedNext: copy },
    { id: 'a2', role: 'assistant', text: '待确认', status: 'pending', sources },
    { id: 'a3', role: 'assistant', text: '丢失的方案', status: 'pending' },
    { id: 'u3', role: 'user', text: '发送中', status: 'pending', requestBase: copy, requestSource: copy },
  ], { base: copy, next: copy, messageId: 'a2', generationRequest, generationSource: copy });
  const { messages, candidate } = await loadAIEditConversation('first');
  assert.deepEqual(messages.map(message => message.status), ['answered', 'applied', 'pending', 'discarded', 'stopped']);
  assert.ok(messages.every(message => !message.requestBase && !message.requestSource && !message.appliedBase && !message.appliedNext));
  assert.equal(candidate.messageId, 'a2');
  assert.equal(candidate.generationRequest.requestBase, undefined);
  assert.equal(candidate.generationRequest.webSearch, true);
  assert.deepEqual(messages.find(message => message.id === 'a2').sources, sources);
  await saveAIEditConversation('first', Array.from({ length: 70 }, (_, index) => ({ id: `m${index}`, role: 'user', text: String(index) })), null);
  const trimmed = await loadAIEditConversation('first');
  assert.equal(trimmed.messages.length, 60);
  assert.equal(trimmed.messages.at(-1).text, '69');
  await saveAIEditConversation('first', [], null);
  assert.deepEqual(await loadAIEditConversation('first'), { messages: [], candidate: null });
});

test('删除单篇草稿只移除对应附件，不影响其他文章、输入和历史', async () => {
  await saveDraft({ article: article('first') });
  await saveDraft({ article: article('second') }, { page: 'edit' });
  await saveAIEditAttachments('first', [{ id: 'one' }]);
  await saveAIEditAttachments('second', [{ id: 'two' }]);
  await saveAIEditConversation('first', [{ id: 'm1', role: 'user', text: '第一篇' }], null);
  await saveAIEditConversation('second', [{ id: 'm2', role: 'user', text: '第二篇' }], null);
  await saveInputs({ topic: '尚未提交的第三篇' });
  await saveArticleHistory(article('first'), assets());
  await deleteDraft('first');
  assert.deepEqual((await listDrafts()).map(record => record.id), ['second']);
  assert.deepEqual(await loadAIEditAttachments('first'), []);
  assert.deepEqual(await loadAIEditAttachments('second'), [{ id: 'two' }]);
  assert.deepEqual((await loadAIEditConversation('first')).messages, []);
  assert.equal((await loadAIEditConversation('second')).messages[0].text, '第二篇');
  assert.equal((await loadWorkspaceSession()).articleId, 'second');
  assert.equal((await loadInputs()).input.topic, '尚未提交的第三篇');
  assert.equal((await listArticleHistory()).length, 1);
  await deleteDraft('second');
  assert.equal((await loadWorkspaceSession()).page, 'create');
});
