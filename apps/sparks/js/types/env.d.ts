/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

interface SparksSupabaseConfig {
    url: string;
    publishableKey: string;
}

interface SparksError extends Error {
    code?: string;
    status?: number;
    statusCode?: number;
    field?: string;
    currentProgress?: unknown;
}

interface SparksSupabaseService {
    client: any;
    currentUser: any;
    currentSession: any;
    initPromise: Promise<any> | null;
    initialized: boolean;
    authIdentityGeneration?: number;
    init(): Promise<SparksSupabaseService>;
    getClient(): any;
    getCurrentUser(): any;
    [key: string]: any;
}

interface Window {
    SUPABASE_CONFIG?: SparksSupabaseConfig;
    lucide?: {
        createIcons?: (options?: { root?: ParentNode }) => void;
    };
}
