import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The web app talks only to our API. In development Vite proxies the API's
// paths to it, so the browser only ever sees one origin.
const api = `http://127.0.0.1:${process.env['API_PORT'] ?? 3000}`;

// Testing on a phone over Wi-Fi (`make phone`): WEB_HOST=0.0.0.0 listens on the
// local network, and WEB_HTTPS=1 serves the self-signed certificate made by
// `make phone-cert`, since phones allow location only on secure pages. The
// default stays this machine only, over HTTP. The API is never exposed: the
// phone reaches it through this server's proxy.
const host = process.env['WEB_HOST'] ?? '127.0.0.1';
const certDir = fileURLToPath(new URL('../data/dev-cert/', import.meta.url));
const https =
  process.env['WEB_HTTPS'] === '1' && existsSync(`${certDir}cert.pem`)
    ? { key: readFileSync(`${certDir}key.pem`), cert: readFileSync(`${certDir}cert.pem`) }
    : undefined;

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    host,
    ...(https ? { https } : {}),
    port: Number(process.env['WEB_PORT'] ?? 5173),
    strictPort: true,
    proxy: { '/tiles': api, '/api': { target: api, ws: true } },
  },
  preview: {
    host: '127.0.0.1',
    port: Number(process.env['WEB_PORT'] ?? 5173),
    strictPort: true,
    proxy: { '/tiles': api, '/api': { target: api, ws: true } },
  },
});
