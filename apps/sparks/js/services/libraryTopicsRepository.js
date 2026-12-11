import { supabaseService } from '../supabaseService.js';
import { schoolContext } from './schoolContext.js';
import { requireSchoolId } from './schoolScope.js';
import { readCollection } from './readCollection.js';
import { runOwnedMutation, serviceMutationIdentity } from './ownedMutation.js';
import { requestWithTimeout } from './requestReliability.js';
import { sparksSchema } from './supabaseValues.js';
import { LIBRARY_TOPIC_VIEW_COLUMNS } from './viewColumns.js';

export async function loadLibraryTopics() {
    if (!schoolContext.getSchoolId()) return { records: [], available: false };
    const schoolId = requireSchoolId();
    try {
        const records = await requestWithTimeout(signal => readCollection(async () => {
            await supabaseService.init();
            return supabaseService.getClient();
        }, (client, count) => sparksSchema(client).from('v_library_material_topics').select(LIBRARY_TOPIC_VIEW_COLUMNS, count).eq('school_id', schoolId), { order: [['id']], signal }),
        { timeoutMs: 5000, label: 'Loading Library topics' });
        return { records, available: true };
    } catch (error) {
        return { records: [], available: false, error };
    }
}

export function saveLibraryTopics({ kind, materialId, topics, revision = 0 }, options = {}) {
    const schoolId = requireSchoolId();
    return runOwnedMutation(async () => {
        await supabaseService.init();
        return supabaseService.getClient();
    }, client => sparksSchema(client).rpc('v2_save_library_topics', {
        p_school_id: schoolId, p_kind: kind, p_material_id: materialId, p_topics: [...topics], p_expected_revision: revision
    }), { getIdentity: () => serviceMutationIdentity(supabaseService), context: schoolContext, ...options });
}
