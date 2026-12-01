import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { extname } from 'node:path';

// Node strips types natively but does not resolve extensionless or directory
// imports. Core source uses both, so relative imports from TypeScript files
// resolve to a .ts file or a directory index.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('.ts') && specifier.startsWith('.') && !extname(specifier)) {
      for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`]) {
        const file = new URL(candidate, context.parentURL);

        if (existsSync(file)) {
          return nextResolve(file.href, context);
        }
      }
    }

    return nextResolve(specifier, context);
  },
});
