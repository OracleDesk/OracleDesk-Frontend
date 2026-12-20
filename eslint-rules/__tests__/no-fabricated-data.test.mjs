import { describe, it } from "vitest";
import { RuleTester } from "eslint";
import noFabricatedDataRule from "../no-fabricated-data.mjs";

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      ecmaFeatures: {
        jsx: true,
      },
      ecmaVersion: 2022,
      sourceType: "module",
    },
  },
});

describe("ESLint Rule: no-fabricated-data (Issue #440)", () => {
  it("flags Math.random and getRandomValues, allows annotated exemptions", () => {
    ruleTester.run("no-fabricated-data", noFabricatedDataRule, {
      valid: [
        {
          code: `// fabricated-data-ok: animation jitter\nconst x = Math.random();`,
        },
        {
          code: `const x = Math.random(); // fabricated-data-ok: unique key`,
        },
        {
          code: `// fabricated-data-ok: uuid generation\nconst b = new Uint8Array(4);\ncrypto.getRandomValues(b);`,
        },
        {
          code: `const x = 1 + 1;`,
        },
      ],
      invalid: [
        {
          code: `const x = Math.random();`,
          errors: [{ messageId: "random" }],
        },
        {
          code: `const y = Math.floor(Math.random() * 10);`,
          errors: [{ messageId: "random" }],
        },
        {
          code: `// fabricated-data-ok:\nconst x = Math.random();`,
          errors: [{ messageId: "random" }],
        },
        {
          code: `const buf = new Uint8Array(4);\ncrypto.getRandomValues(buf);`,
          errors: [{ messageId: "random" }],
        },
        {
          code: `const { getRandomValues } = crypto;`,
          errors: [{ messageId: "random" }],
        },
      ],
    });
  });
});
