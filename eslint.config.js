import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'docs/**',
      'db/**',
      '.claude/**',
      'apps/host-agent/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Script da tela, que roda no Chromium do quiosque.
    files: ['apps/web/public/js/**/*.js', 'apps/gestao/public/js/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: Object.fromEntries(
        [
          'window',
          'document',
          'location',
          'fetch',
          'EventSource',
          'setInterval',
          'setTimeout',
          'Event',
          'console',
          'localStorage',
          'confirm',
          'alert',
          'Blob',
          'URL',
          'FileReader',
          'TextDecoder',
          'clearTimeout',
          'navigator',
          'getComputedStyle',
        ].map((g) => [g, 'readonly']),
      ),
    },
  },
  {
    // Scripts do deploy, rodados com node puro no equipamento.
    files: ['deploy/**/*.js'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { module: 'writable', require: 'readonly' },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
);
