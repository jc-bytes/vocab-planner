// Singleton Sparks v2 repository bundle wired to supabaseService + schoolContext.
// Provides a clean entry point for migrating student and teacher screens to sparks.*.

import { supabaseService } from '../supabaseService.js';
import { requireSchoolId } from './schoolScope.js';
import { createSparksV2Repositories } from './v2Repositories.js';

export const sparksV2 = createSparksV2Repositories({
    getClient: async () => {
        await supabaseService.init();
        return supabaseService.getClient();
    },
    getSchoolId: requireSchoolId,
});
