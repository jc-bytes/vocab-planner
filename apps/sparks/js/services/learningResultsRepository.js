import {supabaseService} from '../supabaseService.js';
import {newSecureId,rpcArguments,fail,byteLength,LIMITS} from '../learningResults/contract.js';
import {sparksSchema} from './supabaseValues.js';
const MUTATIONS=Object.freeze({readingDraft:'v2_learning_reading_draft',finishReading:'v2_learning_finish_reading',prepare:'v2_learning_prepare',claim:'v2_learning_claim',checkpoint:'v2_learning_checkpoint',submit:'v2_learning_submit',writing:'v2_learning_writing',settings:'v2_learning_save_settings',target:'v2_learning_save_target'});
export function createLearningResultsRepository({service=supabaseService}={}) {
    async function clientFor(owner){await service.init();const client=service.getClient();const {data,error}=await client.auth.getUser();if(error)throw error;if(!owner||data.user?.id!==owner)fail('OWNER_CHANGED');return client;}
    return {
        /** @param {string} kind @param {Record<string, any>} args @param {string} owner @param {{ signal?: AbortSignal }} [options] */
        async mutate(kind,args,owner,{signal=undefined}={}){const name=MUTATIONS[kind];if(!name)fail('UNKNOWN_OPERATION');if(args.p_expected_user_id && args.p_expected_user_id!==owner)fail('OWNER_CHANGED');
            const client=await clientFor(owner);signal?.throwIfAborted();const bound={...args,p_expected_user_id:owner};if(byteLength(bound)>LIMITS.request)fail('EVIDENCE_LIMIT');
            let request=sparksSchema(client).rpc(name,bound);if(signal)request=request.abortSignal(signal);const {data,error}=await request;if(error)throw error;await clientFor(owner);return data;},
        async operation(kind,payload,owner,options={}){return this.mutate(kind,rpcArguments(options.operationId||newSecureId(),payload,LIMITS.request,owner),owner,options);},
        /** @param {string} attemptId @param {string} owner @param {{ signal?: AbortSignal }} [options] */
        async readReadingDraft(attemptId,owner,{signal=undefined}={}){
            const client=await clientFor(owner);signal?.throwIfAborted();
            let request=sparksSchema(client).rpc('v2_learning_read_reading_draft',{p_expected_user_id:owner,p_attempt_id:attemptId});
            if(signal)request=request.abortSignal(signal);
            const {data,error}=await request;if(error)throw error;await clientFor(owner);return data;
        },
        /** @param {any} payload @param {string} owner @param {{ signal?: AbortSignal, teacher?: boolean }} [options] */
        async read(payload,owner,{signal=undefined,teacher=false}={}){const client=await clientFor(owner);signal?.throwIfAborted();let request=sparksSchema(client).rpc(teacher?'v2_learning_get_teacher_results':'v2_learning_get_student_result',{p_expected_user_id:owner,p_payload:JSON.stringify(payload)});if(signal)request=request.abortSignal(signal);const {data,error}=await request;if(error)throw error;await clientFor(owner);return data;}
    };
}
export const learningResultsRepository=createLearningResultsRepository();
