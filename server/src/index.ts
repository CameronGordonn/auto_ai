// Starts the island's server (assembled in app.ts) after checking that it is safe to run.
import 'dotenv/config';
import { createApp } from './app.js';
import { envNumber, settingsProblems } from './settings.js';

// In production the keeper's desk is on the public internet: require a strong admin token.
if (process.env.NODE_ENV === 'production' && (process.env.ADMIN_TOKEN ?? '').length < 24) {
  console.error('[server] refusing to start: NODE_ENV=production needs ADMIN_TOKEN of at least 24 characters (try: openssl rand -hex 32)');
  process.exit(1);
}
// A mistyped number (DAILY_CAP_USD=3usd) would otherwise become NaN and quietly switch off the limit it sets.
const problems = settingsProblems(process.env);
if (problems.length) {
  console.error(
    `[server] refusing to start: ${problems.length === 1 ? 'a setting is' : 'some settings are'} invalid (fix or remove them in .env):\n  ${problems.join('\n  ')}`,
  );
  process.exit(1);
}

const app = createApp(process.env);
void app.start(envNumber(process.env, 'PORT', 8787));

const shutdown = () => {
  setTimeout(() => process.exit(0), 5_000).unref(); // the world is saved first; don't wait forever on connections
  void app.stop().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
