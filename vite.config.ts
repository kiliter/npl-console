import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const host = process.env.TAURI_DEV_HOST;
const rootDir = fileURLToPath(new URL('.', import.meta.url));

/**
 * 将 `node_modules/pdfjs-dist` 中的 CJK CMap、标准字体、WASM 解码器与 ICC 色彩配置文件
 * 映射至 `/pdfjs/{cmaps,standard_fonts,wasm,iccs}/`（dev 实时服务、build 自动拷贝到 `dist/pdfjs/`），
 * 既避免大体积静态资产入库 Git，又确保离线渲染中文 CID 字体与 JPEG 2000（JPXDecode）/ JBIG2 图片不缺字、不白图。
 */
function pdfjsStaticAssetsPlugin(): Plugin {
  const cmapsSrc = path.resolve(rootDir, 'node_modules/pdfjs-dist/cmaps');
  const fontsSrc = path.resolve(rootDir, 'node_modules/pdfjs-dist/standard_fonts');
  const wasmSrc = path.resolve(rootDir, 'node_modules/pdfjs-dist/wasm');
  const iccsSrc = path.resolve(rootDir, 'node_modules/pdfjs-dist/iccs');
  let resolvedOutDir = path.resolve(rootDir, 'dist');

  const serveFromDir = (baseDir: string, relPath: string) => {
    const cleanRel = relPath.split('?')[0].replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\0')) {
      return null;
    }
    const fullPath = path.resolve(baseDir, cleanRel);
    const relative = path.relative(baseDir, fullPath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      return null;
    }
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return null;
    }
    return fullPath;
  };

  return {
    name: 'pdfjs-static-assets',
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        let filePath: string | null = null;
        if (url.startsWith('/pdfjs/cmaps/')) {
          filePath = serveFromDir(cmapsSrc, url.slice('/pdfjs/cmaps/'.length));
        } else if (url.startsWith('/pdfjs/standard_fonts/')) {
          filePath = serveFromDir(fontsSrc, url.slice('/pdfjs/standard_fonts/'.length));
        } else if (url.startsWith('/pdfjs/wasm/')) {
          filePath = serveFromDir(wasmSrc, url.slice('/pdfjs/wasm/'.length));
        } else if (url.startsWith('/pdfjs/iccs/')) {
          filePath = serveFromDir(iccsSrc, url.slice('/pdfjs/iccs/'.length));
        }
        if (!filePath) {
          next();
          return;
        }
        if (filePath.endsWith('.ttf')) {
          res.setHeader('Content-Type', 'font/ttf');
        } else if (filePath.endsWith('.otf')) {
          res.setHeader('Content-Type', 'font/otf');
        } else if (filePath.endsWith('.wasm')) {
          res.setHeader('Content-Type', 'application/wasm');
        } else if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        } else if (
          filePath.endsWith('.pfb') ||
          filePath.endsWith('.bcmap') ||
          filePath.endsWith('.icc')
        ) {
          res.setHeader('Content-Type', 'application/octet-stream');
        }
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      const targetRoot = path.join(resolvedOutDir, 'pdfjs');
      if (fs.existsSync(cmapsSrc)) {
        fs.mkdirSync(targetRoot, { recursive: true });
        fs.cpSync(cmapsSrc, path.join(targetRoot, 'cmaps'), { recursive: true, force: true });
      }
      if (fs.existsSync(fontsSrc)) {
        fs.mkdirSync(targetRoot, { recursive: true });
        fs.cpSync(fontsSrc, path.join(targetRoot, 'standard_fonts'), {
          recursive: true,
          force: true,
        });
      }
      if (fs.existsSync(wasmSrc)) {
        fs.mkdirSync(targetRoot, { recursive: true });
        fs.cpSync(wasmSrc, path.join(targetRoot, 'wasm'), { recursive: true, force: true });
      }
      if (fs.existsSync(iccsSrc)) {
        fs.mkdirSync(targetRoot, { recursive: true });
        fs.cpSync(iccsSrc, path.join(targetRoot, 'iccs'), { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsStaticAssetsPlugin()],
  clearScreen: false,
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (!normalized.includes('/node_modules/')) {
            return undefined;
          }
          if (
            /\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)
          ) {
            return 'vendor-react';
          }
          if (/\/node_modules\/(pdfjs-dist|pdf-lib)\//.test(normalized)) {
            return 'vendor-pdf';
          }
          if (/\/node_modules\/lucide-react\//.test(normalized)) {
            return 'vendor-icons';
          }
          if (
            /\/node_modules\/(antd|@ant-design|rc-[^/]+|@rc-component|dayjs)\//.test(normalized)
          ) {
            return 'vendor-antd';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
});
