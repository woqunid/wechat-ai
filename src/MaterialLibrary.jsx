import { useEffect, useState } from 'react';
import { Modal } from './Modal.jsx';
import { deleteLocalRecord, listLocalRecords, saveLocalRecord } from './storage.js';
import { uid } from './core.js';

export function MaterialLibrary({ input, onInsert, onClose, setToast }) {
  const [records, setRecords] = useState([]);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => listLocalRecords('library').then(values => setRecords(values.filter(record => record.kind === 'material').sort((a, b) => b.savedAt - a.savedAt)));
  useEffect(() => { load().catch(() => setError('常用素材读取失败')); }, []);
  const source = [input.text, ...input.files.filter(file => file.ok).map(file => file.text)].filter(Boolean).join('\n\n');
  const save = async () => {
    if (!source.trim() || busy) return;
    if (source.length > 30_000) { setError('当前素材超过30,000字，请精简后收藏'); return; }
    setBusy(true);
    try {
      await saveLocalRecord('library', { id: uid('library'), kind: 'material', name: name.trim() || input.topic?.slice(0, 40) || '常用素材', text: source, savedAt: Date.now() });
      await load(); setName(''); setError(''); setToast('已保存当前文字素材，可在其他文章中复用');
    } catch { setError('保存失败，请检查浏览器存储空间'); }
    finally { setBusy(false); }
  };
  const values = records.filter(record => `${record.name}\n${record.text}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <Modal onClose={onClose} className="article-history-modal" aria-labelledby="material-library-title">
    <h2 id="material-library-title">常用素材</h2>
    <p className="article-history-retention">保存品牌介绍、产品资料和参考文档中的文字，复用时追加到当前素材。</p>
    <label className="local-field">素材名称<input value={name} onChange={event => setName(event.target.value)} maxLength={40} placeholder="例如：品牌介绍、产品说明"/></label>
    <div className="local-actions"><button className="text-link" disabled={busy || !source.trim()} onClick={save}>收藏当前文字素材</button></div>
    <label className="local-field"><input value={query} onChange={event => setQuery(event.target.value)} type="search" placeholder="搜索名称或内容" aria-label="搜索常用素材"/></label>
    {error && <p className="layout-design-error" role="alert">{error}</p>}
    <div className="article-history-list">{values.length ? values.map(record => <div className="local-tool-result" key={record.id}><strong>{record.name}</strong><details><summary>{record.text.length} 字 · 展开查看</summary><p className="material-text-preview">{record.text}</p></details><div className="local-actions"><button className="text-link" disabled={busy} onClick={() => {
      if (source.length + record.text.length + 2 > 30_000) { setError('追加后素材会超过30,000字，请先精简当前内容'); return; }
      onInsert(record.text); onClose(); setToast('已追加到素材，原有内容已保留');
    }}>追加到素材</button><button className="text-link" disabled={busy} onClick={async () => { if (!window.confirm('删除这份常用素材？文章中已使用的内容不会改变。')) return; try { await deleteLocalRecord('library', record.id); await load(); } catch { setError('删除失败'); } }}>删除</button></div></div>) : <p className="article-history-empty">暂无匹配素材</p>}</div>
  </Modal>;
}
