import { referencedImageIds } from './asset-references.js';

const DB = 'weave-local';
export const DRAFT_LIFETIME = 30 * 86_400_000;

const draftContent = draft => JSON.stringify([draft.article, draft.generationInput ?? null]);
const draftRecord = (draft, previous, now = Date.now()) => {
  const updatedAt = previous && draftContent(previous) === draftContent(draft) ? previous.updatedAt : now;
  return { ...draft, id: draft.article.id, updatedAt, expiresAt: updatedAt + DRAFT_LIFETIME };
};

const openDb = () => new Promise((resolve, reject) => {
  const request = indexedDB.open(DB, 7);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' });
    for (const name of ['drafts', 'inputs', 'snapshots', 'aiEditAttachments', 'aiEditConversations']) {
      if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
    }
    if (!db.objectStoreNames.contains('workspace')) {
      db.createObjectStore('workspace', { keyPath: 'id' });
      const transaction = request.transaction;
      const drafts = transaction.objectStore('drafts');
      const legacy = drafts.get('current');
      const input = transaction.objectStore('inputs').get('current');
      const snapshot = transaction.objectStore('snapshots').get('current');
      let remaining = 3;
      for (const item of [legacy, input, snapshot]) item.onsuccess = () => {
        if (--remaining || !legacy.result?.article) return;
        const previous = legacy.result;
        const generationInput = Object.hasOwn(previous, 'generationInput') ? previous.generationInput : input.result?.input;
        const savedSnapshot = Object.hasOwn(previous, 'snapshot') ? previous.snapshot : snapshot.result?.snapshot;
        drafts.put(draftRecord({ article: previous.article, generationInput: generationInput ?? null, snapshot: savedSnapshot ?? null }, null));
        drafts.delete('current');
        if (JSON.stringify(input.result?.input) === JSON.stringify(generationInput)) transaction.objectStore('inputs').clear();
        transaction.objectStore('snapshots').clear();
      };
    }
    if (!db.objectStoreNames.contains('history')) {
      const history = db.createObjectStore('history', { keyPath: 'id' });
      history.createIndex('expiresAt', 'expiresAt');
    }
    if (!db.objectStoreNames.contains('versions')) {
      const versions = db.createObjectStore('versions', { keyPath: 'id' });
      versions.createIndex('articleId', 'articleId');
    }
    for (const name of ['preferences', 'library']) {
      if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const transact = async (storeName, action, value) => {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, action === 'get' ? 'readonly' : 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = action === 'get' ? store.get('current') : action === 'delete' ? store.delete(value.id) : store.put({ id: 'current', ...value });
      let resultValue;
      request.onsuccess = () => { resultValue = request.result; };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve(resultValue);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('本地存储失败'));
    });
  } finally {
    db.close();
  }
};

export async function saveDraft(draft, { page, clearInput = false } = {}) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(['drafts', 'workspace', 'inputs'], 'readwrite');
      const drafts = transaction.objectStore('drafts');
      const request = drafts.get(draft.article.id);
      let record;
      request.onsuccess = () => {
        record = draftRecord(draft, request.result);
        drafts.put(record);
        if (page) transaction.objectStore('workspace').put({ id: 'current', page, articleId: page === 'edit' ? record.id : null });
        if (clearInput) transaction.objectStore('inputs').clear();
      };
      transaction.oncomplete = () => resolve(record);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('草稿保存失败'));
    });
  } finally { db.close(); }
}

export async function loadDraft(id) {
  const records = await listDrafts();
  return id ? records.find(record => record.id === id) : records[0];
}

export async function listDrafts(now = Date.now()) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(['drafts', 'aiEditAttachments', 'aiEditConversations', 'workspace'], 'readwrite');
      const request = transaction.objectStore('drafts').getAll();
      let records;
      request.onsuccess = () => {
        records = request.result.filter(record => record.expiresAt > now).sort((a, b) => b.updatedAt - a.updatedAt);
        for (const record of request.result.filter(record => record.expiresAt <= now)) {
          transaction.objectStore('drafts').delete(record.id);
          transaction.objectStore('aiEditAttachments').delete(record.id);
          transaction.objectStore('aiEditConversations').delete(record.id);
        }
        const session = transaction.objectStore('workspace').get('current');
        session.onsuccess = () => {
          if (session.result?.page === 'edit' && !records.some(record => record.id === session.result.articleId))
            transaction.objectStore('workspace').put({ id: 'current', page: 'create', articleId: null });
        };
      };
      transaction.oncomplete = () => resolve(records);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('草稿读取失败'));
    });
  } finally { db.close(); }
}

export async function deleteDraft(id) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(['drafts', 'aiEditAttachments', 'aiEditConversations', 'workspace'], 'readwrite');
      transaction.objectStore('drafts').delete(id);
      transaction.objectStore('aiEditAttachments').delete(id);
      transaction.objectStore('aiEditConversations').delete(id);
      const request = transaction.objectStore('workspace').get('current');
      request.onsuccess = () => {
        if (request.result?.articleId === id) transaction.objectStore('workspace').put({ id: 'current', page: 'create', articleId: null });
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('草稿删除失败'));
    });
  } finally { db.close(); }
}

