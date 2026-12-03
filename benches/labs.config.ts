import { defineConfig } from '@pmndrs/labs';

export default defineConfig({
  benchDir: '.',
  benchMatch: '**/*.bench.ts',
  // Natives syntax lets `labs inspect` report what V8 optimized and inlined.
  nodeFlags: [
    '--allow-natives-syntax',
    '--import',
    new URL('./resolve-ts.mts', import.meta.url).href,
  ],
});
