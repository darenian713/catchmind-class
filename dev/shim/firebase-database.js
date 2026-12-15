export * from '/__local/firebase-database.js';
import { getDatabase as g, connectDatabaseEmulator } from '/__local/firebase-database.js';
export function getDatabase(app) { const d = g(app); if (!d.__emu) { try { connectDatabaseEmulator(d, '127.0.0.1', 9000); } catch (e) {} d.__emu = 1; } return d; }
