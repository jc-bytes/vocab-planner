import test from 'node:test';
import assert from 'node:assert/strict';
import { findLocalAuditAuthUser } from '../scripts/lib/local-audit-auth-user.mjs';
const fixture={email:'audit.student@example.invalid',metadata:{first_name:'Audit',last_name:'Student'}};
const target={id:'fixed-id',email:'AUDIT.STUDENT@example.invalid',app_metadata:{provider:'email'},user_metadata:fixture.metadata};
const full=Array.from({length:50},(_,i)=>({id:'other-'+i,email:'other-'+i+'@example.invalid'}));
function fake(pages, resolved=target, individualError=null) {
    const requested=[], lookedUp=[];
    return {requested,lookedUp,listUsers:async({page,perPage})=>{assert.equal(perPage,50);requested.push(page);return pages[page-1];},
        getUserById:async id=>{lookedUp.push(id);return {data:{user:resolved},error:individualError};}};
}
test('finds a fixture beyond the first page and confirms its Auth ID',async()=>{
    const auth=fake([{data:{users:full,nextPage:2}},{data:{users:[target],nextPage:null}}]);
    assert.equal((await findLocalAuditAuthUser(auth,fixture)).id,target.id);assert.deepEqual(auth.requested,[1,2]);assert.deepEqual(auth.lookedUp,[target.id]);
});
test('without Link a full page is followed until absence is established',async()=>{
    const auth=fake([{data:{users:full}},{data:{users:[]}}]);assert.equal(await findLocalAuditAuthUser(auth,fixture),null);assert.deepEqual(auth.requested,[1,2]);
});
test('reuses a renamed fixture because its display name is not its Auth identity',async()=>{
    const renamed={...target,user_metadata:{first_name:'New',last_name:'Name'}};
    const auth=fake([{data:{users:[renamed]}}],renamed);assert.equal((await findLocalAuditAuthUser(auth,fixture)).id,target.id);
});
test('refuses an anonymous or wrong-provider account even if its email matches',async()=>{
    for(const change of [{app_metadata:{provider:'oauth'}},{is_anonymous:true}]) {
        const auth=fake([{data:{users:[{...target,...change}]}}]);await assert.rejects(findLocalAuditAuthUser(auth,fixture),/expected local audit identity/);assert.deepEqual(auth.lookedUp,[]);
    }
});
test('a different returned Auth ID or email and a failed identity lookup do not fall back to creating a user',async()=>{
    for(const change of [{id:'changed'},{email:'another@example.invalid'}]){
        const auth=fake([{data:{users:[target]}}],{...target,...change});await assert.rejects(findLocalAuditAuthUser(auth,fixture),/expected local audit identity/);
    }
    const failed=fake([{data:{users:[target]}}],null,new Error('lookup failed'));await assert.rejects(findLocalAuditAuthUser(failed,fixture),/lookup failed/);
});
test('fails closed if the listing errors, repeats a full page, or skips a page',async()=>{
    for(const pages of [[{error:new Error('list failed')}],[{data:{users:full}},{data:{users:full}}],[{data:{users:full,nextPage:3}}]]) {
        await assert.rejects(findLocalAuditAuthUser(fake(pages),fixture),/list failed|pagination did not advance/);
    }
});
