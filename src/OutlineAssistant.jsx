import { useEffect, useRef, useState } from 'react';
import { Modal } from './Modal.jsx';
import { postJson } from './api.js';
import { AssistResponseSchemas, outlineText } from './assistant-tools.js';

export function OutlineAssistant({ input, aiRequest, aiConfigured, onApply, onClose }) {
  const [value, setValue] = useState(input.outline || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  const generate = async () => {
    if (busy) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError('');
    try {
      const source = [input.text, ...input.files.filter(file => file.ok).map(file => file.text)].filter(Boolean).join('\n\n');
      const data = await postJson('/api/articles/assist', { task: 'outline', topic: input.topic, source, writingProfile: input.writingProfile, ...aiRequest }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(100_000)]) });
      if (!controller.signal.aborted) setValue(outlineText(AssistResponseSchemas.outline.parse(data.result)));
    } catch (cause) { if (!controller.signal.aborted) setError(cause.message || '大纲生成失败，请重试'); }
    finally { if (request.current === controller) { request.current = null; setBusy(false); } }
  };
  return <Modal onClose={onClose} aria-labelledby="outline-title">
    <h2 id="outline-title">先理清写作大纲</h2>
    <p>可自行填写，也可以根据现有主题和素材生成，再调整顺序与要点。</p>
    <label className="local-field">写作大纲<textarea rows={12} value={value} maxLength={4000} disabled={busy} onChange={event => setValue(event.target.value)} placeholder="第一部分写什么？哪些观点必须保留？"/></label>
    <small className="local-hint">大纲用于指导结构，不替代原始素材。使用后仍按原流程生成文章。</small>
    {error && <p className="layout-design-error" role="alert">{error}</p>}
    <div className="modal-buttons"><button className="text-link" disabled={busy || !aiConfigured} onClick={generate}>{busy ? '正在生成…' : value ? '重新生成大纲' : 'AI生成大纲'}</button><button className="ghost-action" disabled={busy} onClick={() => { onApply(''); onClose(); }}>清除大纲</button><button className="publish-action" disabled={busy || !value.trim()} onClick={() => { onApply(value.trim()); onClose(); }}>使用大纲</button></div>
  </Modal>;
}
