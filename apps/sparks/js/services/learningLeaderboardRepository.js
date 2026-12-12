import {supabaseService} from '../supabaseService.js';
import {fail} from '../learningResults/contract.js';
import {sparksSchema} from './supabaseValues.js';
export const learningLeaderboardRepository={
    async read({taskId,cursor=null,boardRevision=null,orderingDigest=null,signal=undefined},owner){
        await supabaseService.init();const client=supabaseService.getClient();const {data:auth,error:authError}=await client.auth.getUser();if(authError)throw authError;if(auth.user?.id!==owner)fail('OWNER_CHANGED');
        let query=sparksSchema(client).rpc('v2_learning_get_leaderboard',{p_expected_user_id:owner,p_payload:JSON.stringify({taskId,cursor,boardRevision,orderingDigest})});if(signal)query=query.abortSignal(signal);
        const {data,error}=await query;if(error)throw error;const {data:current}=await client.auth.getUser();if(current.user?.id!==owner)fail('OWNER_CHANGED');return data;
    }
};
