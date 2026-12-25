'use strict';
const path = require('node:path');

// Read-only catalogs shipped inside the official ASAR resources directory.
// The renderer only needs these to populate discovery templates; never expose
// arbitrary resources or host paths through file.read_text.
const BUNDLED_CATALOGS = new Set([
  'data/marketplace-agents.json',
  'data/agents-zh.json',
  'data/agents-en.json'
]);

function resolveBundledCatalog(inputPath, resourcesRoot) {
  if (typeof inputPath !== 'string' || !inputPath || inputPath.length > 1024 || /[\x00-\x1f\x7f]/.test(inputPath)) return null;
  if (typeof resourcesRoot !== 'string' || !resourcesRoot) return null;
  const root = path.resolve(resourcesRoot);
  const absolute = path.resolve(inputPath);
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  const normalized = relative.split(path.sep).join('/');
  if (!BUNDLED_CATALOGS.has(normalized)) return null;
  return { relativePath: normalized, absolutePath: path.join(root, ...normalized.split('/')) };
}

module.exports = { BUNDLED_CATALOGS, resolveBundledCatalog };
