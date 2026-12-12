const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const root = join(__dirname, '..');
const manifest = () => JSON.parse(readFileSync(join(root, 'packages/ui/package.json'), 'utf8'));
const components = [
  'badge', 'button', 'card', 'dialog', 'dropdown-menu', 'input', 'label',
  'native-select', 'password-input', 'select', 'separator', 'skeleton',
  'sonner', 'table', 'tabs', 'textarea',
];

test('common primitives resolve through the shared package and have no app copies', () => {
  const exports = manifest().exports;
  assert.equal(exports['./components/*'], './components/*.tsx');
  for (const name of components) {
    const file = name + '.tsx';
    assert.ok(existsSync(join(root, 'packages/ui/components', file)), name);
    for (const app of ['web', 'control']) {
      assert.equal(existsSync(join(root, 'apps', app, 'components/ui', file)), false, `${app}/${file}`);
    }
  }
});

test('shared primitives have no app aliases or app dependencies', () => {
  for (const name of components) {
    const css = readFileSync(join(root, 'packages/ui/components', name + '.tsx'), 'utf8');
    assert.doesNotMatch(css, /from ['"](?:@\/|next\/|next-themes|@nventra\/(?:types|control|backend))/);
  }
});

test('shared components use the React runtime supplied by the host app', () => {
  const { dependencies, peerDependencies } = manifest();
  for (const runtime of ['react', 'react-dom']) {
    assert.ok(peerDependencies[runtime], runtime);
    assert.equal(dependencies[runtime], undefined, runtime);
  }
});
