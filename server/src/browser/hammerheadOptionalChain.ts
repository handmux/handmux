import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const scriptModule = 'testcafe-hammerhead/lib/processing/script';
const helper = '__handmuxChain';

interface Node {
  type: string;
  optional?: boolean;
  object?: Node;
  callee?: Node;
  tag?: Node;
  expression?: Node;
  property?: Node;
  operator?: string;
  body?: Node;
}
interface Transformer {
  name: string;
  condition(node: Node, parent: Node): boolean;
  run(node: Node, parent: Node): Node | null;
}
type Transformers = Map<string, Transformer[]>;
type Step = { node: Node; key: 'object' | 'callee'; kind: 'm' | 'g' | 'f'; optional: boolean; target: boolean };

interface Parser {
  type: unknown;
  parseSubscript(base: Node, ...args: unknown[]): Node;
}

// Hammerhead replaces e.g. value?.replace(arg).length with
// __call$(value, "replace", [arg], false, true).length. A function cannot skip
// evaluating its arguments, or short-circuit the remainder of a JS chain.
// Keep the chain itself native. Only adapt its receiver up to the last access
// that requires Hammerhead, leaving all arguments and computed keys in place.
export function installHammerheadOptionalChainCompat(): void {
  const map = require(`${scriptModule}/transformers`) as Transformers;
  if (map.get('ChainExpression')?.some(item => item.name === helper)) return;
  const calls = map.get('CallExpression')?.filter(item =>
    item.name === 'method-call' || item.name === 'post-message-call-apply-bind');
  const getters = map.get('MemberExpression')?.filter(item =>
    item.name === 'property-get' || item.name === 'computed-property-get' || item.name === 'window-post-message-get');
  if (calls?.length !== 2 || getters?.length !== 3 || map.has('ChainExpression')) {
    throw new Error('unsupported Hammerhead optional chain transformers');
  }
  const replace = require(`${scriptModule}/transformers/replace-node`) as (
    node: Node, replacement: Node, parent: Node, key: string,
  ) => void;
  const builder = require(`${scriptModule}/node-builder`) as {
    createSimpleCallExpression(callee: Node, args: Node[]): Node;
    createSimpleLiteral(value: string): Node;
    createSequenceExpression(expressions: Node[]): Node;
    createArrayExpression(expressions: Node[]): Node;
  };
  const acorn = createRequire(require.resolve(scriptModule))('acorn-hammerhead') as {
    Parser: { prototype: Parser };
    tokTypes: { questionDot: unknown };
    parseExpressionAt(code: string, start: number, options: { ecmaVersion: number }): Node;
  };
  // acorn-hammerhead propagates the preceding node's optional flag to a
  // subsequent ordinary member. If an ancestor is reprinted, this turns
  // a?.b.c into a?.b?.c. Recover the actual operator from the parser token.
  const parser = acorn.Parser.prototype;
  const parse = parser.parseSubscript;
  if (parse?.length !== 7 || !acorn.tokTypes.questionDot) {
    throw new Error('unsupported Hammerhead subscript parser');
  }
  parser.parseSubscript = function (base, ...args) {
    const optional = this.type === acorn.tokTypes.questionDot;
    const result = parse.call(this, base, ...args);
    if (result !== base && result.type === 'MemberExpression' && result.optional && !optional) {
      result.optional = false;
    }
    return result;
  };
  const expression = (code: string) => acorn.parseExpressionAt(code, 0, { ecmaVersion: 13 });
  // Only workers can fall back to native access. A Window must use the task
  // script's DOM hooks. Start with an identifier to preserve automatic
  // semicolon insertion. Only class-specific steps need an adapter in workers.
  const lookup = (fallback: string) =>
    expression(`__get$([__get$.${helper} || (!globalThis.window && (${fallback}))], 0)`);
  const adapt = lookup('x => x');
  const classAdapt = lookup(`(${adapter})(globalThis.Proxy, globalThis.Reflect.apply)`);
  function operation(step: Step): Node {
    const kind = builder.createSimpleLiteral(step.kind);
    if (step.kind === 'f' && step.node.callee?.object?.type === 'Super') {
      return builder.createArrayExpression([kind, expression('this')]);
    }
    const field = step.node.property;
    if (field?.type !== 'PrivateIdentifier') return kind;
    // A private access requires the branded owner. Keep a lexical accessor
    // and let the facade handle a normal property at the same position.
    const read = expression('v => v.field');
    read.body!.property = field;
    replace(field, expression('field'), step.node, 'property');
    return builder.createArrayExpression([kind, read]);
  }
  const native = new WeakSet<Node>();
  for (const transformer of [...calls, ...getters]) {
    const original = transformer.condition;
    transformer.condition = (node, parent) => !native.has(node.callee || node) && original(node, parent);
    if (transformer.name !== 'method-call') continue;
    // In (a?.b).replace(arg()), the outer call is outside the chain and
    // Hammerhead visits it first. Adapt only its receiver so a failed method
    // lookup throws before arg() runs, while DOM calls still use the proxy.
    const run = transformer.run;
    transformer.run = (node, ...args) => {
      const member = node.callee;
      if (member?.object?.type !== 'ChainExpression') return run(node, ...args);
      const owner = member.object;
      const wrapper = builder.createSimpleCallExpression(adapt, [owner, builder.createSimpleLiteral('m')]);
      replace(owner, wrapper, member, 'object');
      return null;
    };
  }
  map.set('ChainExpression', [{
    name: helper,
    condition: () => true,
    run(chain, parent) {
      const steps: Step[] = [];
      let next = chain;
      // When regenerating an ancestor, esotope can extend (a?.b).c or
      // (a?.b)(arg) past the chain boundary, even producing invalid new a?.b.c().
      // A single expression forces parentheses without a comma operator.
      if (parent.object === chain) {
        parent.object = builder.createSequenceExpression([chain]);
      } else if (parent.callee === chain || parent.tag === chain) {
        const grouped = builder.createSequenceExpression([chain]);
        if (parent.tag === chain) parent.tag = grouped;
        else parent.callee = grouped;
        if (parent.type !== 'NewExpression') next = builder.createSimpleCallExpression(chain.expression!, []);
      }
      let node = chain.expression;
      while (node && (node.type === 'MemberExpression' || node.type === 'CallExpression')) {
        if (node.type === 'MemberExpression') {
          const called = next.type === 'CallExpression';
          if (node.object?.type === 'Super') break;
          const deleted = next === chain && parent.type === 'UnaryExpression' && parent.operator === 'delete';
          if (deleted) native.add(node);
          const member = node;
          steps.push({
            node, key: 'object', kind: called ? 'm' : 'g',
            optional: !!(node.optional || (called && next.optional)),
            target: called ? calls.some(t =>
              (t.name === 'method-call' || member.object?.type === 'MemberExpression') && t.condition(next, chain)) :
              !deleted && getters.some(t => t.condition(member, next)),
          });
        } else if (node.callee?.type === 'ChainExpression' && node.callee.expression?.type === 'MemberExpression') {
          // A member in parentheses still carries its original receiver in
          // (a?.method)?.(). Keep the parentheses and adapt a, not a?.method.
          next = { ...node, callee: node.callee.expression };
          node = node.callee.expression;
          continue;
        } else if (node.callee?.type !== 'MemberExpression' || node.callee.object?.type === 'Super') {
          steps.push({ node, key: 'callee', kind: 'f', optional: !!node.optional, target: false });
        }
        next = node;
        node = node.object || node.callee;
      }
      const lastTarget = steps.findIndex(step => step.target);
      if (lastTarget < 0) return null;
      steps.reverse();
      const start = steps.findIndex(step => step.optional || step.target);
      const path = steps.slice(start, steps.length - lastTarget);
      const first = path[0]!;
      const owner = first.node[first.key]!;
      const needsAccessors = path.some(step => step.node.property?.type === 'PrivateIdentifier' ||
        step.node.callee?.object?.type === 'Super');
      const kinds = needsAccessors ? builder.createArrayExpression(path.map(operation)) :
        builder.createSimpleLiteral(path.map(step => step.kind).join(''));
      const wrapper = builder.createSimpleCallExpression(needsAccessors ? classAdapt : adapt, [owner, kinds]);
      replace(owner, wrapper, first.node, first.key);
      for (const step of path) native.add(step.node);
      return null;
    },
  }]);
}

