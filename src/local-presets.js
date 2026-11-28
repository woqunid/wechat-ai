import { uid } from './core.js';
import { CREATION_MODES, validTargetLength, WRITING_TONES } from './creation.js';
import { ensureHtmlArticle } from './document-model.js';
import { articleWithHtml, findHtmlNode, htmlElements, htmlTree, innerHtml, outerHtml, sanitizeHtml } from './html-document.js';
import { clearArticleStyles } from './layout-design.js';

export function creationPreferences(value = {}) {
  return {
    mode: Object.hasOwn(CREATION_MODES, value.mode) ? value.mode : 'create',
    tone: Object.hasOwn(WRITING_TONES, value.tone) ? value.tone : 'plain',
    targetLength: validTargetLength(value.targetLength) ? value.targetLength : 1000,
    accountName: String(value.accountName || '').slice(0, 64),
    writingProfile: {
      audience: String(value.writingProfile?.audience || '').slice(0, 200),
      instructions: String(value.writingProfile?.instructions || '').slice(0, 1000),
      terminology: String(value.writingProfile?.terminology || '').slice(0, 500),
    },
  };
}

const typeOf = block => block.type === 'heading' ? `heading${block.level}` : block.type === 'imageCard' ? 'image' : block.type;
export function captureStylePreset(article, name) {
  const source = ensureHtmlArticle(article);
  const tree = htmlTree(source.html);
  const styles = {};
  for (const field of ['title', 'summary']) styles[field] = htmlElements(tree).find(node => node.attribs['data-preview-key'] === field)?.attribs.style || '';
  for (const block of source.blocks) {
    const node = findHtmlNode(source.html, block.id);
    styles[typeOf(block)] ??= node?.attribs.style || '';
  }
  return { id: uid('library'), kind: 'style', name: name.trim().slice(0, 40), templateId: article.templateId, page: tree.children.find(node => node.type === 'tag')?.attribs.style || '', styles, savedAt: Date.now() };
}

export function applyStylePreset(article, preset) {
  if (preset.kind !== 'style' || !preset.styles || typeof preset.page !== 'string') throw new Error('模板数据不完整，请重新收藏');
  const source = ensureHtmlArticle({ ...clearArticleStyles(article), layoutDesign: undefined, templateId: preset.templateId || article.templateId });
  const tree = htmlTree(source.html);
  const page = tree.children.find(node => node.type === 'tag');
  if (page) page.attribs.style = preset.page;
  for (const node of htmlElements(tree)) {
    const key = node.attribs['data-preview-key'];
    const block = source.blocks.find(block => block.id === node.attribs['data-node-id']);
    const style = preset.styles[key === 'title' || key === 'summary' ? key : block ? typeOf(block) : ''];
    if (typeof style === 'string') node.attribs.style = style;
  }
  return articleWithHtml({ ...source, updatedAt: new Date().toISOString() }, innerHtml(tree));
}

function reusableHtml(html) {
  return sanitizeHtml(html.replace(/ data-(?:node-id|preview-key|editor-part|editor-index|decoration|block-type|heading-level|list-ordered)="[^"]*"/g, ''));
}

export function captureSnippet(article, blockId, assets, name) {
  let node = findHtmlNode(article.html, blockId);
  if (!node || !article.blocks.some(block => block.id === blockId)) throw new Error('请先在正文中点击要收藏的段落或图片');
  while (node.parent?.attribs?.['data-block-type']) node = node.parent;
  const html = reusableHtml(outerHtml(node));
  const ids = [...new Set(htmlElements(htmlTree(html)).filter(node => node.name === 'img').map(node => node.attribs['data-asset-id']))];
  return { id: uid('library'), kind: 'snippet', name: name.trim().slice(0, 40), html, assets: ids.flatMap(id => {
    const asset = assets.get(id);
    if (!asset) return [];
    const { blob, previewUrl, ...metadata } = asset;
    return [metadata];
  }), savedAt: Date.now() };
}

export function insertSnippet(article, snippet, blockId) {
  const tree = htmlTree(article.html);
  let target = htmlElements(tree).find(node => node.attribs['data-node-id'] === blockId);
  while (target?.parent?.attribs?.['data-block-type']) target = target.parent;
  const parent = target?.parent || tree.children.find(node => node.type === 'tag') || tree;
  const nodes = htmlTree(reusableHtml(snippet.html)).children;
  parent.children.splice(target ? parent.children.indexOf(target) + 1 : parent.children.length, 0, ...nodes);
  return articleWithHtml({ ...article, updatedAt: new Date().toISOString() }, innerHtml(tree));
}
