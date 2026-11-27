// Bundles the service into dist/ so the runtime image ships compiled output only, never TypeScript source.
import { cp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

await build({
  entryPoints: { main: 'src/main.ts', migrate: 'src/migrate.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  minify: true,
  // pg's optional native binding is never used.
  external: ['pg-native'],
  alias: { '@': './src' },
  // CommonJS dependencies inside the ESM bundle still expect require, __filename and __dirname.
  banner: {
    js: [
      "import { createRequire as __cr } from 'node:module';",
      "import { fileURLToPath as __fu } from 'node:url';",
      "import { dirname as __dn } from 'node:path';",
      'const require = __cr(import.meta.url);',
      'const __filename = __fu(import.meta.url);',
      'const __dirname = __dn(__filename);',
    ].join(' '),
  },
  logLevel: 'info',
});

// Swagger UI serves its own static assets from disk; ship them next to the bundle.
const require = createRequire(import.meta.url);
const swaggerUiDir = dirname(require.resolve('@fastify/swagger-ui/package.json'));
await cp(join(swaggerUiDir, 'static'), 'dist/static', { recursive: true });
