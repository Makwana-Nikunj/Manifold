const BACKEND_URL = process.env['PUBLIC_ORIGIN'] || 'http://localhost:3000';

export const keepAlive = () => {
  if (process.env['NODE_ENV'] !== 'production') {
    console.log('Keep-alive disabled in development');
    return;
  }

  const pingInterval = 14 * 60 * 1000; // 14 minutes

  setInterval(async () => {
    try {
      const response = await fetch(`${BACKEND_URL}/api/v1/health`);
      if (response.ok) {
        console.log(`[Keep-Alive] Ping successful at ${new Date().toISOString()}`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[Keep-Alive] Ping failed: ${msg}`);
    }
  }, pingInterval);

  console.log('[Keep-Alive] Service started - pinging every 14 minutes');
};

export default keepAlive;

// If executed directly (e.g. via npm run keep-alive)
if (process.argv[1]?.endsWith('keep-alive.ts') || process.argv[1]?.endsWith('keep-alive.js')) {
  keepAlive();
}
