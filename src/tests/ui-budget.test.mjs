/**
 * Layout guards for the "page is slowing down" bug.
 *
 * `backdrop-filter` on an always-visible surface forces the compositor to
 * re-blur everything underneath on every frame. Combined with a panel that
 * re-renders on a 2 s poll, that is what froze the Cloudflare page. These tests
 * fail if the always-on blur comes back, or if a modal stops disabling the page
 * behind it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const css = fs.readFileSync(path.join(root, 'index.css'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'components/ui.tsx'), 'utf8');

/** The body of a CSS rule, by selector. */
function ruleBody(source, selector) {
  const start = source.indexOf(`${selector} {`);
  if (start === -1) return null;
  const open = source.indexOf('{', start);
  const close = source.indexOf('}', open);
  return source.slice(open + 1, close);
}

test('always-visible cards do not use backdrop-filter', () => {
  const glass = ruleBody(css, '.glass');
  assert.ok(glass, '.glass rule should exist');
  assert.doesNotMatch(glass, /backdrop-filter/, '.glass is on every card — a live blur there pegs the compositor');
  assert.match(glass, /--card-fill/, 'the card surface should come from the pre-composited --card-fill token');
});

test('the light theme does not reintroduce a blur on cards', () => {
  const light = ruleBody(css, '[data-theme="light"] .glass');
  assert.ok(light !== null);
  assert.doesNotMatch(light ?? '', /backdrop-filter/);
});

test('--card-fill is defined for both themes', () => {
  const definitions = css.match(/--card-fill:[^;]+;/g) ?? [];
  assert.ok(definitions.length >= 2, 'dark and light both need a card fill');
});

test('the modal scrim is flat, not a full-viewport blur', () => {
  assert.doesNotMatch(ui, /backdrop-blur-sm/, 'the full-screen scrim must not blur the whole viewport');
  assert.match(ui, /bg-black\/65/, 'a flat scrim still separates the dialog');
});

test('opening a dialog stops the page behind it from painting', () => {
  assert.match(ui, /style\.contentVisibility = "hidden"/, 'the app root must stop painting behind a dialog');
  assert.match(ui, /dataset\.overlayOpen/, 'overlays set a flag so toasts can drop their blur too');
});

test('no page-level scrim blurs the whole viewport', () => {
  for (const file of ['components/ui.tsx', 'pages/Shell.tsx']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(text, /backdrop-blur/, `${file} must not put a backdrop blur on a full-screen scrim`);
  }
});

test('the drawer does not blur', () => {
  assert.match(ui, /backdropFilter: "none"/, 'the drawer sets its blur to none inline');
});

test('toasts drop the blur while a dialog is open', () => {
  assert.match(css, /html\[data-overlay-open="true"\] \.anim-toast\.glass-2 \{[^}]*backdrop-filter: none/s);
});
