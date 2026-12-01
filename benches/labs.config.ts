import { defineConfig } from '@pmndrs/labs';

export default defineConfig({
  benchDir: '.',
  benchMatch: '**/*.bench.ts',
  nodeFlags: ['--import', new URL('./resolve-ts.mts', import.meta.url).href],
});
