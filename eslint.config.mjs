// Lint rules from CONVENTIONS.md: no `any`; no $queryRawUnsafe/$executeRawUnsafe (provisioning DDL uses its own
// guarded driver connection in mysql-admin.ts); every explicit bypass names its reason (D41).
import tseslint from 'typescript-eslint';

const REASON = 'must be called with a literal reason string (D41)';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'src/generated/**', 'test/generated/**', 'coverage/**', 'scripts/*.js', 'docker/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': 'allow-with-description' }],
      'no-restricted-properties': ['error',
        { property: '$queryRawUnsafe', message: 'Use $queryRaw tagged templates (CONVENTIONS: raw SQL).' },
        { property: '$executeRawUnsafe', message: 'Use $executeRaw tagged templates (CONVENTIONS: raw SQL).' },
      ],
      'no-restricted-syntax': ['error',
        { selector: "CallExpression[callee.property.name='crossTenant'][arguments.0.type!='Literal'][arguments.0.type!='TemplateLiteral']", message: `PlatformAccess.crossTenant ${REASON}` },
        { selector: "CallExpression[callee.property.name='system'][arguments.length<2]", message: `ScopeService.system ${REASON}` },
        { selector: "CallExpression[callee.property.name='system'][arguments.1.type!='Literal'][arguments.1.type!='TemplateLiteral']", message: `ScopeService.system ${REASON}` },
      ],
    },
  },
  {
    files: ['**/*.spec.ts', 'test/**/*.ts'],
    rules: { 'no-restricted-syntax': 'off', '@typescript-eslint/no-require-imports': 'off' },
  },
);
