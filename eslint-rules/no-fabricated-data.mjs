/**
 * ESLint Rule: no-fabricated-data (Issue #440)
 *
 * Reports Math.random() and crypto.getRandomValues() in UI code
 * (app/**, components/**) so invented live-looking data cannot return.
 *
 * Exempt a call with `// fabricated-data-ok: <reason>` on the same line or
 * the line above. The reason must be non-empty.
 */

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      random:
        "Do not use {{name}} in UI code: it fabricates data. Use a real source or annotate with // fabricated-data-ok: <reason>.",
    },
  },
  create(context) {
    const src = context.sourceCode;
    const exempt = (node) => {
      const line = node.loc?.start.line;
      if (!line) return false;
      const current = src.lines[line - 1] ?? "";
      const previous = src.lines[line - 2] ?? "";
      return [current, previous].some((l) => /fabricated-data-ok:\s*\S/.test(l));
    };
    const report = (node, name) => {
      if (!exempt(node)) {
        context.report({ node, messageId: "random", data: { name } });
      }
    };
    return {
      "CallExpression[callee.object.name='Math'][callee.property.name='random']": (n) =>
        report(n, "Math.random()"),
      "CallExpression[callee.property.name='getRandomValues']": (n) =>
        report(n, "crypto.getRandomValues()"),
      "MemberExpression[property.name='getRandomValues']": (n) => {
        // Only flag when it is not already the callee of a CallExpression
        // (that case is covered by the CallExpression selector above).
        if (n.parent?.type === "CallExpression" && n.parent.callee === n) return;
        report(n, "crypto.getRandomValues()");
      },
    };
  },
};
