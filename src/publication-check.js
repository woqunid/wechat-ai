import { blockText } from './core.js';
import { imageExpiry } from './image-expiry.js';
import { unreadableText } from './readability.js';

export function issueTarget(article, text) {
  if (article.title.includes(text)) return 'title';
  if (article.summary?.includes(text)) return 'summary';
  const block = article.blocks.find(block => blockText(block).includes(text));
  return block ? `block:${block.id}` : null;
}

export function publicationChecks(article, assets = new Map(), source = '') {
  const checks = [];
  if (!article.title.trim()) checks.push({ level: 'error', key: 'title', message: '文章还没有标题' });
  if (article.title.length > 64) checks.push({ level: 'error', key: 'title', message: `标题共${article.title.length}字，请控制在64字以内` });
  for (const id of imageExpiry(article, assets).expired) {
    const block = article.blocks.find(block => block.assetId === id);
    checks.push({ level: 'error', key: `block:${block.id}`, message: '图片缓存已过期或无法用于复制，请先恢复原图' });
  }
  const seen = new Set();
  for (const block of article.blocks) {
    const text = blockText(block).trim();
    const key = `block:${block.id}`;
    if (/(?:TODO|\{\{[^}]+\}\}|此处插入|待补充|请填写)/i.test(text)) checks.push({ level: 'warning', key, message: '这里可能还留有未完成的占位文字' });
    if (['paragraph', 'callout', 'quote'].includes(block.type)) {
      const normalized = text.replace(/\s/g, '');
      if (normalized.length >= 20 && seen.has(normalized)) checks.push({ level: 'warning', key, message: '这一段与前文重复，请确认是否需要保留' });
      if (normalized.length >= 20) seen.add(normalized);
      if (normalized.length > 450) checks.push({ level: 'warning', key, message: '这一段较长，可考虑拆分，方便手机阅读' });
    }
    if (block.type === 'quote' && !block.cite?.trim()) checks.push({ level: 'warning', key, message: '这段引用没有注明出处，请确认是否需要补充' });
    if (source.trim()) {
      const added = [...new Set(text.match(/\d+(?:[.,]\d+)*(?:%|万元|亿元|元|年|月|日|天|人|项|家)/g) || [])].filter(value => !source.includes(value));
      if (added.length) checks.push({ level: 'warning', key, message: `原始素材中未找到这些数字：${added.slice(0, 4).join('、')}，请核对是否有新增依据` });
    }
  }
  if (article.html) for (const [key] of unreadableText(article.html)) {
    const [, text] = JSON.parse(key);
    checks.push({ level: 'warning', key: issueTarget(article, text), message: `「${text.slice(0, 24)}」与背景的对比度偏低，建议调整颜色` });
  }
  return checks;
}
