import { ArticleSchema, uid } from './core.js';
import { ensureHtmlArticle } from './document-model.js';
import { sanitizeHtml } from './html-document.js';
import { DRAFT_LIFETIME, HISTORY_LIFETIME, listLocalRecords, writeLocalRecords } from './storage.js';

export const MAX_BACKUP_BYTES = 150 * 1024 * 1024;
const stores = ['drafts', 'history', 'versions', 'library', 'preferences'];
const imageId = /^img_[\w-]{3,80}$/;
const clean = value => {
  if (Array.isArray(value)) return value.map(clean);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !['apiKey', 'deleteToken', 'previewUrl', 'blob'].includes(key)).map(([key, item]) => [key, clean(item)]));
};

export function referencedImageIds(value, ids = new Set()) {
  if (!value || typeof value !== 'object') return ids;
  for (const [key, item] of Object.entries(value)) {
    if (['id', 'assetId', 'coverAssetId'].includes(key) && typeof item === 'string' && imageId.test(item)) ids.add(item);
    else if (key === 'imageAssetIds' && Array.isArray(item)) item.forEach(id => ids.add(id));
    else if (key !== 'blob') referencedImageIds(item, ids);
  }
  return ids;
}

async function encodeImage(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 32768) binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
  return btoa(binary);
}

export async function createBackup(articleId) {
  const values = await Promise.all([...stores, 'assets'].map(listLocalRecords));
  const records = Object.fromEntries(stores.map((name, index) => [name, values[index].filter(record => !articleId || record.id === articleId || record.articleId === articleId).map(clean)]));
  const ids = referencedImageIds(records);
  const images = values.at(-1).filter(record => ids.has(record.id));
  const missing = [...ids].filter(id => !images.some(record => record.id === id && record.blob));
  if (missing.length) throw new Error(`${missing.length} 张图片缺少本地原图，请在编辑器中补齐后再备份`);
  const total = images.reduce((sum, record) => sum + record.blob.size, 0);
  if (total > 100 * 1024 * 1024) throw new Error('图片总量超过100 MB，请逐篇备份');
  const assets = [];
  for (const record of images) assets.push({ id: record.id, asset: clean(record.asset), mime: record.blob.type || record.asset.mime, size: record.blob.size, data: await encodeImage(record.blob) });
  const backup = { format: 'weave-backup', version: 1, createdAt: new Date().toISOString(), records, assets };
  if (new Blob([JSON.stringify(backup)]).size > MAX_BACKUP_BYTES) throw new Error('备份超过150 MB，请逐篇备份');
  return backup;
}

export function remapStoredIds(value, mapping) {
  if (typeof value === 'string') {
    if (mapping.has(value)) return mapping.get(value);
    return value.replace(/(data-asset-id=["'])(img_[\w-]+)(["'])/g, (match, start, id, end) => `${start}${mapping.get(id) || id}${end}`);
  }
  if (Array.isArray(value)) return value.map(item => remapStoredIds(item, mapping));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapStoredIds(item, mapping)]));
  return value;
}

export async function importBackup(backup) {
  if (backup?.format !== 'weave-backup' || backup.version !== 1 || !backup.records || !Array.isArray(backup.assets)) throw new Error('请选择 Weave 导出的文章备份文件');
  if (new Blob([JSON.stringify(backup)]).size > MAX_BACKUP_BYTES) throw new Error('备份文件不能超过150 MB');
  if (backup.assets.length > 1000) throw new Error('备份中的图片数量过多');
  const mapping = new Map();
  const records = Object.fromEntries(stores.map(name => {
    const values = backup.records[name] || [];
    if (!Array.isArray(values) || values.length > 3000) throw new Error('备份记录格式不正确或数量过多');
    return [name, values];
  }));
  for (const record of records.library) {
    if (!record || typeof record.id !== 'string' || typeof record.name !== 'string' || record.name.length > 40 || !['style', 'snippet', 'profile'].includes(record.kind)) throw new Error('备份中的收藏格式不正确');
    if (record.kind === 'snippet') record.html = sanitizeHtml(record.html);
    if (record.kind === 'style' && (!ArticleSchema.shape.templateId.safeParse(record.templateId).success || typeof record.page !== 'string' || !record.styles || Object.values(record.styles).some(value => typeof value !== 'string'))) throw new Error('备份中的版式格式不正确');
  }
  for (const name of ['drafts', 'history', 'versions']) {
    for (const record of records[name]) {
      const parsed = ArticleSchema.safeParse(record.article);
      if (!parsed.success || (name === 'versions' ? record.articleId : record.id) !== parsed.data.id) throw new Error('备份中的文章格式不完整，未导入任何内容');
      record.article = ensureHtmlArticle(parsed.data);
      if (!mapping.has(record.article.id)) mapping.set(record.article.id, uid('article'));
    }
  }
  const now = Date.now();
  const importedAssets = [];
  let total = 0;
  for (const image of backup.assets) {
    if (!imageId.test(image.id) || mapping.has(image.id) || !['image/jpeg', 'image/png', 'image/webp'].includes(image.mime) || typeof image.data !== 'string' || image.data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(image.data)) throw new Error('备份中的图片格式不正确');
    if (image.data.length > 14 * 1024 * 1024) throw new Error('单张图片不能超过10 MB');
    const binary = atob(image.data);
    if (binary.length !== image.size || binary.length > 10 * 1024 * 1024 || (total += binary.length) > 100 * 1024 * 1024) throw new Error('备份中的图片大小不正确');
    const id = uid('img');
    mapping.set(image.id, id);
    const metadata = clean(image.asset || {});
    delete metadata.url; delete metadata.cacheUrl;
    importedAssets.push({ id, asset: { ...metadata, id, mime: image.mime, expiresAt: new Date(0).toISOString(), pasteStatus: 'broken' }, blob: new Blob([Uint8Array.from(binary, char => char.charCodeAt(0))], { type: image.mime }) });
  }
  for (const id of referencedImageIds(records)) if (!mapping.has(id)) throw new Error('备份缺少正文引用的图片，未导入任何内容');
  for (const name of ['drafts', 'history', 'versions']) {
    records[name] = records[name].map(record => {
      const next = remapStoredIds(clean(record), mapping);
      if (name === 'drafts') Object.assign(next, { updatedAt: now, expiresAt: now + DRAFT_LIFETIME });
      if (name === 'history') Object.assign(next, { savedAt: now, expiresAt: next.archivedAt ? null : now + HISTORY_LIFETIME });
      if (name === 'versions') next.id = uid('version');
      next.assets = (next.assets || []).map(asset => ({ ...importedAssets.find(item => item.id === asset.id)?.asset }));
      return next;
    });
  }
  for (const draft of records.drafts) {
    if (!records.history.some(record => record.id === draft.id)) records.history.push({ id: draft.id, title: draft.article.title || '未命名文章', article: draft.article, assets: importedAssets.filter(asset => referencedImageIds(draft).has(asset.id)).map(asset => asset.asset), savedAt: now, expiresAt: now + HISTORY_LIFETIME });
  }
  records.library = records.library.map(record => ({ ...remapStoredIds(clean(record), mapping), id: uid('library') }));
  // Importing articles must not replace the user's current preferences.
  records.preferences = [];
  await writeLocalRecords({ ...records, assets: importedAssets });
  return new Set([...records.drafts, ...records.history].map(record => record.id)).size;
}
