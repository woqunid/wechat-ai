import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';

export function registerStaticAssets(app, directory) {
  const assets = path.join(directory, 'assets');
  app.use('/assets', async (req, res, next) => {
    res.vary('Accept-Encoding');
    if (!['GET', 'HEAD'].includes(req.method) || !/^\/[\w.-]+\.(?:js|css)$/.test(req.path)) return next();
    const encoding = req.acceptsEncodings('br', 'gzip', 'identity');
    if (!['br', 'gzip'].includes(encoding)) return next();
    const filename = `${req.path.slice(1)}.${encoding === 'br' ? 'br' : 'gz'}`;
    try { await fs.access(path.join(assets, filename)); }
    catch { return next(); }
    res.type(path.extname(req.path));
    res.setHeader('Content-Encoding', encoding);
    res.sendFile(filename, { root: assets, maxAge: '1y', immutable: true }, error => { if (error) next(error); });
  });
  app.use('/assets', express.static(assets, { maxAge: '1y', immutable: true }));
  app.use(express.static(directory, {
    setHeaders(res, filename) {
      if (path.basename(filename) === 'index.html') res.setHeader('Cache-Control', 'no-cache');
    },
  }));
}
