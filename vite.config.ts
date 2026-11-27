import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// Dev only: serve /api/* from server/router.ts so `npm run dev` runs the full stack locally.
function devApi() {
  return {
    name: 'dym-dev-api',
    configureServer(server: any) {
      Object.assign(process.env, loadEnv('development', __dirname, ''));
      server.middlewares.use(async (req: any, res: any, next: any) => {
        if (!req.url.startsWith('/api/')) return next();
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c);
        const { handle } = await server.ssrLoadModule(path.resolve(__dirname, 'server/router.ts'));
        const out = await handle({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
        res.statusCode = out.status;
        for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v as string);
        res.end(out.body);
      });
    },
  };
}

export default defineConfig({
  root: 'web',
  base: './',
  envDir: '..',
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  plugins: [react(), devApi()],
  server: { fs: { allow: ['..'] }, host: true },
});