export const loadWorkspaceSession = () => transact('workspace', 'get');
export const saveInputs = input => transact('inputs', 'put', { input });
export const loadInputs = () => transact('inputs', 'get');

export const HISTORY_LIFETIME = 30 * 86_400_000;

export async function pruneArticleHistory(now = Date.now()) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('history', 'readwrite');
      const store = transaction.objectStore('history');
      const request = store.index('expiresAt').openCursor(IDBKeyRange.upperBound(now));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('历史记录清理失败'));
    });
  } finally { db.close(); }
}

export async function listArticleHistory() {
  await pruneArticleHistory();
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('history').objectStore('history').getAll();
      request.onsuccess = () => resolve(request.result.sort((a, b) => b.savedAt - a.savedAt));
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function saveArticleHistory(article, assets) {
  const previous = await readLocalRecord('history', article.id);
  if (previous) await saveArticleVersion(previous.article, new Map(previous.assets.map(asset => [asset.id, asset])), '上次保存');
  await saveArticleVersion(article, assets, '手动保存');
  const savedAt = Date.now();
  const assetIds = new Set(article.blocks.filter(block => block.assetId).map(block => block.assetId));
  const record = {
    id: article.id,
    title: article.title || '未命名文章',
    article,
    assets: [...assetIds].flatMap(id => {
      const asset = assets.get(id);
      if (!asset) return [];
      const { blob, previewUrl, ...metadata } = asset;
      return [metadata];
    }),
    savedAt,
    expiresAt: previous?.archivedAt ? null : savedAt + HISTORY_LIFETIME,
    ...(previous?.archivedAt ? { archivedAt: previous.archivedAt } : {}),
    ...(previous?.tags ? { tags: previous.tags } : {}),
  };
  await pruneArticleHistory(savedAt);
  await transact('history', 'put', record);
  return record;
}

export async function deleteArticleHistory(id) {
  const versions = await listArticleVersions(id);
  await writeLocalRecords({ history: [], versions: [] }, { history: [id], versions: versions.map(record => record.id) });
}

const cachedAttachment = ({ previewUrl, images, ...attachment }) => ({
  ...attachment,
  ...(images ? { images: images.map(({ previewUrl: imagePreviewUrl, ...image }) => image) } : {}),
});

export async function saveAIEditAttachments(articleId, attachments) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('aiEditAttachments', 'readwrite');
      transaction.objectStore('aiEditAttachments').put({ id: articleId, attachments: attachments.map(cachedAttachment) });
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('附件缓存失败'));
    });
  } finally { db.close(); }
}

export async function loadAIEditAttachments(articleId) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('aiEditAttachments').objectStore('aiEditAttachments').get(articleId);
      request.onsuccess = () => resolve(request.result?.attachments || []);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

const MAX_STORED_MESSAGES = 60;
const cachedMessage = ({ requestBase, requestSource, appliedBase, appliedNext, ...message }) => message;

export async function saveAIEditConversation(articleId, messages, candidate) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('aiEditConversations', 'readwrite');
      const store = transaction.objectStore('aiEditConversations');
      if (messages.length || candidate) store.put({ id: articleId, messages: messages.slice(-MAX_STORED_MESSAGES).map(cachedMessage), candidate: candidate ? { ...candidate, generationRequest: cachedMessage(candidate.generationRequest) } : null });
      else store.delete(articleId);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('对话保存失败'));
    });
  } finally { db.close(); }
}

export async function loadAIEditConversation(articleId) {
  const db = await openDb();
  try {
    const record = await new Promise((resolve, reject) => {
      const request = db.transaction('aiEditConversations').objectStore('aiEditConversations').get(articleId);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const candidate = record?.candidate || null;
    const interrupted = message => message.role === 'user' ? 'stopped' : message.id === candidate?.messageId ? 'pending' : 'discarded';
    return { candidate, messages: (record?.messages || []).map(message => message.status === 'pending' ? { ...message, status: interrupted(message) } : message) };
  } finally { db.close(); }
}

export async function saveAsset(asset, blob) {
  const db = await openDb();
  try {
    const { blob: embeddedBlob, previewUrl, ...metadata } = asset;
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('assets', 'readwrite');
      transaction.objectStore('assets').put({ id: asset.id, asset: metadata, blob: blob || embeddedBlob });
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('图片保存失败'));
    });
  } finally { db.close(); }
}

