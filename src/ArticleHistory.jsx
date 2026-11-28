import { useEffect, useMemo, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Modal } from './Modal.jsx';
import { assetExpired } from './image-expiry.js';
import { deleteArticleHistory, listArticleHistory, listArticleVersions, updateArticleHistory } from './storage.js';
import { htmlPlainText } from './html-document.js';
import { createBackup, importBackup, MAX_BACKUP_BYTES } from './backup.js';
import { downloadJson } from './api.js';
import { LocalStorageStatus } from './LocalStorageStatus.jsx';

const savedTime = value => new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const expiredImages = record => (record.assets || []).filter(asset => assetExpired(asset)).length;
const draftTime = value => new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

export function ArticleHistory({ onClose, onOpen, setToast, drafts, onOpenDraft, onDeleteDraft, onImported, onCleanup, onBeforeBackup }) {
  const [records, setRecords] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  const [query, setQuery] = useState('');
  const [archivedOnly, setArchivedOnly] = useState(false);
  const [versions, setVersions] = useState({});
  const importInput = useRef(null);
  const dialog = useRef(null);
  const close = useRef(onClose);
  const showDrafts = Array.isArray(drafts);
  const [view, setView] = useState(showDrafts ? 'drafts' : 'saved');
  const draftTab = useRef(null);
  const savedTab = useRef(null);
  close.current = onClose;
  const load = async () => {
    try { setRecords(await listArticleHistory()); setError(''); }
    catch { setError('历史记录读取失败'); }
  };
  useEffect(() => {
    let active = true;
    const refresh = () => listArticleHistory().then(values => { if (active) { setRecords(values); setError(''); } }).catch(() => { if (active) setError('历史记录读取失败'); });
    refresh();
    const timer = setInterval(refresh, 60_000);
    const previous = document.activeElement;
    dialog.current.querySelector('button').focus();
    const keydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close.current(); }
      if (event.key !== 'Tab') return;
      const buttons = [...dialog.current.querySelectorAll('button:not(:disabled),input:not(:disabled):not([hidden]),summary,[tabindex="0"]')].filter(node => node.getClientRects().length);
      const first = buttons[0], last = buttons.at(-1);
      if (!dialog.current.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keydown);
    return () => { active = false; clearInterval(timer); document.removeEventListener('keydown', keydown); if (previous?.isConnected) previous.focus(); };
  }, []);
  const open = async (record, version) => {
    if (busy) return;
    setBusy(record.id);
    try {
      const current = (await listArticleHistory()).find(value => value.id === record.id);
      if (!current) { await load(); throw new Error('历史记录已过期或被删除'); }
      await onOpen(version ? { ...version, id: current.id, versionId: version.id, expiresAt: null, archivedAt: current.archivedAt } : current);
    } catch (cause) { setToast(cause.message || '历史记录打开失败'); }
    finally { setBusy(null); }
  };
  const update = async (record, changes) => {
    if (busy) return;
    setBusy(record.id);
    try {
      await updateArticleHistory(record.id, changes);
      await load();
      if ('archived' in changes) setToast(changes.archived ? '已归档，文章在本浏览器长期保留；建议同时下载备份' : '已取消归档，从今天起保留30天');
    } catch (cause) { setToast(cause.message || '保存失败'); }
    finally { setBusy(null); }
  };
  const backup = async id => {
    if (busy) return;
    setBusy(id || 'backup');
    try {
      await onBeforeBackup?.();
      downloadJson(await createBackup(id), `Weave文章备份-${new Date().toISOString().slice(0, 10)}.json`);
      setToast('备份已下载，包含正文、排版和本地原图');
    } catch (cause) { setToast(cause.message || '备份失败'); }
    finally { setBusy(null); }
  };
  const restore = async file => {
    if (!file || busy) return;
    setBusy('import');
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('备份文件不能超过150 MB');
      const count = await importBackup(JSON.parse(await file.text()));
      await load();
      await onImported?.();
      setView('saved');
      setQuery('');
      setArchivedOnly(false);
      setToast(`已导入 ${count} 篇文章副本，现有文章未被覆盖`);
    } catch (cause) { setToast(cause instanceof SyntaxError ? '文件内容不完整，请选择原始备份文件' : cause.message || '导入失败'); }
    finally { setBusy(null); }
  };
  const openDraft = async record => {
    if (busy || !onOpenDraft) return;
    setBusy(record.id);
    try { await onOpenDraft(record.id); }
    catch (cause) { setToast(cause.message || '草稿打开失败'); }
    finally { setBusy(null); }
  };
  const remove = async record => {
    if (busy) return;
    if (!window.confirm('删除这篇已保存文章及其版本？当前未完成草稿不受影响。')) return;
    setBusy(record.id);
    try {
      await deleteArticleHistory(record.id);
      setRecords(values => values.filter(value => value.id !== record.id));
    } catch { setToast('历史记录删除失败'); }
    finally { setBusy(null); }
  };
  const removeDraft = async record => {
    if (busy || !onDeleteDraft || !window.confirm('删除这篇未完成草稿？此操作无法撤销，手动保存的历史记录仍会保留。')) return;
    setBusy(record.id);
    try { await onDeleteDraft(record.id); }
    catch (cause) { setToast(cause.message || '草稿删除失败'); }
    finally { setBusy(null); }
  };
  const switchTab = (event, next) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const selected = next === 'drafts' ? 'saved' : 'drafts';
    setView(selected);
    (selected === 'drafts' ? draftTab : savedTab).current.focus();
  };
  const matches = record => `${record.title || record.article?.title || ''}\n${htmlPlainText(record.article?.html || '')}\n${(record.tags || []).join(' ')}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const filtered = useMemo(() => (records || []).filter(record => (!archivedOnly || record.archivedAt) && matches(record)), [records, archivedOnly, query]);
  const filteredDrafts = (drafts || []).filter(matches);
  const savedContent = error ? <div className="article-history-empty" role="status">{error}<button className="text-link" onClick={load}>重试</button></div> : records === null ? <div className="article-history-empty" role="status">加载中…</div> : filtered.length ? <ul>{filtered.map(record => <li key={record.id} className="article-history-entry">
    <div className="article-history-meta"><strong title={record.title}>{record.title}</strong><time dateTime={new Date(record.savedAt).toISOString()}>{savedTime(record.savedAt)}{record.archivedAt && ' · 已归档'}{record.tags?.length > 0 && ` · ${record.tags.join(' / ')}`}{expiredImages(record) > 0 && <span className="history-image-warning"> · {expiredImages(record)} 张图片缓存已过期，可在编辑页恢复</span>}</time></div>
    <div className="article-history-row-actions">
      <button className="text-link" disabled={Boolean(busy)} onClick={() => open(record)}>查看/修改</button>
      <button className="icon-action article-history-delete" title="删除" aria-label={`删除${record.title}`} disabled={Boolean(busy)} onClick={() => remove(record)}><Trash2 size={16}/></button>
    </div>
    <details className="history-entry-details" onToggle={event => {
      if (event.currentTarget.open) listArticleVersions(record.id).then(values => setVersions(previous => ({ ...previous, [record.id]: values }))).catch(() => setToast('版本读取失败'));
    }}><summary>归档与版本</summary><div className="local-actions">
      <button className="text-link" disabled={Boolean(busy)} onClick={() => update(record, { archived: !record.archivedAt })}>{record.archivedAt ? '取消归档' : '长期归档'}</button>
      <button className="text-link" disabled={Boolean(busy)} onClick={() => backup(record.id)}>下载本文备份</button>
    </div><label className="local-field">标签<input defaultValue={(record.tags || []).join('，')} maxLength={160} placeholder="例如：行业观察，活动" disabled={Boolean(busy)} onBlur={event => {
      const tags = event.target.value.split(/[,，、]/).map(value => value.trim()).filter(Boolean);
      if (JSON.stringify(tags) !== JSON.stringify(record.tags || [])) update(record, { tags });
    }}/></label>
      {(versions[record.id] || []).map(version => <div className="local-version" key={version.id}><span>{savedTime(version.savedAt)} · {version.label}<small>{htmlPlainText(version.article.html || '').slice(0, 100)}</small></span><button className="text-link" disabled={Boolean(busy)} onClick={() => open(record, version)}>恢复此版</button></div>)}
      <small className="local-hint">每篇保留最近30个不同版本；恢复前会保留当前内容。</small>
    </details>
  </li>)}</ul> : <div className="article-history-empty">{query || archivedOnly ? '没有匹配的文章' : '暂无已保存历史'}</div>;
  return <Modal ref={dialog} className="article-history-modal" aria-labelledby="article-history-title" onClose={onClose} closeLabel="关闭历史记录">
      <h2 id="article-history-title">历史记录</h2>
      <p className="article-history-retention">草稿和普通历史保留30天，归档文章在本浏览器长期保留。换设备前请下载含原图的备份。</p>
      <div className="local-actions"><button className="text-link" disabled={Boolean(busy)} onClick={() => backup()}>备份全部文章</button><button className="text-link" disabled={Boolean(busy)} onClick={() => importInput.current.click()}>导入备份</button><input ref={importInput} hidden type="file" accept="application/json,.json" onChange={event => { restore(event.target.files[0]); event.target.value = ''; }}/></div>
      <label className="local-field"><span className="sr-only">搜索文章</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索标题、正文或标签" type="search"/></label>
      {view === 'saved' && <label className="local-check"><input type="checkbox" checked={archivedOnly} onChange={event => setArchivedOnly(event.target.checked)}/>只看归档文章</label>}
      {showDrafts && <div className="article-history-tabs" role="tablist" aria-label="历史记录类型">
        <button ref={draftTab} id="article-drafts-tab" type="button" role="tab" aria-selected={view === 'drafts'} aria-controls="article-drafts-panel" tabIndex={view === 'drafts' ? 0 : -1} onClick={() => setView('drafts')} onKeyDown={event => switchTab(event, 'drafts')}>未完成草稿 <span>{drafts.length}</span></button>
        <button ref={savedTab} id="article-saved-tab" type="button" role="tab" aria-selected={view === 'saved'} aria-controls="article-saved-panel" tabIndex={view === 'saved' ? 0 : -1} onClick={() => setView('saved')} onKeyDown={event => switchTab(event, 'saved')}>已保存历史 <span>{records?.length ?? '…'}</span></button>
      </div>}
      <div className="article-history-list" aria-busy={Boolean(busy)}>
        {showDrafts && <section className="article-history-group" role="tabpanel" id="article-drafts-panel" aria-labelledby="article-drafts-tab" tabIndex={0} hidden={view !== 'drafts'}>
          {filteredDrafts.length ? <ul>{filteredDrafts.map(record => <li key={record.id}>
            <div className="article-history-meta"><strong title={record.article.title}>{record.article.title || '未命名文章'}</strong><time dateTime={new Date(record.updatedAt).toISOString()}>修改于 {draftTime(record.updatedAt)}</time></div>
            <div className="article-history-row-actions">
              <button className="text-link" disabled={Boolean(busy)} onClick={() => openDraft(record)}>继续编辑</button>
              <button className="icon-action article-history-delete" title="删除草稿" aria-label={`删除草稿：${record.article.title || '未命名文章'}`} disabled={Boolean(busy)} onClick={() => removeDraft(record)}><Trash2 size={16}/></button>
            </div>
          </li>)}</ul> : <div className="article-history-empty">暂无未完成草稿</div>}
        </section>}
        {showDrafts ? <section className="article-history-group" role="tabpanel" id="article-saved-panel" aria-labelledby="article-saved-tab" tabIndex={0} hidden={view !== 'saved'}>{savedContent}</section> : <section className="article-history-group">
          <h3 id="article-saved-title">已保存历史{records && <span>{records.length}</span>}</h3>{savedContent}
        </section>}
      </div>
      <LocalStorageStatus onCleanup={onCleanup} onUpdated={load} setToast={setToast}/>
  </Modal>;
}
