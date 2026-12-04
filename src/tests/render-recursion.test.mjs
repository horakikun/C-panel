/**
 * Rendering a page must not recurse into itself.
 *
 * The tab died with "Aw, Snap! / Out of memory" on the Cloudflare page, and the
 * API was innocent: `/api/cloudflare` answered 1166 bytes in ~10 ms. The cause
 * was a name collision. `src/pages/Cloudflare.tsx` declared
 *
 *     function Copy({ text }) { return <IconBtn icon={Copy} … />; }
 *
 * which shadows the `Copy` icon imported from lucide-react. `icon={Copy}` was
 * therefore the component *itself*: `<IconBtn>` rendered `<Icon>`, which
 * rendered `<IconBtn>`, forever. TypeScript is happy with that (the component
 * and the icon are both `(props) => JSX.Element`), and no static test noticed.
 *
 * The first half below is a cheap static guard for the general shape of that
 * mistake. The second half mounts the real page in jsdom and would have failed
 * loudly on the original code — reproduced: "FATAL ERROR: Ineffective
 * mark-compacts near heap limit … JavaScript heap out of memory" after ~28 s
 * and ~1.9 GB, which is exactly what the browser tab did.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const src = path.resolve(import.meta.dirname, '..');

/* ─────────────────── static guard: icon props must be icons ─────────────────── */

const tsxFiles = [];
for (const walk of [src]) {
  for (const entry of fs.readdirSync(walk, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name.endsWith('.tsx')) tsxFiles.push(path.join(entry.parentPath ?? walk, entry.name));
  }
}

/** Names a file declares itself as components: `function Foo(`, `const Foo = (`… */
function localComponents(text) {
  const names = new Set();
  for (const m of text.matchAll(/^(?:export\s+)?function\s+([A-Z]\w*)\s*[(<]/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^(?:export\s+)?const\s+([A-Z]\w*)\s*(?::[^=]+)?=\s*(?:\(|function\b|memo\b|forwardRef\b)/gm)) names.add(m[1]);
  return names;
}

/** Names a file imports from elsewhere. */
function importedNames(text) {
  const names = new Set();
  for (const m of text.matchAll(/import\s+(?:type\s+)?([\s\S]*?)\s+from\s+["'][^"']+["']/g)) {
    const clause = m[1];
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const piece = part.trim().replace(/\s+as\s+/, ':').split(':');
        const name = (piece[1] ?? piece[0] ?? '').trim();
        if (name) names.add(name);
      }
    }
    const def = clause.replace(/\{[\s\S]*\}/, '').replace(/,/g, ' ').trim();
    const defName = def.replace(/^\*\s+as\s+/, '').split(/\s+/)[0];
    if (defName) names.add(defName);
  }
  return names;
}

/** Drop line and block comments so prose explaining the old bug is not a hit. */
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('an icon passed as a prop is not a component the file declares', () => {
  const offenders = [];
  for (const file of tsxFiles) {
    const text = stripComments(fs.readFileSync(file, 'utf8'));
    const local = localComponents(text);
    if (!local.size) continue;
    const imported = importedNames(text);
    for (const m of text.matchAll(/\bicon=\{([A-Z]\w*)\}/g)) {
      const name = m[1];
      // Declared here *and* not brought in from a library ⇒ the prop is a
      // component, so `<Icon>` renders the component that is rendering it.
      if (local.has(name) && !imported.has(name)) {
        const line = text.slice(0, m.index).split('\n').length;
        offenders.push(`${path.relative(src, file)}:${line} icon={${name}} is a locally declared component`);
      }
    }
  }
  assert.deepEqual(offenders, [], `icon props must be icon components, not page components:\n  ${offenders.join('\n  ')}`);
});

test('no component is declared under the name of a lucide icon it imports', () => {
  const offenders = [];
  for (const file of tsxFiles) {
    const text = stripComments(fs.readFileSync(file, 'utf8'));
    const lucide = [...text.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*"lucide-react"/g)]
      .flatMap((m) => m[1].split(',').map((part) => part.trim().split(/\s/)[0]))
      .filter(Boolean);
    if (!lucide.length) continue;
    const local = localComponents(text);
    for (const name of lucide) {
      if (local.has(name)) offenders.push(`${path.relative(src, file)}: declares ${name}() but also imports the ${name} icon`);
    }
  }
  assert.deepEqual(offenders, [], `alias the icon instead (e.g. \`Copy as CopyIcon\`):\n  ${offenders.join('\n  ')}`);
});

