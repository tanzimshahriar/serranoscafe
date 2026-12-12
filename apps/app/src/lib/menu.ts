import { getMenu } from '@serranos/db/menu';
import { getDb } from './db';

/** The published menu for the ordering pages. */
export const loadMenu = () => getMenu(getDb());

/**
 * Menu pages carry no personal data, so the CDN may serve them for a short while. Sold-out
 * changes show within ~20 seconds, and checkout re-checks every item anyway.
 */
export function cacheMenuPage(headers: Headers) {
	headers.set('cache-control', 'public, max-age=0, must-revalidate');
	headers.set('cdn-cache-control', 'public, s-maxage=20, stale-while-revalidate=120');
}
