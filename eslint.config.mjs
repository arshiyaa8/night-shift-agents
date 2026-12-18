import sonarjs from "eslint-plugin-sonarjs";

export default [
  {
    files: ["**/*.mjs"],
    plugins: { sonarjs },
    rules: {
      ...sonarjs.configs.recommended.rules,
      "no-unused-vars": "error",
    },
  },
];