/* ────────────────── the real thing: mount the page and look ────────────────── */

const page = path.join(src, 'pages/Cloudflare.tsx');

test('the Cloudflare page mounts with an unconnected panel without recursing', async (t) => {
  // Mounting needs a DOM and a bundler; both are optional, so skip rather than
  // fail on a machine that has not installed them.
  let esbuild, JSDOM;
  try {
    esbuild = await import('esbuild');
    ({ JSDOM } = await import('jsdom'));
  } catch {
    t.skip('esbuild/jsdom not installed — run `npm i --no-save jsdom` to enable this test');
    return;
  }

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
  const prior = {};
  const install = (key, value) => { prior[key] = globalThis[key]; globalThis[key] = value; };
  install('window', dom.window);
  install('document', dom.window.document);
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  install('HTMLElement', dom.window.HTMLElement);
  install('Event', dom.window.Event);
  install('requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 0));
  install('cancelAnimationFrame', (id) => clearTimeout(id));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));

  const entries = {
    'react': 'node_modules/react/index.js',
    'react-dom': 'node_modules/react-dom/index.js',
    'react-dom/client': 'node_modules/react-dom/client.js',
    'react/jsx-runtime': 'node_modules/react/jsx-runtime.js',
  };
  const dir = fs.mkdtempSync(path.join(src, 'tests', '.mount-'));
  const entry = path.join(dir, 'entry.tsx');
  fs.writeFileSync(entry, `import { PanelProvider } from ${JSON.stringify(path.join(src, 'store.tsx'))};
import { CloudflarePage } from ${JSON.stringify(page)};
export const App = () => <PanelProvider><CloudflarePage /></PanelProvider>;
`);

  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'browser',
    external: Object.keys(entries), jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const bundlePath = path.join(dir, 'bundle.mjs');
  fs.writeFileSync(bundlePath, built.outputFiles[0].text);

  // An unconnected panel: `tools.cloudflared: false` is what gates the block
  // containing <Copy>, so this is the state that used to recurse.
  const payload = {
    connected: false, tokenMask: null, tokenPath: null, scopes: [], account: null,
    zones: [], tunnels: [], tunnelsConfigured: false,
    tools: {
      cloudflared: false, version: null, serviceActive: false, serviceUnit: null, canWrite: false,
      install: { commands: ['curl -L https://example.invalid/cloudflared -o /tmp/cloudflared', 'dpkg -i cloudflared.deb'], canWrite: false },
    },
    local: { tunnels: [], local: false },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: new Map(), json: async () => payload, text: async () => JSON.stringify(payload) });

  const failures = [];
  const realError = console.error;
  console.error = (...args) => failures.push(args.map(String).join(' '));

  let React, createRoot, mod;
  try {
    React = await import('react');
    ({ createRoot } = await import('react-dom/client'));
    mod = await import(bundlePath);

    const host = dom.window.document.getElementById('root');
    const root = createRoot(host);
    // Create the root inside the jsdom document, once the DOM globals exist.
    root.render(React.createElement(mod.App));
    await new Promise((resolve) => setTimeout(resolve, 400));

    // Read before unmounting — unmount empties the container.
    const html = host.innerHTML || '';
    root.unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(failures.length, 0, `React reported:\n${failures.slice(0, 3).join('\n')}`);
    assert.match(html, /Connect account/, 'the page rendered its connect affordance');
    assert.match(html, /<svg/, 'icons rendered as icons');
    assert.match(html, /dpkg -i cloudflared\.deb/, 'the install block that contains <Copy> rendered');
    assert.ok(html.length < 200_000, `page HTML is ${html.length} chars — a runaway render`);
  } finally {
    console.error = realError;
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(prior)) globalThis[key] = value;
    fs.rmSync(dir, { recursive: true, force: true });
    dom.window.close();
  }
});
