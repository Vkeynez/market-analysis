// Reads the private settings in .env, if that file is there. It is imported
// first, so that every other file sees them. Git ignores .env.
import { fileURLToPath } from 'node:url';

try { process.loadEnvFile?.(fileURLToPath(new URL('../.env', import.meta.url))); }
catch (e) { if (e.code !== 'ENOENT') console.error('.env could not be read:', e.message); }
