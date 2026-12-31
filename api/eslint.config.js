const { defineConfig } = require("eslint/config");
const sonarjs = require("eslint-plugin-sonarjs");

module.exports = defineConfig([
  {
    files: ["src/**/*.js", "server.js"],
    languageOptions: { sourceType: "commonjs" },
    plugins: { sonarjs },
    rules: {
      "max-depth": ["error", 3],
      "no-nested-ternary": "error",
      "no-lonely-if": "error",
      "no-else-return": "error",
      "no-await-in-loop": "error",
      "sonarjs/cognitive-complexity": ["error", 15],
      "sonarjs/no-collapsible-if": "error",
      "sonarjs/no-nested-switch": "error",
      "sonarjs/prefer-single-boolean-return": "error",
      "sonarjs/no-redundant-boolean": "error",
      "sonarjs/no-inverted-boolean-check": "error",
      "sonarjs/no-identical-conditions": "error",
      "sonarjs/no-duplicated-branches": "error",
      "sonarjs/no-all-duplicated-branches": "error",
      "sonarjs/no-gratuitous-expressions": "error",
      "sonarjs/no-redundant-jump": "error",
      "sonarjs/no-identical-functions": "error",
    },
  },
  {
    files: ["src/db/migrations/*.js"],
    rules: { "no-await-in-loop": "off" },
  },
]);
