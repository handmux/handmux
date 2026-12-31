import { runInNewContext } from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';
import hammerhead from 'testcafe-hammerhead';
import { createBrowserPreviewManager } from '../src/browser/manager.js';
import { optionalChainScript } from '../src/browser/hammerheadOptionalChain.js';

async function startAndCloseManager() {
  const manager = await createBrowserPreviewManager({ profilePersistence: { async close() {} } });
  await manager.close();
}

const control = 'const name = user?.profile.name; window.postMessage(name, "*");';
const originalControl = hammerhead.processScript(control);
beforeAll(startAndCloseManager);

function execute(source) {
  const trace = [];
  try {
    return { value: runInNewContext(source, { trace }), trace };
  } catch (error) {
    return { error: error.name, trace };
  }
}

// Exercise the same receiver adapter as the browser, using Hammerhead's own
// fallback header for non-DOM objects. Real Windows and Locations are covered
// separately through the Chrome proxy route.
const bridge = `
  ${hammerhead.processScript('void 0;', true)}
  globalThis.window = { __call$, __get$, __get$PostMessage, '%hammerhead%': {
    nativeMethods: { Proxy },
    utils: { dom: { isWindow: owner => owner === window, isDocument: () => false, isLocation: () => false } },
  } };
  ${optionalChainScript}
`;

function compare(expression, setup = '') {
  const script = `${setup}\nconst result = ${expression}; result;`;
  const native = execute(script);
  expect(native.error).not.toBe('SyntaxError');
  const processed = hammerhead.processScript(script, true);
  expect(execute(processed)).toEqual(native);
  expect(execute(bridge + processed)).toEqual(native);
}

