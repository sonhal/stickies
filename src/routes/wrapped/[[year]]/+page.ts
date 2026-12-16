import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/**
 * /wrapped (an easter egg: nothing links here) shows the team's year in review; /wrapped/2025 an
 * earlier year. In January, /wrapped still means the year that just ended.
 */
export const load: PageLoad = ({ params }) => {
	const now = new Date();
	const current = now.getFullYear();
	if (!params.year) return { year: now.getMonth() === 0 ? current - 1 : current };
	const year = /^\d{4}$/.test(params.year) ? Number(params.year) : NaN;
	if (!(year >= 2000 && year <= current)) error(404, 'Not found');
	return { year };
};
