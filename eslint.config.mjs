import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/data/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/pos/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['packages/shared/src/**/*.ts'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    files: ['packages/pos/public/sw.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: [
      'packages/hub/src/**/*.ts',
      'packages/hub/tools/**/*.mjs',
      '.claude/hooks/**/*.mjs',
      '*.config.{js,mjs,ts}',
    ],
    languageOptions: { globals: globals.node },
  },
  prettier,
);
