import { readMeta } from '#lib/server/db.js';
import { scanState } from '#lib/server/scan.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => {
  try {
    readMeta('schema');
  } catch {
    return Response.json({ error: 'Database unavailable' }, { status: 503 });
  }
  return Response.json({ scannedAt: scanState().scannedAt });
};
