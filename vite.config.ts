import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// In the built app the page may only talk to PagerDuty's API: the key can't be sent anywhere else
// even if a dependency tried to. (Left out of `vite dev`, which needs a websocket for reloads.)
const CSP = [
  "default-src 'self'",
  "connect-src 'self' https://api.pagerduty.com", // 'self': the blank template for "Start a new rota"
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const csp = (): Plugin => ({
  name: 'csp',
  apply: 'build',
  transformIndexHtml: (html) => html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
});

export default defineConfig({
  plugins: [react(), csp()],
  base: './',
  test: { environment: 'node', testTimeout: 60000 },
} as any);
