# Historical Sparks v1 → v2 Cutover Runbooks

`../migrations/` is the **single source of truth** for all Sparks schema, RLS, view, and RPC definitions.

The four SQL scripts in this folder are historical, one-time production cutover runbooks used during the v1 → v2 transition (copying live v1 rows into `sparks.*`, configuring PostgREST schema grants/cron, and dropping retired legacy `public.*`/`private.*` tables). They are intentionally excluded from `supabase/migrations/` and are kept for operational reference only.
