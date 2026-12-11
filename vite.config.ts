import { defineConfig } from 'vite';

// base './' 讓遊戲可以放在 GitHub Pages 的子路徑（/OldMacDonaldGotPackage/）下執行
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 6000,
  },
});
