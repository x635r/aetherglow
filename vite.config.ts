import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5199, host: '127.0.0.1' },
  // 全套测试并行跑时各文件争抢 CPU，单个用例的墙钟时间会被拉长数倍。
  // 「黄金层覆盖率必须存在峰值」单独跑 0.75s，全套跑时超过 vitest 3 的
  // 默认 5s 上限而误报超时。把上限提到 20s：它捕捉的是「真的死循环」，
  // 而不是「机器当时在忙别的」。
  test: {
    testTimeout: 20000,
    hookTimeout: 20000,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/chart.js')) return 'vendor-chart';
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) return 'vendor-react';
          return undefined;
        },
      },
    },
  },
});