export async function loadAssets() {
  const db = await openDb();
  try {
    const rows = await new Promise((resolve, reject) => {
      const request = db.transaction('assets').objectStore('assets').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return rows.map(row => {
      const blob = row.blob || row.asset.blob;
      return { ...row.asset, previewUrl: blob ? URL.createObjectURL(blob) : row.asset.cacheUrl || row.asset.url, blob };
    });
  } finally { db.close(); }
}

export async function deleteAsset(id) {
  await transact('assets', 'delete', { id });
}

export async function readLocalRecord(store, id) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function listLocalRecords(store) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export const saveLocalRecord = (store, value) => transact(store, 'put', value);
export const deleteLocalRecord = (store, id) => transact(store, 'delete', { id });

export async function writeLocalRecords(records, removed = {}) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction([...new Set([...Object.keys(records), ...Object.keys(removed)])], 'readwrite');
      try {
        for (const [name, values] of Object.entries(records)) for (const value of values) transaction.objectStore(name).put(value);
        for (const [name, ids] of Object.entries(removed)) for (const id of ids) transaction.objectStore(name).delete(id);
      } catch (error) { transaction.abort(); reject(error); }
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('本地保存失败，未写入任何内容'));
    });
  } finally { db.close(); }
}

export async function updateArticleHistory(id, { archived, tags }) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('history', 'readwrite');
      const store = transaction.objectStore('history');
      const request = store.get(id);
      request.onsuccess = () => {
        const record = request.result;
        if (!record) { transaction.abort(); return; }
        if (archived === true) { record.archivedAt = Date.now(); record.expiresAt = null; }
        if (archived === false) { delete record.archivedAt; record.expiresAt = Date.now() + HISTORY_LIFETIME; }
        if (tags) record.tags = [...new Set(tags.map(value => String(value).trim()).filter(Boolean))].slice(0, 8).map(value => value.slice(0, 20));
        store.put(record);
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('文章已被删除，请刷新历史记录'));
    });
  } finally { db.close(); }
}

const versionContent = ({ updatedAt, ...article }) => JSON.stringify(article);
export const MAX_ARTICLE_VERSIONS = 30;

export async function saveArticleVersion(article, assets = new Map(), label = '自动恢复点') {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('versions', 'readwrite');
      const store = transaction.objectStore('versions');
      const request = store.index('articleId').getAll(article.id);
      request.onsuccess = () => {
        const records = request.result.sort((a, b) => b.savedAt - a.savedAt);
        if (records.some(record => versionContent(record.article) === versionContent(article))) return;
        const referenced = new Set(article.blocks.map(block => block.assetId).filter(Boolean));
        store.put({ id: `version_${crypto.randomUUID()}`, articleId: article.id, article, title: article.title || '未命名文章', savedAt: Math.max(Date.now(), (records[0]?.savedAt || 0) + 1), label,
          assets: [...referenced].flatMap(id => {
            const asset = assets.get(id);
            if (!asset) return [];
            const { blob, previewUrl, ...metadata } = asset;
            return [metadata];
          }),
        });
        for (const record of records.slice(MAX_ARTICLE_VERSIONS - 1)) store.delete(record.id);
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('恢复点保存失败'));
    });
  } finally { db.close(); }
}

export async function listArticleVersions(articleId) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('versions').objectStore('versions').index('articleId').getAll(articleId);
      request.onsuccess = () => resolve(request.result.sort((a, b) => b.savedAt - a.savedAt));
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function localAssetReferences() {
  const stores = ['drafts', 'history', 'versions', 'inputs', 'aiEditAttachments', 'aiEditConversations', 'library'];
  const records = await Promise.all(stores.map(listLocalRecords));
  return referencedImageIds(records);
}

export async function localStorageSummary() {
  const [assets, drafts, history, versions] = await Promise.all(['assets', 'drafts', 'history', 'versions'].map(listLocalRecords));
  return { images: assets.length, imageBytes: assets.reduce((sum, record) => sum + (record.blob?.size || 0), 0), drafts: drafts.length, articles: history.length, versions: versions.length };
}

export async function cleanupLocalImages() {
  await listDrafts();
  await pruneArticleHistory();
  const names = ['drafts', 'history', 'versions', 'inputs', 'aiEditAttachments', 'aiEditConversations', 'library', 'assets'];
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(names, 'readwrite');
      const rows = {};
      let remaining = names.length;
      const result = { images: 0, bytes: 0 };
      for (const name of names) {
        const request = transaction.objectStore(name).getAll();
        request.onsuccess = () => {
          rows[name] = request.result;
          if (--remaining) return;
          const articles = new Set([...rows.drafts, ...rows.history].map(record => record.id));
          rows.versions = rows.versions.filter(record => {
            if (articles.has(record.articleId)) return true;
            transaction.objectStore('versions').delete(record.id); return false;
          });
          const ids = referencedImageIds(Object.fromEntries(names.filter(name => name !== 'assets').map(name => [name, rows[name]])));
          for (const image of rows.assets) if (!ids.has(image.id)) {
            transaction.objectStore('assets').delete(image.id);
            result.images++; result.bytes += image.blob?.size || 0;
          }
        };
      }
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('清理失败，原图已保留'));
    });
  } finally { db.close(); }
}
