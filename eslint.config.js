// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      'otp/**',
      'db/**/*.sql',
      'test-results/**',
      'playwright-report/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      // CLAUDE.md: no `any` without a comment explaining why; disable the rule inline with a reason.
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  prettier,
);
