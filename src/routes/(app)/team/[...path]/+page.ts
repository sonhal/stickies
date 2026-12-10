import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** Project pages were /team/<path> before the app called them projects: keep old links working. */
export const load: PageLoad = ({ params, url }) => {
	redirect(308, `/project/${params.path}${url.search}`);
};
