import { useEffect, useRef, useState } from 'react';
import { coverBlob, drawCover } from './cover-canvas.js';

export function CoverEditor({ article, assets, onSave, setToast }) {
  const [image, setImage] = useState(null);
  const [ratio, setRatio] = useState(2.35);
  const [zoom, setZoom] = useState(1);
  const [horizontal, setHorizontal] = useState(0.5);
  const [vertical, setVertical] = useState(0.5);
  const [title, setTitle] = useState(article.title.slice(0, 36));
  const [color, setColor] = useState('#FFFFFF');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canvas = useRef(null);
  const sourceUrl = useRef(null);
  const saved = assets.get(article.publishing?.coverAssetId);
  const [savedUrl, setSavedUrl] = useState('');
  useEffect(() => { if (!saved?.blob) return; const url = URL.createObjectURL(saved.blob); setSavedUrl(url); return () => URL.revokeObjectURL(url); }, [saved?.blob]);
  useEffect(() => () => { if (sourceUrl.current) URL.revokeObjectURL(sourceUrl.current); }, []);
  useEffect(() => { if (image && canvas.current) drawCover(canvas.current, image, { ratio, zoom, horizontal, vertical, title, color }); }, [image, ratio, zoom, horizontal, vertical, title, color]);
  const select = file => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setError('原图不能超过10 MB'); return; }
    if (sourceUrl.current) URL.revokeObjectURL(sourceUrl.current);
    const url = URL.createObjectURL(file); sourceUrl.current = url;
    const next = new Image();
    next.onload = () => { if (sourceUrl.current === url) { setImage(next); setZoom(1); setHorizontal(0.5); setVertical(0.5); setError(''); } };
    next.onerror = () => { if (sourceUrl.current === url) setError('这张图片无法读取，请选择JPG、PNG或WebP'); };
    next.src = url;
  };
  const download = async () => {
    try {
      const blob = image ? await coverBlob(canvas.current) : saved?.blob;
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = '文章封面.png'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(cause.message); }
  };
  return <div>
    <label className="local-field">选择原图<input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { select(event.target.files[0]); event.target.value = ''; }}/></label>
    {image ? <>
      <label className="local-field">封面比例<select value={ratio} onChange={event => setRatio(Number(event.target.value))}><option value={2.35}>宽封面 · 2.35:1</option><option value={1}>方图 · 1:1</option></select></label>
      <label className="local-field">放大<input type="range" min="1" max="3" step="0.01" value={zoom} onChange={event => setZoom(Number(event.target.value))}/></label>
      <label className="local-field">左右位置<input type="range" min="0" max="1" step="0.01" value={horizontal} onChange={event => setHorizontal(Number(event.target.value))}/></label>
      <label className="local-field">上下位置<input type="range" min="0" max="1" step="0.01" value={vertical} onChange={event => setVertical(Number(event.target.value))}/></label>
      <label className="local-field">封面文字<input value={title} onChange={event => setTitle(event.target.value)} maxLength={36} placeholder="留空则仅裁剪图片"/></label>
      <label className="local-field">文字颜色<input type="color" value={color} onChange={event => setColor(event.target.value)}/></label>
      <canvas ref={canvas} className="cover-preview" aria-label="封面裁剪预览"/>
    </> : savedUrl ? <img className="cover-preview" src={savedUrl} alt="已保存的封面"/> : <p className="local-hint">选择图片后可以裁剪、加字。封面单独下载，不会插入正文。</p>}
    {error && <p className="layout-design-error" role="alert">{error}</p>}
    <div className="local-actions"><button className="text-link" disabled={!image && !saved?.blob} onClick={download}>下载封面</button><button className="text-link" disabled={!image || busy} onClick={async () => {
      setBusy(true);
      try { await onSave(await coverBlob(canvas.current)); setToast('封面已随文章保存在本浏览器，也会包含在文章备份中'); }
      catch (cause) { setError(cause.message || '封面保存失败'); }
      finally { setBusy(false); }
    }}>{busy ? '保存中…' : '保存到本文'}</button></div>
  </div>;
}
