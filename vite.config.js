import { defineConfig, loadEnv } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { readServerConfig } from './server/config.js';

export default defineConfig(({ mode }) => {
  const { socketProxyTarget } = readServerConfig(loadEnv(mode, process.cwd(), ''));

  return {
    plugins: [svelte(), tailwindcss()],
    server: {
      proxy: {
        '/api': {
          target: socketProxyTarget,
        },
        '/socket.io': {
          target: socketProxyTarget,
          ws: true,
        },
      },
    },
  };
});