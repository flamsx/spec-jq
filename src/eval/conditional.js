// L14-if: `if C then A elif C2 then B else D end`, the optional else, every output of the condition (DESIGN.md
// "Leaves"). Node If {cond, then, else}: `elif` is a nested If in `else`, `else` is null when absent.
//
// Each output of the condition branches on its own: a truthy output runs `then` on the input, a falsy output runs
// `else` when there is one, and with no `else` the input passes through unchanged. A condition with no output gives
// no output. Only the branch a condition output chooses is evaluated, so an error in the other branch never fires.

import { evaluate } from '../core/eval.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { truthy } from '../core/value.js';

/** The If node after `if` (or `elif`) was consumed: cond, `then`, the branch, `elif`/`else`/`end`. */
function parseIf(p) {
  const cond = p.parseQuery();
  p.expect('then');
  const then = p.parseQuery();
  if (p.accept('elif')) return { kind: 'If', cond, then, else: parseIf(p) };
  if (p.accept('else')) {
    const other = p.parseQuery();
    p.expect('end');
    return { kind: 'If', cond, then, else: other };
  }
  p.expect('end');
  return { kind: 'If', cond, then, else: null };
}

defineSyntax('prefix', 'if', (p) => parseIf(p));

defineNode('If', function* evaluateIf(node, input, env) {
  for (const value of evaluate(node.cond, input, env)) {
    if (truthy(value)) yield* evaluate(node.then, input, env);
    else if (node.else !== null) yield* evaluate(node.else, input, env);
    else yield input;
  }
});
