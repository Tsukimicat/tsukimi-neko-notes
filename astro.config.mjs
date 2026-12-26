import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://tsukimicat.com',
  markdown: {
    shikiConfig: {
      theme: 'github-light',
    },
  },
});
