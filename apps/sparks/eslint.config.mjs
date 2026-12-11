import js from '@eslint/js';
import globals from 'globals';

export default [
    {
        ignores: [
            'node_modules/**',
            'dist-desktop/**',
            'src-tauri/**',
            'js/games/**',
            'view-models/**',
            'view-results/**',
            'prototypes/**'
        ]
    },
    {
        files: ['js/**/*.js', 'config/**/*.js'],
        ...js.configs.recommended,
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.browser,
                ...globals.serviceworker,
                __APP_VERSION__: 'readonly'
            }
        },
        rules: {
            ...js.configs.recommended.rules,
            'no-unused-vars': ['warn', {
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                caughtErrorsIgnorePattern: '^_',
                ignoreRestSiblings: true
            }],
            'no-empty': ['error', { allowEmptyCatch: true }],
            'no-constant-condition': ['error', { checkLoops: 'allExceptWhileTrue' }]
        }
    },
    {
        files: ['scripts/**/*.mjs', 'tests/**/*.mjs', 'vite.config.mjs'],
        ...js.configs.recommended,
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.node,
                ...globals.browser
            }
        },
        rules: {
            ...js.configs.recommended.rules,
            'no-unused-vars': ['warn', {
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                caughtErrorsIgnorePattern: '^_',
                ignoreRestSiblings: true
            }],
            'no-empty': ['error', { allowEmptyCatch: true }]
        }
    }
];
