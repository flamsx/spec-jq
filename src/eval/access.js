// L06-access: access, `.foo`, `."foo"`, `.[e]` and slices `.[a:b]` on arrays, strings and null. Its row is in
// DESIGN.md "Leaves". Every message is jq 1.8.2's, to the letter: `Cannot index` quotes its key through
// core/dump.js's dumpTrunc, and a slice on a value that is neither an array, a string nor null raises it with the
// slice's own `{start, end}` object as the key.

import { dumpTrunc } from '../core/dump.js';
import { JqError } from '../core/errors.js';
import { evaluate } from '../core/eval.js';
import { numberValue } from '../core/literal.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { hasKey, isObject, objectOf, typeOf } from '../core/value.js';
import { parseTemplate } from './basics.js';

/** jq's `Cannot index <value type> with <key type> (<key>)`, the key quoted as dumpTrunc writes it. */
function cannotIndex(value, key) {
  throw new JqError(`Cannot index ${typeOf(value)} with ${typeOf(key)} (${dumpTrunc(key)})`);
}

/** jq's slice-indices error: a bound that is neither null nor a number, or a slice object without both bounds. */
function sliceIndicesError() {
  throw new JqError('Array/string slice indices must be integers');
}

/** Whether `a` and `b` are the same jq value (jq's deep equality, used for a sub-array search). */
function jqEqual(a, b) {
  if (typeOf(a) !== typeOf(b)) return false;
  if (typeOf(a) === 'number') return numberValue(a) === numberValue(b);
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => jqEqual(item, b[i]));
  }
  if (isObject(a)) {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((key) => hasKey(b, key) && jqEqual(a[key], b[key]));
  }
  return a === b;
}

/** The start indices at which `needle` occurs as a contiguous sub-array of `value` (an empty needle: none). */
function subArrayIndices(value, needle) {
  const found = [];
  if (needle.length === 0) return found;
  for (let i = 0; i + needle.length <= value.length; i += 1) {
    if (needle.every((item, j) => jqEqual(item, value[i + j]))) found.push(i);
  }
  return found;
}

/** The `[from, to]` bounds an object key slices by: both `start` and `end` must be present, null or a number. */
function sliceBounds(key) {
  if (!hasKey(key, 'start') || !hasKey(key, 'end')) sliceIndicesError();
  const from = key.start;
  const to = key.end;
  const bad = (x) => x !== null && typeOf(x) !== 'number';
  if (bad(from) || bad(to)) sliceIndicesError();
  return [from, to];
}

/** One bound, clamped to `0..len`: the start floors, the end ceils; a NaN start is 0, a NaN end is `len`. */
function clampBound(raw, len, isEnd) {
  let n = raw;
  if (Number.isNaN(n)) return isEnd ? len : 0;
  if (n < 0) n += len;
  if (n < 0) return 0;
  if (n > len) return len;
  return n;
}

// sliceValue(value, from, to): jq's `.[from:to]` on one value, `null` for an open end.
export function sliceValue(value, from, to) {
  if (value === null) return null;
  if (!Array.isArray(value) && typeof value !== 'string') {
    cannotIndex(value, objectOf([['start', from], ['end', to]]));
  }
  const bad = (x) => x !== null && typeOf(x) !== 'number';
  if (bad(from) || bad(to)) sliceIndicesError();
  const parts = Array.isArray(value) ? value : Array.from(value);
  const len = parts.length;
  const start = from === null ? 0 : clampBound(Math.floor(numberValue(from)), len, false);
  const end = to === null ? len : clampBound(Math.ceil(numberValue(to)), len, true);
  const cut = start > end ? parts.slice(end, end) : parts.slice(start, end);
  return Array.isArray(value) ? cut : cut.join('');
}

/** `.[key]` on an array: a number indexes (truncated, negative wraps, out of range is null), an array searches. */
function indexArray(value, key) {
  if (typeOf(key) === 'number') {
    const i = Math.trunc(numberValue(key));
    if (Number.isNaN(i)) return null;
    const at = i < 0 ? i + value.length : i;
    return at >= 0 && at < value.length ? value[at] : null;
  }
  if (Array.isArray(key)) return subArrayIndices(value, key);
  if (isObject(key)) {
    const [from, to] = sliceBounds(key);
    return sliceValue(value, from, to);
  }
  return cannotIndex(value, key);
}

// indexValue(value, key): jq's `.[key]` on one value (an array key on an array gives the indices of that sub-array).
export function indexValue(value, key) {
  if (value === null) {
    if (typeof key === 'string' || typeOf(key) === 'number' || isObject(key)) return null;
    return cannotIndex(value, key);
  }
  if (isObject(value)) {
    if (typeof key === 'string') return hasKey(value, key) ? value[key] : null;
    return cannotIndex(value, key);
  }
  if (Array.isArray(value)) return indexArray(value, key);
  if (typeof value === 'string') {
    if (isObject(key)) {
      const [from, to] = sliceBounds(key);
      return sliceValue(value, from, to);
    }
    return cannotIndex(value, key);
  }
  return cannotIndex(value, key);
}

/** An Index node on `target` with the literal field `name`, taking a `?` straight after it when there is one. */
function indexField(p, target, name) {
  const node = { kind: 'Index', target, key: { kind: 'Literal', value: name } };
  if (p.accept('?')) node.optional = true;
  return node;
}

/** An Index or Slice node on `target` with `?` taken straight after the closing bracket when there is one. */
function indexBracket(p, target) {
  let from = null;
  let to = null;
  let isSlice = false;
  if (!p.at(':')) from = p.parseQuery();
  if (p.accept(':')) {
    isSlice = true;
    if (!p.at(']')) to = p.parseQuery();
  }
  p.expect(']');
  const node = isSlice
    ? { kind: 'Slice', target, from, to }
    : { kind: 'Index', target, key: from };
  if (p.accept('?')) node.optional = true;
  return node;
}

/**
 * One index or slice step, dropping only its own error when it is optional: an error of the term before it, or of
 * the key or bounds, still propagates. The key's (or the start's) outputs are outermost, the term's fastest.
 */
function* evaluateStep(node, input, env, run) {
  if (node.optional) {
    try {
      yield* run();
    } catch (err) {
      if (!(err instanceof JqError)) throw err;
    }
    return;
  }
  yield* run();
}

function* evaluateIndex(node, input, env) {
  for (const key of evaluate(node.key, input, env)) {
    for (const target of evaluate(node.target, input, env)) {
      yield* evaluateStep(node, input, env, function* run() {
        yield indexValue(target, key);
      });
    }
  }
}

function* evaluateSlice(node, input, env) {
  const froms = node.from === null ? [null] : evaluate(node.from, input, env);
  for (const from of froms) {
    const tos = node.to === null ? [null] : evaluate(node.to, input, env);
    for (const to of tos) {
      for (const target of evaluate(node.target, input, env)) {
        yield* evaluateStep(node, input, env, function* run() {
          yield sliceValue(target, from, to);
        });
      }
    }
  }
}

defineSyntax('prefix', 'field', (p, token) => indexField(p, { kind: 'Identity' }, token.value));
defineSyntax('postfix', 'field', (p, left, token) => indexField(p, left, token.value));
defineSyntax('postfix', '[', (p, left) => indexBracket(p, left));
defineSyntax('postfix', 'dotstring', (p, left, token) => {
  const node = { kind: 'Index', target: left, key: parseTemplate(p, token, (child) => child) };
  if (p.accept('?')) node.optional = true;
  return node;
});
defineNode('Index', evaluateIndex);
defineNode('Slice', evaluateSlice);
