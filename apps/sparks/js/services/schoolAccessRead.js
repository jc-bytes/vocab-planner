import { readSectionQuery } from './sectionRead.js';
import { supabaseService } from './supabaseCore.js';
import { sparksSchema } from './supabaseValues.js';

/**
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function readMySchoolAccess({ signal = undefined } = {}) {
    await supabaseService.init();
    if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    const query = sparksSchema(supabaseService.getClient()).rpc('v2_my_school_access', {});
    const { data, error, status } = await readSectionQuery(query, { signal });
    if (error) {
        if (status && !error.status) error.status = status;
        throw error;
    }
    return data;
}
