/** Words that are product, asset or key names and are never translated. */
const UNTRANSLATED_TEXT = /^(?:OracleDesk|USDC|XLM|⌘K)$/;
const KEYS = new Set(["message", "title", "label", "description"]);

const words = (s) => /[A-Za-z]{2,}/.test(s) && !UNTRANSLATED_TEXT.test(s.trim());

/** Flags string or template literals with words in object properties named message/title/label/description. */
export default {
  meta: { type: "problem", schema: [] },
  create(context) {
    return {
      Property(node) {
        if (node.key.type !== "Identifier" || !KEYS.has(node.key.name)) return;
        const v = node.value;
        if (
          (v.type === "Literal" && typeof v.value === "string" && words(v.value)) ||
          (v.type === "TemplateLiteral" && v.quasis.some((q) => words(q.value.raw)))
        ) {
          context.report({
            node: v,
            message: "Use t() for user-facing messages in migrated files (docs/i18n.md).",
          });
        }
      },
    };
  },
};
