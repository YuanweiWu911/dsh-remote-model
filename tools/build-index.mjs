/**
 * Regenerate ./index.json — the format‑1 market index for this plugin.
 * Sources of truth: package.json (name/version/description/repository/engines)
 * and the TEXTS below (this plugin keeps its UI strings in client.js, so the
 * Discover titles/descriptions live here rather than in locale/*.json).
 *
 * Usage: node tools/build-index.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const repoUrl = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');

const TEXTS = {
  category: {
    key: 'provider',
    title: { en: 'Models & access', zh: '模型与接入' },
  },
  title: { en: 'Remote models', zh: '远程模型' },
  description: {
    en: 'Register remote vLLM servers (Anthropic-compatible) from the Settings page — SSH password tunnels or direct HTTP. Every server and every model becomes its own provider, all usable at the same time.',
    zh: '在设置页登记远程 vLLM（Anthropic 兼容）服务器：SSH 密码隧道或直连 HTTP。每台服务器、每个模型各自成为一个 provider，可同时使用。',
  },
  keywords: ['vllm', 'remote', 'ssh', 'tunnel', 'provider', '远程', '模型'],
};

const index = {
  format: 1,
  title: { en: `${pkg.name} index`, zh: `${pkg.name} 索引源` },
  metadata: {
    categories: {
      [TEXTS.category.key]: { title: TEXTS.category.title },
    },
    labels: {},
    sortKeys: {},
  },
  plugins: [
    {
      name: pkg.name,
      title: TEXTS.title,
      description: TEXTS.description,
      icon: 'icon.svg',
      author: pkg.author,
      homepage: repoUrl,
      repository: { url: repoUrl },
      metadata: {
        category: TEXTS.category.key,
        keywords: TEXTS.keywords,
        labels: [],
        sortKeys: {},
      },
      versions: [
        {
          version: pkg.version,
          publishTimestamp: Math.floor(Date.now() / 1000),
          source: { type: 'npm' },
          engines: { dsh: pkg.engines.dsh },
        },
      ],
    },
  ],
};

fs.writeFileSync(path.join(root, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8');
console.log(`wrote index.json for ${pkg.name}@${pkg.version}`);
