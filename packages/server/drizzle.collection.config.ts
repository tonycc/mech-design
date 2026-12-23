import { defineConfig } from 'drizzle-kit';

export default defineConfig({ dialect: 'postgresql', schema: './src/db/collection-schema.ts', out: './migrations/collection' });
