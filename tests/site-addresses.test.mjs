import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Opening a page by its address asks Netlify for it before the app has loaded.
// Every page needs a rule that sends the visitor to the app, or they get "not found".
test('every page opens from its own address', () => {
  const pages = [...readFileSync('src/App.tsx', 'utf8').matchAll(/<Route path="([^"]+)"/g)]
    .map(([, path]) => path)
    .filter((path) => path !== '/');
  const rules = readFileSync('netlify.toml', 'utf8').split('[[redirects]]').slice(1);

  assert.ok(pages.length > 0);
  for (const page of pages) {
    const rule = rules.find((text) => text.includes(`from = "${page}"`));
    assert.ok(rule, `${page} has no rule in netlify.toml`);
    assert.match(rule, /to = "\/index\.html"/);
    assert.match(rule, /status = 200/);
  }
});
