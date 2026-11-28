export function referencedImageIds(value, ids = new Set()) {
  if (!value || typeof value !== 'object' || value instanceof Blob) return ids;
  for (const [key, item] of Object.entries(value)) {
    if (['id', 'assetId', 'coverAssetId'].includes(key) && typeof item === 'string' && /^img_[\w-]{3,80}$/.test(item)) ids.add(item);
    else if (key === 'imageAssetIds' && Array.isArray(item)) item.forEach(id => ids.add(id));
    else if (key === 'html' && typeof item === 'string') for (const match of item.matchAll(/data-asset-id=["'](img_[\w-]+)["']/g)) ids.add(match[1]);
    else if (key !== 'blob') referencedImageIds(item, ids);
  }
  return ids;
}
