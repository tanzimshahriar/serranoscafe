import type { APIRoute } from 'astro';
import { auth } from '../../../lib/auth';

/** Better Auth's own endpoints (session refresh, and any client SDK use). Pages call it server-side instead. */
export const ALL: APIRoute = ({ request }) => auth.handler(request);
