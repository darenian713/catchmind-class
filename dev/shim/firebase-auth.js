export * from '/__local/firebase-auth.js';
import { getAuth as g, connectAuthEmulator } from '/__local/firebase-auth.js';
export function getAuth(app) { const a = g(app); if (!a.__emu) { connectAuthEmulator(a, 'http://127.0.0.1:9099', { disableWarnings: true }); a.__emu = 1; } return a; }
