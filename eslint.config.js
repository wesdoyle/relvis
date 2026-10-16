import js from '@eslint/js';
import tseslint from 'typescript-eslint';
export default tseslint.config(
  { ignores: ['**/dist/**', '**/.nuxt/**', '**/.output/**', '**/node_modules/**', 'apps/explorer/e2e-sites/**', 'apps/explorer/test-results/**', 'apps/explorer/playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // Plain Node scripts (.mjs) are not type-checked, so ESLint needs to know Node's globals.
  { files: ['**/*.mjs'], languageOptions: { globals: { process: 'readonly', console: 'readonly', URL: 'readonly' } } },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true, argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
);
