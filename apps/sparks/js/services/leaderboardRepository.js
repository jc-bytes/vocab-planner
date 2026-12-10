import { supabaseService } from '../supabaseService.js';
import { mapScoreRow, parseGrade, sparksSchema } from './supabaseValues.js';

export const leaderboardRepository = {
    async listTop({ grade, gameId, lowerIsBetter = false, limit = 5 }) {
        await supabaseService.init();
        const { data, error } = await sparksSchema(supabaseService.getClient()).rpc('v2_list_arcade_scores_top', {
            p_grade: parseGrade(grade),
            p_game_id: gameId,
            p_lower_is_better: Boolean(lowerIsBetter),
            p_limit: limit
        });
        if (error) throw error;
        return (Array.isArray(data) ? data : []).map(mapScoreRow);
    },
    async listForUser(userId) {
        await supabaseService.init();
        const { data, error } = await sparksSchema(supabaseService.getClient()).rpc('v2_list_user_arcade_scores', {
            p_user_id: userId
        });
        if (error) throw error;
        return (Array.isArray(data) ? data : []).map(mapScoreRow);
    }
};