describe('proxy optional chains, compared to native JavaScript', () => {
  it('keeps unrelated chains and existing non-optional instrumentation unchanged', () => {
    expect(hammerhead.processScript(control)).toBe(originalControl);
  });

  it('does not apply the compatibility patch twice when recreating the manager', async () => {
    const source = 'text?.replace("a", "b").length';
    const once = hammerhead.processScript(source, true);
    await startAndCloseManager();
    expect(hammerhead.processScript(source, true)).toBe(once);
    compare(source, 'const text = null;');
  });

  it('does not fall back to native navigation in a window missing the task script', () => {
    const result = execute(`
      ${hammerhead.processScript('void 0;', true)}
      globalThis.window = { __call$, __get$ };
      ${hammerhead.processScript('({ replace() { trace.push("unprotected"); } })?.replace();', true)}
    `);
    expect(result).toEqual({ error: 'TypeError', trace: [] });
  });

  it('keeps the adapter and uses fresh call hooks after Hammerhead reattaches a document', () => {
    const result = execute(bridge + `
      window.postMessage = () => trace.push("native");
      __call$ = window.__call$ = (owner, method, args) => trace.push(method, args[0]);
      ${hammerhead.processScript(`
        const count = text => text?.replace("a", "b").length;
        window?.postMessage("reattached", "*");
        [count(null), count("abc")];
      `, true)}
    `);
    expect(result).toEqual({ value: [undefined, 3], trace: ['postMessage', 'reattached'] });
  });

  it('respects detached tagged calls while retaining protection for their original owner', () => {
    // WebKit can call a parenthesized optional tag without its receiver.
    const result = execute(bridge + `
      const adapt = __get$.__handmuxChain;
      const obj = { tag() { "use strict"; return this; } };
      const facade = adapt(obj, "m"), detached = facade.tag, other = {};
      window.postMessage = () => trace.push("native");
      window.__call$ = (owner, key) => trace.push(owner === window, key);
      const notify = adapt(window, "m").postMessage;
      notify("message", "*");
      [facade.tag() === obj, detached() === undefined, detached.call(other) === other];
    `);
    expect(result).toEqual({ value: [true, true, true], trace: [true, 'postMessage'] });
  });

  it.each([
    'text?.replace(/a/g, "_").length',
    'text?.replace("a", "b").trim().length',
    'text?.replace?.("a", "b").length',
    '(text?.replace("a", "b")).length',
    '(text?.replace(/a/g, "x")).replace(trace.push("arg"), "y")',
    'text?.replace("a", "b").replace("b", "c").length',
  ])('preserves the exact chain boundary in %s', (expression) => {
    for (const text of ['undefined', 'null', '" aa "', '""']) {
      compare(expression, `const text = ${text};`);
    }
  });

  it.each([
    'obj?.[method](arg).length',
    'obj?.[getKey()](getArg()).length',
    'getObject()?.replace(getArg(), "b").length',
    'getObject()?.replace?.(getArg(), "b").length',
    'getObject()?.[getKey()]?.(getArg()).length',
    '(getObject()?.valueOf()).replace(getArg(), "b").length',
    '(getObject()?.valueOf())[getKey()](getArg()).length',
  ])('evaluates the receiver, key, getter and arguments in order in %s', (expression) => {
    for (const receiver of [
      'undefined',
      '{}',
      '{ replace: 0 }',
      '{ replace() {} }',
      '{ get replace() { trace.push("read"); throw new RangeError() } }',
      `{ get replace() { trace.push("read"); return function (arg) {
        trace.push(this === obj, arg); return "result";
      } } }`,
    ]) {
      compare(expression, `
        const obj = ${receiver}, method = "replace", arg = "a";
        function getObject() { trace.push("receiver"); return obj; }
        function getKey() { trace.push("key"); return method; }
        function getArg() { trace.push("arg"); return arg; }
      `);
    }
  });

  it.each([
    'obj?.nested.replace("a", "b").length',
    'obj?.nested?.replace("a", "b").length',
    'obj?.nested?.replace?.("a", "b").length',
    'obj?.nested?.trim().replace("a", "b").length',
    'obj?.nested?.replace("a", "b").href.length',
    'obj?.nested?.replace("a", "b")[getKey()]',
    'obj?.nested?.replace("a", "b")?.[getKey()]',
    'obj?.nested?.[getKey()]?.().length',
    'obj?.href.replace("a", "b").length',
    'obj?.[getKey()].replace("a", "b").length',
  ])('only short-circuits the explicit optional steps in %s', (expression) => {
    for (const receiver of ['null', '{}', '{ nested: "abc", href: "abc" }', '{ nested: { replace() {} } }']) {
      compare(expression, `
        const obj = ${receiver};
        function getKey() { trace.push("key"); return "nested"; }
      `);
    }
  });

  it.each([
    'obj.method?.().replace("a", "b").length',
    'fn?.().replace("a", "b").length',
    'obj?.[key].replace?.("a", "b").length',
    '(obj?.method)?.(trace.push("arg")).replace("a", "b").length',
    '(obj?.[key])?.(trace.push("arg"))',
    'win.postMessage(obj?.nested.replace("a", "b").length, "*")',
    'win.postMessage(obj?.nested?.replace("a", "b").length, "*")',
    'Object.assign({}, { value: obj?.replace?.().length }).value',
    'delete obj?.replace().href',
  ])('preserves nested calls, grouping and enclosing expressions in %s', (expression) => {
    for (const receiver of [
      'null', '{}', '{ replace() {} }',
      '{ nested: "abc", method() { trace.push(this === obj); return "abc"; } }',
    ]) {
      compare(expression, `
        const obj = ${receiver}, key = "method", fn = obj && obj.method;
        const win = { postMessage(value) { trace.push(value); } };
      `);
    }
  });

  it.each(['this.#value', 'super.value'])('accepts %s as a chain root', (owner) => {
    compare('new Demo().read()', `
      class Demo extends Object {
        #value;
        read() { return ${owner}?.replace("a", "b").length; }
      }
    `);
  });

  it.each(['null', '{}', 'new Demo()', 'new Demo("abc")'])('guards a private access on %s', (owner) => {
    compare(`new Demo().read(${owner})`, `
      class Demo {
        #value;
        constructor(value) { this.#value = value }
        read(obj) {
          const get = () => { trace.push("receiver"); return obj; };
          return get()?.#value.replace(trace.push("arg"), "b").length;
        }
      }
    `);
  });

  it.each(['super.missing', 'super.value', 'this.#missing', 'this.#value'])('keeps optional %s() bound', (owner) => {
    compare('new Demo().read()', `
      class Base { value() { trace.push(this instanceof Demo); return "abc"; } }
      class Demo extends Base {
        #missing;
        #value() { trace.push(this instanceof Demo); return "abc"; }
        read() { return ${owner}?.(trace.push("arg")).replace("a", "b").length; }
      }
    `);
  });

  it.each(['null', 'new Demo()', 'new Demo(() => "abc")'])('preserves private method receivers on %s', (obj) => {
    compare(`new Demo().read(${obj})`, `
      class Demo {
        #value;
        constructor(value) { this.#value = value; }
        read(o) { return o?.#value(trace.push("arg")).replace("a", "b").length; }
      }
    `);
  });

  it.each([
    'o?.inner.#value.replace("a", "b").length',
    'o?.replace().#value.length',
    'o?.replace()?.#value.replace("a", "b").length',
    '(o?.#method)(trace.push("arg"))?.replace("a", "b")',
    'o?.#method?.(trace.push("arg")).replace("a", "b")',
    'o?.inner.#method(trace.push("arg")).replace("a", "b")',
  ])('does not split the chain at a private member in %s', (expression) => {
    for (const receiver of ['null', 'new Demo()', 'new Demo("abc")']) {
      compare(`new Demo().read(${receiver})`, `
        class Demo {
          #value;
          constructor(value) { this.#value = value; this.inner = this; }
          #method() { trace.push(this instanceof Demo); return this.#value; }
          replace() { return this; }
          read(o) { const Reflect = 0; return ${expression}; }
        }
      `);
    }
  });

  it.each([
    '(obj?.replace)(trace.push("arg"))',
    '(obj?.[key])(trace.push("arg"))',
    '(obj?.replace("a", "b")).length',
    'new (obj?.replace)(trace.push("arg"))',
    'new (obj?.[key])(trace.push("arg"))',
    '(obj?.[key])`tag`',
  ])('preserves parentheses around %s when the ancestor is regenerated', (expression) => {
    for (const obj of ['null', '{ replace: function () { trace.push(this === obj); } }']) {
      compare(`win.postMessage(${expression}, "*")`, `
        const obj = ${obj}, key = "replace";
        const win = { postMessage() { trace.push("sent"); } };
      `);
    }
  });

  it.each([
    'new (obj?.[key]).Type(trace.push("arg")).value',
    'Object.assign({}, { x: (obj?.[key]).length }).x',
    'Object.assign({}, { x: (obj?.[key]).read(trace.push("arg")) }).x',
  ])('ends a grouped chain before an outer member in %s', (expression) => {
    for (const obj of ['{ get entry() { trace.push("getter"); return entry; } }', 'null', '{}']) {
      compare(expression, `
        function entry(a, b) {}
        entry.Type = class { constructor(value) { this.value = value; } };
        entry.read = function (arg) { trace.push(this === entry); return arg; };
        const obj = ${obj}, key = "entry";
      `);
    }
  });

  it('preserves automatic semicolon insertion before a chain', () => {
    compare('trace.length', 'const obj = null; trace.push("first")\nobj?.replace(trace.push("arg")).length;');
  });

  it.each([
    'obj?.postMessage?.(trace.push("arg"))',
    '(obj?.postMessage)?.(trace.push("arg"))',
    'obj?.postMessage.call(obj, trace.push("arg"))',
    'obj?.postMessage?.call(obj, trace.push("arg"))',
    'typeof obj?.postMessage',
  ])('keeps ordinary postMessage methods observable in %s', (expression) => {
    for (const receiver of ['null', '{}', '{ postMessage() { trace.push(this === obj) } }']) {
      compare(expression, `const obj = ${receiver};`);
    }
  });
});
