import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);
const compressedAssets = () => ({
  name: 'compressed-assets',
  apply: 'build',
  async writeBundle(options, bundle) {
    await Promise.all(Object.values(bundle).filter(file => /\.(?:js|css)$/.test(file.fileName)).map(async file => {
      const filename = path.resolve(options.dir, file.fileName);
      const source = await readFile(filename);
      if (source.length < 1024) return;
      const [br, gz] = await Promise.all([
        compressBrotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
        compressGzip(source, { level: 9 }),
      ]);
      await Promise.all([writeFile(filename + '.br', br), writeFile(filename + '.gz', gz)]);
    }));
  },
});

export default defineConfig({
  plugins: [react(), compressedAssets()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: false,
        xfwd: true
      },
      '/uploads': {
        target: 'http://localhost:8787',
        changeOrigin: false,
        xfwd: true
      }
    }
  }
});
