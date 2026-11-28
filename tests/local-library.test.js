import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { createBackup, importBackup } from '../src/backup.js';
import { cleanupLocalImages, listArticleHistory, listArticleVersions, listDrafts, listLocalRecords, localAssetReferences, MAX_ARTICLE_VERSIONS, saveArticleHistory, saveArticleVersion, saveAsset, saveDraft, saveLocalRecord, updateArticleHistory, writeLocalRecords } from '../src/storage.js';

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;
const article = () => ({ schemaVersion: 1, id: 'article-local', mode: 'raw', title: '备份与恢复', summary: '', templateId: 'T01', settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), blocks: [{ id: 'body', type: 'paragraph', runs: [{ text: '保留中文正文' }] }, { id: 'photo', type: 'imageCard', assetId: 'img_local', caption: '原图' }], html: '<section><h1 data-preview-key="title">备份与恢复</h1><p>保留中文正文</p><img data-asset-id="img_local" alt="原图"></section>' });
const assets = () => new Map([['img_local', { id: 'img_local', mime: 'image/png', url: 'https://example.com/original.png', expiresAt: new Date().toISOString(), deleteToken: 'private-delete-token' }]]);

beforeEach(async () => {
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('weave-local');
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
});

test('归档不受30天清理影响，再次保存保留归档和标签，取消后重新计时', async () => {
  const originalNow = Date.now;
  let now = originalNow(); Date.now = () => now;
  try {
    await saveArticleHistory(article(), assets());
    await updateArticleHistory('article-local', { archived: true, tags: ['活动', ' 活动 ', '品牌'] });
    now += 60 * 86_400_000;
    assert.equal((await listArticleHistory()).length, 1);
    await saveArticleHistory({ ...article(), title: '归档后更新' }, assets());
    const [record] = await listArticleHistory();
    assert.equal(record.expiresAt, null);
    assert.deepEqual(record.tags, ['活动', '品牌']);
    await updateArticleHistory(record.id, { archived: false });
    assert.equal((await listArticleHistory())[0].expiresAt, now + 30 * 86_400_000);
  } finally { Date.now = originalNow; }
});

test('版本保留不同正文，忽略更新时间变化，并限制每篇容量', async () => {
  const originalNow = Date.now;
  let now = originalNow(); Date.now = () => now;
  try {
    const source = article();
    await saveArticleVersion(source, assets());
    await saveArticleVersion({ ...source, updatedAt: '2026-01-01T00:00:00.000Z' }, assets());
    assert.equal((await listArticleVersions(source.id)).length, 1);
    for (let index = 0; index < 35; index++) {
      now++;
      await saveArticleVersion({ ...source, title: `版本${index}` }, assets());
    }
    const versions = await listArticleVersions(source.id);
    assert.equal(versions.length, MAX_ARTICLE_VERSIONS);
    assert.equal(versions[0].article.title, '版本34');
    assert.ok((await localAssetReferences()).has('img_local'));
  } finally { Date.now = originalNow; }
});

test('含原图的备份导入为副本，不覆盖原文，HTML和语义图片使用同一新ID', async () => {
  const source = article();
  const blob = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2])], { type: 'image/png' });
  await saveAsset({ ...assets().get('img_local'), blob }, blob);
  assert.equal((await listLocalRecords('assets'))[0].asset.blob, undefined);
  await saveDraft({ article: source, generationInput: { text: '原始材料' } });
  await saveArticleHistory(source, assets());
  await updateArticleHistory(source.id, { archived: true });
  const backup = await createBackup();
  assert.ok(!JSON.stringify(backup).includes('private-delete-token'));
  assert.equal(await importBackup(backup), 1);
  const histories = await listArticleHistory();
  assert.equal(histories.length, 2);
  const copy = histories.find(record => record.id !== source.id);
  assert.ok(copy.archivedAt);
  assert.ok(!copy.article.html.includes('img_local'));
  const imageId = copy.article.blocks.find(block => block.type === 'imageCard').assetId;
  assert.ok(copy.article.html.includes(imageId));
  const importedImage = (await listLocalRecords('assets')).find(record => record.id === imageId);
  assert.deepEqual(new Uint8Array(await importedImage.blob.arrayBuffer()), new Uint8Array(await blob.arrayBuffer()));
  assert.equal(importedImage.asset.url, undefined);
  assert.equal((await listDrafts()).length, 2);
});

test('缺图或损坏的备份不会写入部分文章', async () => {
  await saveDraft({ article: article() });
  await assert.rejects(createBackup(), /缺少本地原图/);
  const bad = { format: 'weave-backup', version: 1, records: { drafts: [{ id: 'article-local', article: article() }] }, assets: [] };
  await assert.rejects(importBackup(bad), /缺少正文引用的图片/);
  assert.equal((await listDrafts()).length, 1);
  await assert.rejects(writeLocalRecords({ library: [{ id: 'valid' }, {}] }));
  assert.deepEqual(await listLocalRecords('library'), []);
});

test('正文之外保存的封面也包含在备份中，导入后仍指向本地图片', async () => {
  const source = { ...article(), publishing: { coverAssetId: 'img_cover' } };
  for (const id of ['img_local', 'img_cover']) await saveAsset({ id, mime: 'image/png', kind: id === 'img_cover' ? 'cover' : undefined }, new Blob(['image'], { type: 'image/png' }));
  await saveDraft({ article: source });
  const backup = await createBackup();
  assert.equal(backup.assets.length, 2);
  await importBackup(backup);
  const copy = (await listDrafts()).find(record => record.id !== source.id);
  const cover = (await listLocalRecords('assets')).find(record => record.id === copy.article.publishing.coverAssetId);
  assert.equal(cover.asset.kind, 'cover');
  assert.equal(await cover.blob.text(), 'image');
});

test('清理只移除无引用图片，保留归档、版本、封面与收藏引用', async () => {
  const source = { ...article(), publishing: { coverAssetId: 'img_cover' } };
  for (const id of ['img_local', 'img_cover', 'img_snippet', 'img_version', 'img_unused']) await saveAsset({ id, mime: 'image/png' }, new Blob(['image'], { type: 'image/png' }));
  await saveDraft({ article: source });
  await saveArticleVersion({ ...source, blocks: [...source.blocks, { id: 'old', type: 'imageCard', assetId: 'img_version' }] });
  await saveLocalRecord('library', { id: 'snippet', kind: 'snippet', name: '收藏图文', html: '<p><img data-asset-id="img_snippet"></p>' });
  const result = await cleanupLocalImages();
  assert.equal(result.images, 1);
  assert.deepEqual((await listLocalRecords('assets')).map(record => record.id).sort(), ['img_cover', 'img_local', 'img_snippet', 'img_version']);
});

test('常用文字素材随备份恢复，当前创作偏好不被覆盖', async () => {
  await saveLocalRecord('library', { id: 'material', kind: 'material', name: '品牌资料', text: '固定品牌介绍', savedAt: Date.now() });
  await saveLocalRecord('preferences', { id: 'creation', value: { tone: 'formal' } });
  const backup = await createBackup();
  await saveLocalRecord('preferences', { id: 'creation', value: { tone: 'plain' } });
  await importBackup(backup);
  assert.equal((await listLocalRecords('library')).filter(record => record.kind === 'material').length, 2);
  assert.equal((await listLocalRecords('preferences'))[0].value.tone, 'plain');
});
