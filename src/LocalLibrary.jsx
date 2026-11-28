import { useEffect, useState } from 'react';
import { Modal } from './Modal.jsx';
import { listLocalRecords, saveLocalRecord, deleteLocalRecord } from './storage.js';
import { applyStylePreset, captureSnippet, captureStylePreset, insertSnippet, selectedBlockId } from './local-presets.js';
import { htmlPlainText } from './html-document.js';
import { renderArticle } from './renderer.js';
import { getTemplate } from './templates.js';
import { inspectLayoutPreview } from './layout-preview.js';
import { unreadableText } from './readability.js';

export function LocalLibrary({ article, assets, activeKey, onApply, onClose, setToast }) {
  const [records, setRecords] = useState([]);
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => listLocalRecords('library').then(values => setRecords(values.filter(record => ['style', 'snippet'].includes(record.kind)).sort((a, b) => b.savedAt - a.savedAt)));
  useEffect(() => { load().catch(() => setError('收藏读取失败')); }, []);
  const blockId = selectedBlockId(article, activeKey);
  const capture = async kind => {
    if (busy) return;
    if (!name.trim()) { setError('先给收藏起个名字，方便下次查找'); return; }
    try {
      const record = kind === 'style' ? captureStylePreset(article, name) : captureSnippet(article, blockId, assets, name);
      await saveLocalRecord('library', record); await load(); setName(''); setError(''); setToast(kind === 'style' ? '已收藏当前版式，可用于其他文章' : '已收藏当前段落，可在其他文章中插入');
    } catch (cause) { setError(cause.message || '收藏失败'); }
  };
  const apply = async record => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const next = record.kind === 'style' ? applyStylePreset(article, record) : insertSnippet(article, record, blockId);
      if (unreadableText(next.html).size > unreadableText(article.html).size) throw new Error('收藏样式与当前文字颜色搭配后对比度不足，请调整颜色后再使用');
      await inspectLayoutPreview(renderArticle(next, getTemplate(next.templateId), assets, { mode: 'preview' }).html);
      onApply(next); onClose(); setToast(record.kind === 'style' ? '已应用收藏版式，可撤销' : '已插入收藏内容，可撤销');
    } catch (cause) { setError(cause.message || '应用失败，当前文章已保留'); }
    finally { setBusy(false); }
  };
  const filtered = records.filter(record => `${record.name} ${record.html ? htmlPlainText(record.html) : ''}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <Modal onClose={onClose} className="article-history-modal" aria-labelledby="local-library-title">
    <h2 id="local-library-title">我的收藏</h2>
    <p className="article-history-retention">版式用于整篇文章；固定内容插在当前段落后，未选择段落时插在文末。</p>
    <label className="local-field">收藏名称<input maxLength={40} value={name} onChange={event => setName(event.target.value)} placeholder="例如：品牌周报版式、作者介绍"/></label>
    <div className="local-actions"><button className="text-link" disabled={busy} onClick={() => capture('style')}>收藏当前版式</button><button className="text-link" disabled={busy || !blockId} title={!blockId ? '请先点击正文中的段落或图片' : undefined} onClick={() => capture('snippet')}>收藏当前段落</button></div>
    <label className="local-field"><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索收藏名称或内容" aria-label="搜索我的收藏"/></label>
    {error && <p className="layout-design-error" role="alert">{error}</p>}
    <div className="article-history-list">{filtered.length ? filtered.map(record => <div className="local-version" key={record.id}><span>{record.name}<small>{record.kind === 'style' ? '私人版式' : htmlPlainText(record.html).slice(0, 80)}</small></span><button className="text-link" disabled={busy} onClick={() => apply(record)}>{record.kind === 'style' ? '应用版式' : '插入'}</button><button className="text-link" disabled={busy} onClick={async () => { try { await deleteLocalRecord('library', record.id); await load(); } catch { setError('删除失败，请重试'); } }}>删除</button></div>) : <p className="article-history-empty">暂无匹配收藏</p>}</div>
  </Modal>;
}
