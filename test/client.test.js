import test from 'node:test';
import assert from 'node:assert/strict';

let loaded;
globalThis.window = { __ModuleLoader__: { load(m) { loaded = m; } } };
await import('../client.js');

const React = {
  Fragment: 'Fragment',
  createElement(type, props, ...children) {
    return { type, props: props || {}, children };
  },
};

const client = loaded.factory((name) => {
  if (name === 'react') return React;
  throw new Error(`unexpected require: ${name}`);
});

let registered;
client.apply({
  effect(fn) { return fn(); },
  locale: { register() { return () => {}; } },
  slots: {
    inject(_key, render) { return render(); },
    register(options, component) { registered = { options, component }; return () => {}; },
  },
});

const state = (draft, extra = {}) => ({ draft, phase: 'plain', occurrences: [], ...extra });

function mount(draft, extra) {
  const calls = { set: [], persist: 0 };
  const props = {
    useInput: (select) => select(state(draft, extra)),
    inputActions: {
      setDraft(text) { calls.set.push(text); },
      persistDraft() { calls.persist += 1; },
    },
    t: (key) => key,
  };
  const tree = registered.component(props);
  const div = tree.children.find((child) => child && child.type === 'div');
  const buttons = div.children.flat().filter((child) => child && child.type === 'button');
  const button = (index) => buttons.find((_, i) => i === index);
  return { calls, div, buttons, button };
}

test('登记到输入卡片工具行（新会话的 hero 也渲染）', () => {
  assert.equal(registered.options.name, 'conversation.input.left');
  assert.equal(registered.options.id, 'desk-mode');
  assert.equal(registered.options.order, 0);
});

test('空草稿默认自动，点工程写出「工程：」前缀', () => {
  const ui = mount('');
  assert.equal(ui.buttons[0].props['data-active'], 'true');
  ui.buttons[2].props.onClick();
  assert.deepEqual(ui.calls.set, ['工程：']);
  assert.equal(ui.calls.persist, 1);
});

test('已有草稿会保留，并替换另一种前缀', () => {
  const ui = mount('闲聊：帮我改一下 lib/index.js');
  assert.equal(ui.buttons[1].props['data-active'], 'true');
  ui.buttons[2].props.onClick();
  assert.deepEqual(ui.calls.set, ['工程：帮我改一下 lib/index.js']);
});

test('点自动去掉前缀', () => {
  const ui = mount('工程：帮我看看');
  ui.buttons[0].props.onClick();
  assert.deepEqual(ui.calls.set, ['帮我看看']);
});

test('发送中禁用切档', () => {
  const ui = mount('在吗', { phase: 'sending' });
  assert.ok(ui.buttons.every((b) => b.props.disabled === true));
  ui.buttons[2].props.onClick();
  assert.equal(ui.calls.set.length, 0);
});

test('草稿带 @ 引用时禁用换档，避免 setDraft 丢掉引用', () => {
  const ui = mount('@lib/index.js 看看', { occurrences: [{ kind: 'reference' }] });
  assert.equal(ui.buttons[0].props.disabled, true);
  assert.equal(ui.buttons[2].props.disabled, true);
  ui.buttons[2].props.onClick();
  assert.equal(ui.calls.set.length, 0);
});