// Path steps are property reads (g), methods (m), or standalone calls (f).
// Class-specific steps also carry a private getter or the receiver for super.
const adapter = `(Proxy, apply, read, invoke) => function adapt(owner, path) {
  'use strict';
  if (!path.length || owner === null || owner === undefined) return owner;
  if (path === 'm' && typeof owner !== 'object' && typeof owner !== 'function') return owner;
  const rest = path.slice(1);
  const step = path[0];
  const kind = typeof step === 'string' ? step : step[0];
  const access = typeof step === 'string' ? undefined : step[1];
  if (kind === 'f') return typeof owner !== 'function' ? owner :
    (...args) => adapt(apply(owner, access, args), rest);
  const facade = new Proxy({}, { get(_target, key) {
    const value = access ? access(owner) : read && kind === 'g' ? read(owner, key) : owner[key];
    if (kind === 'g') return adapt(value, rest);
    if (typeof value !== 'function') return value;
    return function (...args) {
      const receiver = this === facade ? owner : this;
      return adapt(invoke && !access ? invoke(owner, key, value, receiver, args) : apply(value, receiver, args), rest);
    };
  } });
  return facade;
}`;

// This hook runs in the regular Hammerhead task script before page code.
// Preserve nullish values themselves so the native ?. checks happen at the
// exact points the author chose. Never pass the facade as a method receiver.
export const optionalChainScript = `(() => {
  const hh = window['%hammerhead%'];
  // Hammerhead reuses its static getter after document.open(), but replaces
  // __call$ and __get$PostMessage with new closures. Resolve those at use time.
  const get = window.__get$;
  if (!get || get.${helper}) return;
  const dom = hh.utils.dom;
  const { Proxy, documentReferrerGetter } = hh.nativeMethods;
  const apply = Reflect.apply;
  const descriptor = Object.getOwnPropertyDescriptor;
  // Native Web IDL checks avoid observing user-defined __proto__, toString
  // and Proxy traps. Cross-origin Location reads must still go to Hammerhead.
  function brand(getter, fallback) {
    if (!getter) return fallback;
    return owner => {
      try { apply(getter, owner, []); return true; }
      catch (error) { return error.name === 'SecurityError'; }
    };
  }
  const isWindow = brand(descriptor(window, 'window')?.get, dom.isWindow);
  const isLocation = brand(window.location && descriptor(window.location, 'href')?.get, dom.isLocation);
  const isDocument = brand(documentReferrerGetter, dom.isDocument);
  function read(owner, key) {
    if (key === 'postMessage' && isWindow(owner)) return window.__get$PostMessage(owner);
    if ((key === 'location' && (isWindow(owner) || isDocument(owner))) ||
        (key === 'href' && isLocation(owner))) return get(owner, key);
    return owner[key];
  }
  function invoke(owner, key, method, receiver, args) {
    const protect = key === 'postMessage' ? isWindow(owner) :
      (key === 'replace' || key === 'assign') && isLocation(owner);
    return protect ? window.__call$(owner, key, args) : apply(method, receiver, args);
  }
  const adapt = (${adapter})(Proxy, apply, read, invoke);
  Object.defineProperty(get, '${helper}', { value: adapt });
})();`;
