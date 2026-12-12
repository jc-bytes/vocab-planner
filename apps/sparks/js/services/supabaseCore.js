import { isSupabaseConfigured } from '../../config/supabase-config.js';
import { normalizeUser } from './supabaseValues.js';

/**
 * @param {Record<string, any>} service
 * @returns {SparksSupabaseService}
 */
export function installSupabaseCoreMethods(service) {
    /** @type {ThisType<SparksSupabaseService> & Record<string, any>} */
    const methods = {
        async init() {
            if (this.initPromise) return this.initPromise;
            if (this.client && this.initialized) return this;

            if (!isSupabaseConfigured()) {
                throw new Error(
                    'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY, or provide window.SUPABASE_CONFIG.'
                );
            }

            this.initPromise = (async () => {
                let client = this.client;
                if (!client) {
                    const { createSupabaseClient } = await import('./supabaseClient.js');
                    client = createSupabaseClient();
                }
                this.client = client;
                const { data, error } = await client.auth.getSession();
                if (error) throw error;
                this.currentSession = data.session || null;
                this.currentUser = normalizeUser(this.currentSession?.user || null);
                this.initialized = true;
                return this;
            })()
                .catch(error => {
                    this.client = null;
                    this.currentSession = null;
                    this.currentUser = null;
                    this.initialized = false;
                    throw error;
                })
                .finally(() => {
                    this.initPromise = null;
                });

            return this.initPromise;
        },

        getClient() {
            if (!this.client) {
                throw new Error('Supabase client has not been initialized.');
            }
            return this.client;
        },

        getCurrentUser() {
            return this.currentUser;
        }
    };
    return /** @type {SparksSupabaseService} */ (Object.assign(service, methods));
}

export const supabaseService = installSupabaseCoreMethods({
    client: null,
    currentUser: null,
    currentSession: null,
    initPromise: null,
    initialized: false
});
