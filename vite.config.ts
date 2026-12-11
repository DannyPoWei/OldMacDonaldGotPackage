import { defineConfig } from 'vite';
import pkg from './package.json' with { type: 'json' };

// base './' 讓遊戲可以放在 GitHub Pages 的子路徑（/OldMacDonaldGotPackage/）下執行
export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 6000,
  },
});
