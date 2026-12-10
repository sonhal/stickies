import { redirect } from '@sveltejs/kit';
import { movedViewIds } from '$lib/views.config';
import type { PageLoad } from './$types';

/** Renamed config views (e.g. /v/team → /v/project), keeping the query. */
export const load: PageLoad = ({ params, url }) => {
	if (Object.hasOwn(movedViewIds, params.viewId)) redirect(308, `/v/${movedViewIds[params.viewId]}${url.search}`);
};
