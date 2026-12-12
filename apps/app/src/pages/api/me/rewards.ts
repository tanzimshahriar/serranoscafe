/** The signed-in customer's points and rewards, for the cart. Never cached (see middleware). */
import type { APIRoute } from 'astro';
import { rewardsSummary } from '../../../lib/rewards';

export const GET: APIRoute = async ({ locals }) =>
	new Response(JSON.stringify(await rewardsSummary(locals.user)), {
		headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
	});
