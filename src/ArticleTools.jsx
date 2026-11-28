import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './Modal.jsx';
import { AssistResponseSchemas, articleSignature } from './assistant-tools.js';
import { issueTarget, publicationChecks } from './publication-check.js';
import { postJson } from './api.js';
import { copyHtml } from './clipboard.js';
import { escapeHtml } from './html-document.js';
import { CoverEditor } from './CoverEditor.jsx';

export function ArticleTools({ article, assets, sourceText, aiRequest, aiConfigured, onApply, onLocate, onSuggestion, onCover, onClose, setToast }) {
  const [tab, setTab] = useState('checks');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [results, setResults] = useState({});
  const [title, setTitle] = useState(article.title);
  const [summary, setSummary] = useState(article.summary);
  const request = useRef(null);
  const latest = useRef(article); latest.current = article;
  const checks = useMemo(() => publicationChecks(article, assets, sourceText), [article, assets, sourceText]);
  const signature = articleSignature(article);
  useEffect(() => () => request.current?.abort(), []);
  const generate = async task => {
    if (busy) return;
    const controller = new AbortController(); request.current = controller;
    const sourceSignature = articleSignature(latest.current);
    setBusy(task); setError('');
    try {
      const data = await postJson('/api/articles/assist', { task, article: latest.current, source: sourceText || '', ...aiRequest }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(100_000)]) });
      if (controller.signal.aborted) return;
      if (articleSignature(latest.current) !== sourceSignature) throw new Error('文章已变化，请基于当前内容重新生成');
      const result = AssistResponseSchemas[task].parse(data.result);
      setResults(values => ({ ...values, [task]: { value: result, signature: sourceSignature } }));
    } catch (cause) { if (!controller.signal.aborted) setError(cause.message || '生成失败，请重试'); }
    finally { if (request.current === controller) { request.current = null; setBusy(''); } }
  };
  const locate = key => { onClose(); onLocate(key); };
  const copy = async text => { try { await copyHtml({ html: escapeHtml(text), text }); setToast('已复制'); } catch { setError('复制失败，请选中文字手动复制'); } };
  const stale = task => results[task] && results[task].signature !== signature;
  const proofread = results.proofread?.value;
  const headlines = results.headlines?.value;
  return <Modal onClose={onClose} className="article-history-modal" aria-labelledby="article-tools-title">
    <h2 id="article-tools-title">发布前整理</h2>
    <div className="image-source-tabs article-tools-tabs" role="tablist" aria-label="发布前工具">{[['checks', '检查'], ['proofread', 'AI校对'], ['headlines', '标题摘要'], ['cover', '封面']].map(([id, label]) => <button role="tab" key={id} aria-selected={tab === id} aria-controls={`article-tool-${id}`} id={`article-tool-tab-${id}`} disabled={Boolean(busy)} onClick={() => { setTab(id); setError(''); }}>{label}</button>)}</div>
    <div className="article-tools-content" role="tabpanel" id={`article-tool-${tab}`} aria-labelledby={`article-tool-tab-${tab}`}>
      {tab === 'checks' && <>
        <small className="local-hint">检查当前稿件，点击问题可定位。所有提示都由你决定如何处理。</small>
        {checks.length ? checks.map((check, index) => <div className="local-version" key={index}><span>{check.message}</span>{check.key && <button className="text-link" onClick={() => locate(check.key)}>定位</button>}</div>) : <p className="article-history-empty">未发现标题、图片或常见遗漏问题</p>}
      </>}
      {tab === 'proofread' && <>
        <p className="local-hint">检查措辞和前后表述，并对照本篇原始素材。事实判断仍需人工确认。</p>
        <button className="text-link" disabled={Boolean(busy) || !aiConfigured} onClick={() => generate('proofread')}>{busy === 'proofread' ? '正在校对…' : proofread ? '重新校对' : '开始AI校对'}</button>
        {!aiConfigured && <p className="local-hint">请先配置AI服务。</p>}
        {stale('proofread') && <p className="local-hint">文章已变化，请重新校对。</p>}
        {proofread && !stale('proofread') && (proofread.issues.length ? proofread.issues.map((issue, index) => <div className="local-tool-result" key={index}><strong>「{issue.text}」</strong><p>{issue.reason}</p><p>{issue.suggestion}</p><div className="local-actions">{issueTarget(article, issue.text) && <button className="text-link" onClick={() => locate(issueTarget(article, issue.text))}>定位原文</button>}<button className="text-link" onClick={() => { onClose(); onSuggestion(`请检查并局部修改「${issue.text}」。建议：${issue.suggestion}。请保留其余内容；涉及事实时以已有素材为准，缺少依据时先说明。`); }}>交给AI修改</button></div></div>) : <p className="local-hint">本轮未发现需要提示的措辞或一致性问题。</p>)}
      </>}
      {tab === 'headlines' && <>
        <p className="local-hint">根据当前正文生成候选，选择后仍可手动调整；应用时只更新标题与摘要。</p>
        <button className="text-link" disabled={Boolean(busy) || !aiConfigured} onClick={() => generate('headlines')}>{busy === 'headlines' ? '正在生成…' : headlines ? '换一组标题摘要' : '生成候选'}</button>
        {stale('headlines') && <p className="local-hint">文章已变化，请重新生成候选。</p>}
        {headlines && !stale('headlines') && <>{headlines.titles.map((text, index) => <div className="local-version" key={`title-${index}`}><span>{text}</span><button className="text-link" onClick={() => setTitle(text)}>选用标题</button><button className="text-link" onClick={() => copy(text)}>复制</button></div>)}{headlines.summaries.map((text, index) => <div className="local-version" key={`summary-${index}`}><span>{text}</span><button className="text-link" onClick={() => setSummary(text)}>选用摘要</button><button className="text-link" onClick={() => copy(text)}>复制</button></div>)}</>}
        <label className="local-field">标题<input maxLength={64} value={title} onChange={event => setTitle(event.target.value)}/></label>
        <label className="local-field">摘要<textarea rows={3} maxLength={120} value={summary} onChange={event => setSummary(event.target.value)}/></label>
        <div className="local-actions"><button className="text-link" onClick={() => copy(title)}>复制标题</button><button className="text-link" onClick={() => copy(summary)}>复制摘要</button><button className="publish-action" disabled={!title.trim() || Boolean(busy)} onClick={() => { onApply({ ...article, title: title.trim(), summary: summary.trim(), updatedAt: new Date().toISOString() }); onClose(); setToast('标题和摘要已更新，可撤销'); }}>应用到本文</button></div>
      </>}
      {tab === 'cover' && <CoverEditor article={article} assets={assets} onSave={onCover} setToast={setToast}/>}
    </div>
    {error && <p className="layout-design-error" role="alert">{error}</p>}
  </Modal>;
}
