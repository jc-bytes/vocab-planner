import { supabaseService } from '../supabaseService.js';
import { schoolContext } from './schoolContext.js';
import { requireSchoolId } from './schoolScope.js';
import { readCollection } from './readCollection.js';
import { requestWithTimeout } from './requestReliability.js';
import { runOwnedMutation, serviceMutationIdentity } from './ownedMutation.js';
import { sparksSchema } from './supabaseValues.js';

export const quizDraftsRepository = {
    list() {
        const schoolId = requireSchoolId();
        const ownerId = serviceMutationIdentity(supabaseService).userId;
        if (!ownerId) throw new Error('Sign in to load your quizzes.');
        return requestWithTimeout(signal => readCollection(async () => {
            await supabaseService.init();
            return supabaseService.getClient();
        }, (client, count) => sparksSchema(client).from('teacher_quiz_drafts').select('quiz_id,draft,revision', count)
            .eq('school_id', schoolId).eq('owner_id', ownerId), { order: [['quiz_id']], signal }),
        { timeoutMs: 5000, label: 'Loading saved quizzes' });
    },
    save(draft, revision, options = {}) {
        const schoolId = requireSchoolId();
        return runOwnedMutation(async () => {
            await supabaseService.init();
            return supabaseService.getClient();
        }, client => sparksSchema(client).rpc('v2_save_teacher_quiz_draft', {
            p_school_id: schoolId, p_quiz_id: draft.quizId, p_draft: draft, p_expected_revision: revision
        }), { getIdentity: () => serviceMutationIdentity(supabaseService), context: schoolContext, ...options });
    }
};
