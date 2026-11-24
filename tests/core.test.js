const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const read = name => readFileSync(join(__dirname, '..', name), 'utf8');

test('chaque bouton de section référence un panneau existant', () => {
  const html = read('popup.html');
  const controls = [...html.matchAll(/<button type="button" class="section-header" data-target="([^"]+)" aria-controls="([^"]+)" aria-expanded="true"/g)];
  assert.equal(controls.length, 5);
  for (const [, target, controlled] of controls) {
    assert.equal(target, controlled);
    assert.ok(html.includes('id="' + target + '"'));
  }
});

test('ouvrir et fermer un panneau tient aria-expanded à jour', () => {
  let click;
  const attributes = new Map();
  const hidden = new Set();
  const header = {
    addEventListener(type, handler) { if (type === 'click') click = handler; },
    getAttribute() { return 'settingsBody'; },
    setAttribute(name, value) { attributes.set(name, value); },
    classList: { toggle() {} },
  };
  const body = { classList: { toggle(name) {
    if (hidden.delete(name)) return false;
    hidden.add(name);
    return true;
  } } };
  const document = { querySelector() {}, addEventListener() {}, querySelectorAll: () => [header], getElementById: () => body };
  vm.runInNewContext(read('popup.js') + '\ninitCollapsibleSections();', { document });
  click();
  assert.equal(hidden.has('hidden'), true);
  assert.equal(attributes.get('aria-expanded'), 'false');
  click();
  assert.equal(hidden.has('hidden'), false);
  assert.equal(attributes.get('aria-expanded'), 'true');
});
