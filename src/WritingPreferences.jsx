import { useEffect, useState } from 'react';
import { Modal } from './Modal.jsx';
import { creationPreferences } from './local-presets.js';
import { listLocalRecords, saveLocalRecord, deleteLocalRecord } from './storage.js';
import { uid } from './core.js';

export function WritingPreferences({ input, onChange, onClose, setToast }) {
  const [value, setValue] = useState(() => creationPreferences(input));
  const [profiles, setProfiles] = useState([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { listLocalRecords('library').then(records => setProfiles(records.filter(record => record.kind === 'profile'))).catch(() => setError('常用设置读取失败')); }, []);
  const field = (key, text) => setValue(previous => ({ ...previous, [key]: text }));
  const profileField = (key, text) => setValue(previous => ({ ...previous, writingProfile: { ...previous.writingProfile, [key]: text } }));
  const save = async event => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      const next = creationPreferences(value);
      const id = selected || uid('library');
      await saveLocalRecord('library', { id, kind: 'profile', name: next.accountName || '常用创作设置', value: next, savedAt: Date.now() });
      await saveLocalRecord('preferences', { id: 'creation', value: next });
      onChange(next); onClose(); setToast('已保存，后续新文章会沿用这些设置');
    } catch { setError('设置保存失败，请检查浏览器存储空间'); }
    finally { setBusy(false); }
  };
  return <Modal as="form" onSubmit={save} onClose={onClose} aria-labelledby="writing-preferences-title">
    <h2 id="writing-preferences-title">常用创作设置</h2>
    <label className="local-field">选择档案<select value={selected} disabled={busy} onChange={event => { setSelected(event.target.value); const profile = profiles.find(profile => profile.id === event.target.value); setValue(creationPreferences(profile?.value || input)); }}><option value="">保存为新档案</option>{profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label>
    <label className="local-field">公众号名称<input value={value.accountName} onChange={event => field('accountName', event.target.value)} maxLength={64} placeholder="例如：公司资讯、我的读书笔记"/></label>
    <label className="local-field">主要读者<input value={value.writingProfile.audience} onChange={event => profileField('audience', event.target.value)} maxLength={200} placeholder="例如：刚接触这个行业的读者"/></label>
    <label className="local-field">写作习惯<textarea value={value.writingProfile.instructions} onChange={event => profileField('instructions', event.target.value)} maxLength={1000} placeholder="例如：短句为主，先给结论，避免夸张表达"/></label>
    <label className="local-field">常用术语与名称<textarea value={value.writingProfile.terminology} onChange={event => profileField('terminology', event.target.value)} maxLength={500} placeholder="例如：品牌名称、产品名称、需要统一的表达"/></label>
    <small className="local-hint">同时保存当前创作方式、语气和字数。原文排版仍保留原文；设置只保存在本浏览器。</small>
    {error && <p className="layout-design-error" role="alert">{error}</p>}
    <div className="modal-buttons">{selected && <button className="text-link" type="button" disabled={busy} onClick={async () => {
      if (!window.confirm('删除这个常用设置档案？已生成的文章不会改变。')) return;
      try { await deleteLocalRecord('library', selected); setProfiles(values => values.filter(profile => profile.id !== selected)); setSelected(''); }
      catch { setError('删除失败，请重试'); }
    }}>删除档案</button>}<button className="ghost-action" type="button" onClick={onClose}>取消</button><button className="publish-action" disabled={busy} type="submit">保存并使用</button></div>
  </Modal>;
}
