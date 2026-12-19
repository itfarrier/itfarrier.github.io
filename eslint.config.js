const eslint = require('@eslint/js');
const perfectionist = require('eslint-plugin-perfectionist');
const eslintPluginPrettierRecommended = require('eslint-plugin-prettier/recommended');
const globals = require('globals');
const jsoncParser = require('jsonc-eslint-parser');

module.exports = [
  { ignores: ['layouts/**', 'public/**', 'resources/**'] },
  eslint.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    ignores: ['**/*.config.js'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.builtin },
    },
    name: 'JavaScript',
  },
  {
    files: ['**/*.config.js'],
    languageOptions: {
      globals: { ...globals.builtin, ...globals.node },
    },
    name: 'JavaScript configs',
  },
  {
    files: ['**/*.json'],
    languageOptions: { parser: jsoncParser },
    name: 'JSON',
  },
  perfectionist.configs['recommended-natural'],
  eslintPluginPrettierRecommended,
];
