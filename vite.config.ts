import tailwindcss from '@tailwindcss/postcss';
import { cloudflare } from '@cloudflare/vite-plugin';
import vinext from 'vinext';
import { defineConfig } from 'vite';
import { licenseReportFile, thirdPartyNoticesPlugin } from './scripts/third-party-notices.mjs';
import { startupAssetsPlugin } from './scripts/startup-assets.mjs';

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === 'seatbelt';

export default defineConfig(async ({ isPreview }) => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= 'false';
  process.env.WRANGLER_LOG_PATH ??= '.wrangler/logs';
  process.env.CLOUDFLARE_DEV_REGISTRY_PATH ??= '.wrangler/registry';

  return {
    build: { license: { fileName: licenseReportFile } },
    css: { postcss: { plugins: [tailwindcss()] } },
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      startupAssetsPlugin(),
      thirdPartyNoticesPlugin(),
      vinext(),
      cloudflare({
        persistState: { path: isPreview ? '.wrangler/production-e2e' : '.wrangler/state' },
        remoteBindings: false,
        types: { generate: false },
        inspectorPort: isPreview || isCodexSeatbeltSandbox ? false : undefined,
        viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] },
      }),
    ],
  };
});
