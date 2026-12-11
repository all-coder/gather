import { defineConfig } from 'eslint/config'
import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'
import globals from 'globals'
import react from 'eslint-plugin-react'
import hooks from 'eslint-plugin-react-hooks'
import refresh from 'eslint-plugin-react-refresh'

export default defineConfig(
  { ignores: ['**/node_modules/**', 'dist/**', 'out/**', 'coverage/**', 'runtime/**', 'gather-store/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['src/server/**/*.ts', 'data/**/*.ts', 'scripts/*.mjs', '*.config.{ts,mjs}'],
    languageOptions: { globals: globals.node }
  },
  {
    files: ['public/*.js'],
    languageOptions: { globals: globals.browser }
  },
  {
    files: ['src/client/**/*.{ts,tsx}'],
    extends: [react.configs.flat.recommended, react.configs.flat['jsx-runtime']],
    languageOptions: { globals: globals.browser },
    settings: { react: { version: 'detect' } },
    plugins: { 'react-hooks': hooks, 'react-refresh': refresh },
    rules: {
      'react/prop-types': 'off',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': 'warn'
    }
  },
  prettier
)
