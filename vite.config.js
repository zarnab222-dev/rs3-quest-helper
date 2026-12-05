import { cp, readFile } from 'node:fs/promises';
import { defineConfig } from 'vite';

const assets = ['libs', 'appconfig.json', 'appconfig-tile.json', 'icon.png', 'icon-tile.png', 'tile.html', 'style.css'];
export default defineConfig({
  base: './',
  build: { target: 'es2020' },
  server: { proxy: { '/api': 'http://127.0.0.1:4190' } },
  plugins: [{
    name: 'copy-alt1-assets',
    apply: 'build',
    async closeBundle() {
      const html = await readFile('dist/index.html', 'utf8');
      const files = html.includes('src="app.js"') ? [...assets, 'app.js'] : assets;
      await Promise.all(files.map(asset => cp(asset, 'dist/' + asset, { recursive: true })));
    },
  }],
});
