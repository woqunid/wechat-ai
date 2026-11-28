import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dateDirectory = /^\d{4}-\d{2}-\d{2}$/;
const imageExtension = /\.(?:jpe?g|png|webp)$/i;
const beijingDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const imageIndexes = new Map();

export const imageDateDirectory = (now = Date.now()) => beijingDate.format(new Date(now));

export function imageLifetime(days = process.env.ASSET_TTL_DAYS) {
  const value = Number(days);
  return (Number.isFinite(value) ? Math.max(30, value) : 30) * 86_400_000;
}

async function* imageFiles(uploadDir) {
  for (const entry of await fs.promises.readdir(uploadDir, { withFileTypes: true })) {
    if (entry.isFile() && imageExtension.test(entry.name)) yield entry.name;
    else if (entry.isDirectory() && dateDirectory.test(entry.name)) {
      for (const file of await fs.promises.readdir(path.join(uploadDir, entry.name), { withFileTypes: true })) {
        if (file.isFile() && imageExtension.test(file.name)) yield entry.name + '/' + file.name;
      }
    }
  }
}

const imageId = filename => path.posix.basename(filename).split('.')[0];
const addImage = (index, filename) => {
  const id = imageId(filename);
  if (!index.has(id)) index.set(id, new Set());
  index.get(id).add(filename);
};
const forgetImage = (index, filename) => {
  const id = imageId(filename);
  const files = index.get(id);
  files?.delete(filename);
  if (!files?.size) index.delete(id);
};
const imageIndex = uploadDir => {
  const directory = path.resolve(uploadDir);
  if (!imageIndexes.has(directory)) {
    const pending = (async () => {
      const index = new Map();
      for await (const filename of imageFiles(directory)) addImage(index, filename);
      return index;
    })();
    imageIndexes.set(directory, pending);
    pending.catch(() => imageIndexes.delete(directory));
  }
  return imageIndexes.get(directory);
};

export async function findImageFiles(uploadDir, id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return [];
  const index = await imageIndex(uploadDir);
  const files = await Promise.all([...(index.get(id) || [])].map(async filename => {
    try { await fs.promises.access(path.join(uploadDir, filename)); return filename; }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      forgetImage(index, filename);
      return null;
    }
  }));
  return files.filter(Boolean);
}

export async function registerImageFile(uploadDir, filename) {
  addImage(await imageIndex(uploadDir), filename);
}

export async function deleteImageFiles(uploadDir, id) {
  const files = await findImageFiles(uploadDir, id);
  const index = await imageIndex(uploadDir);
  for (const filename of files) {
    await fs.promises.rm(path.join(uploadDir, filename), { force: true });
    forgetImage(index, filename);
  }
  return files.length;
}

// 删除令牌由上传时签发，密钥存放在图片目录的点文件中（静态服务默认不暴露点文件），重启后旧令牌仍有效。
export function assetTokens(uploadDir) {
  const file = path.join(uploadDir, '.asset-key');
  try { fs.writeFileSync(file, crypto.randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const key = fs.readFileSync(file, 'utf8').trim();
  const sign = id => crypto.createHmac('sha256', key).update(id).digest('base64url');
  const verify = (id, token) => {
    const actual = Buffer.from(typeof token === 'string' ? token : '');
    const expected = Buffer.from(sign(id));
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  };
  return { sign, verify };
}

export async function cleanupExpiredAssets(uploadDir, now = Date.now()) {
  const lifetime = imageLifetime();
  const index = await imageIndex(uploadDir);
  for await (const filename of imageFiles(uploadDir)) {
    const target = path.join(uploadDir, filename);
    try {
      if (now - (await fs.promises.stat(target)).mtimeMs >= lifetime) {
        await fs.promises.rm(target, { force: true });
        forgetImage(index, filename);
      } else addImage(index, filename);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      forgetImage(index, filename);
    }
  }
  for (const entry of await fs.promises.readdir(uploadDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !dateDirectory.test(entry.name)) continue;
    try { await fs.promises.rmdir(path.join(uploadDir, entry.name)); }
    catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
  }
}
