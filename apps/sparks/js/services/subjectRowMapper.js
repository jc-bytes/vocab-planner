import { toClientTimestamp } from './supabaseValues.js';

export function mapSubjectRow(row) {
    if (!row) return null;
    return {
        id: row.id,
        slug: row.id,
        name: row.name || '',
        color: row.color || '#2563eb',
        sortOrder: Number(row.sort_order) || 0,
        active: !row.archived,
        createdAt: toClientTimestamp(row.created_at),
        updatedAt: toClientTimestamp(row.updated_at)
    };
}
