import { createFakeUpstreamServer } from './server.js';

export * from './server.js';

// If run directly: tsx src/index.ts
if (process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js')) {
  const port = parseInt(process.env['PORT'] ?? '4010', 10);
  createFakeUpstreamServer(port)
    .then(({ url }) => {
      process.stdout.write(`Fake upstream server running at ${url}\n`);
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Failed to start fake upstream: ${msg}\n`);
      process.exit(1);
    });
}
