import { useState } from 'react';
import { localStorageSummary } from './storage.js';

const size = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
export function LocalStorageStatus({ onCleanup, onUpdated, setToast }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    try {
      const [local, estimate, persistent] = await Promise.all([localStorageSummary(), navigator.storage?.estimate?.(), navigator.storage?.persisted?.()]);
      setStatus({ ...local, usage: estimate?.usage, quota: estimate?.quota, persistent });
    } catch { setToast('存储用量读取失败'); }
  };
  return <details className="history-entry-details" onToggle={event => { if (event.currentTarget.open) refresh(); }}>
    <summary>本地存储与图片清理</summary>
    {status && <small className="local-hint">{status.articles} 篇历史 · {status.drafts} 篇草稿 · {status.versions} 个恢复点 · {status.images} 张原图（{size(status.imageBytes)}）{status.quota ? `；网站占用 ${size(status.usage)} / 可用配额 ${size(status.quota)}` : ''}<br/>{status.persistent ? '浏览器已开启持久化存储。' : '可申请持久化存储，减少空间紧张时被浏览器回收的机会。'} 清除网站数据仍会删除本地内容，请定期备份。</small>}
    <div className="local-actions"><button className="text-link" disabled={busy || !navigator.storage?.persist || status?.persistent} onClick={async () => {
      try { const granted = await navigator.storage.persist(); await refresh(); setToast(granted ? '已开启本地持久化存储' : '浏览器暂未授予持久化存储，可以继续下载备份'); }
      catch { setToast('当前浏览器暂不支持申请持久化存储'); }
    }}>保护本地存储</button><button className="text-link" disabled={busy || !onCleanup} onClick={async () => {
      if (!window.confirm('清理未被文章、版本、收藏和当前素材引用的本地图片，以及已无对应文章的恢复点？不会删除服务器图片。')) return;
      setBusy(true);
      try { const result = await onCleanup(); await refresh(); await onUpdated?.(); setToast(`已清理 ${result.images} 张未使用原图，释放 ${size(result.bytes)}`); }
      catch (cause) { setToast(cause.message || '清理失败，请重试'); }
      finally { setBusy(false); }
    }}>{busy ? '正在清理…' : '清理未使用图片'}</button></div>
  </details>;
}
