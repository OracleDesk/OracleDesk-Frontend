const UNTRUSTED_PROP_RE = /^(question|marketQuestion|reasoning|agentName)$/;

function getMemberName(node) {
  if (!node) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression" && node.property?.type === "Identifier") {
    return node.property.name;
  }
  return null;
}

const rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require SafeText for backend and agent supplied strings in JSX",
    },
    schema: [],
    messages: {
      useSafeText:
        "Wrap backend/agent-supplied string '{{name}}' in <SafeText text={...} /> instead of raw JSX interpolation.",
    },
  },
  create(context) {
    return {
      JSXExpressionContainer(node) {
        if (node.parent?.type === "JSXAttribute") return;
        const name = getMemberName(node.expression);
        if (!name || !UNTRUSTED_PROP_RE.test(name)) return;
        context.report({
          node,
          messageId: "useSafeText",
          data: { name },
        });
      },
    };
  },
};

export default rule;
