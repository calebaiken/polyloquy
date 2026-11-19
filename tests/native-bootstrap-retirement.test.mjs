import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {bootstrapBindingFlags,boundTemporaryId,checkBootstrapCounts,checkOwnerLogin,retirementName} from '../scripts/native-bootstrap-retirement.mjs';
const signedGrant = subject => ({subject,signatureVerified:true,exactAudience:true,authorizedParty:true,
    issuerVerified:true,fresh:true,accessTokenHashVerified:true});
test('only the fresh named master account matching the accepted admin subject is eligible',()=>{
    const runId=randomUUID(),name=retirementName(runId),id=randomUUID(),ownerId=randomUUID();
    const detail={id,username:name,enabled:true};
    const input={runId,username:name,found:[detail],detail,ownerId,grant:signedGrant(id),claims:{sub:id,azp:'admin-cli',iss:'http://127.0.0.1:18181/realms/master'}};
    assert.equal(boundTemporaryId(input),id);
    for(const override of [{username:'polyloquy-local-test'},{ownerId:id},{detail:{...detail,serviceAccountClientId:id}},
        {found:[detail,detail]},{claims:{...input.claims,sub:ownerId}},{runId:randomUUID()},{detail:{...detail,enabled:false}},
        {grant:undefined},{grant:{}},{grant:signedGrant(ownerId)},
        {grant:{...input.grant,issuerVerified:false}},{grant:{...input.grant,accessTokenHashVerified:false}},
        {grant:{...input.grant,signatureVerified:'true'}},{claims:{...input.claims,sub:null}},
        {claims:{...input.claims,iss:'https://example.invalid'}},{claims:{...input.claims,azp:'unrelated'}}])
        assert.throws(()=>boundTemporaryId({...input,...override}));
});
test('the provider binds a lightweight bearer to the exact same temporary subject',()=>{
    const runId=randomUUID(),id=randomUUID(),username=retirementName(runId),ownerId=randomUUID();
    const detail={id,username,enabled:true};
    const input={runId,username,found:[detail],detail,ownerId,grant:signedGrant(id),claims:{azp:'admin-cli',iss:'http://127.0.0.1:18181/realms/master'}};
    const flags=bootstrapBindingFlags(input);
    assert.deepEqual(Object.entries(flags).filter(([,ok])=>!ok).map(([key])=>key),['accessSubjectPresent','accessSubjectMatches']);
    assert.ok(Object.values(flags).every(v=>typeof v==='boolean'));
    assert.equal(boundTemporaryId(input),id);
    for(const subject of [undefined,null,ownerId,'']) assert.throws(()=>boundTemporaryId({...input,grant:signedGrant(subject)}));
    assert.throws(()=>boundTemporaryId({...input,claims:{...input.claims,sub:ownerId}}));
});
test('positive account/session controls and intact owner factors are mandatory',()=>{
    const count={masterRealms:1,masterUsers:1,temporaryUsers:1,markedTemporary:1,adminSessions:2,
        masterClientSessions:2,ownerRealms:1,owners:1,ownerOtp:1,ownerPasswords:1};
    assert.deepEqual(checkBootstrapCounts(count,'before'),count);
    for(const k of ['adminSessions','masterClientSessions','markedTemporary','ownerOtp','owners'])
        assert.throws(()=>checkBootstrapCounts({...count,[k]:0},'before'));
    const gone={...count,temporaryUsers:0,masterUsers:0,markedTemporary:0,adminSessions:0,masterClientSessions:0};
    assert.deepEqual(checkBootstrapCounts(gone,'after'),gone);
    for(const k of ['masterUsers','adminSessions','masterClientSessions']) assert.throws(()=>checkBootstrapCounts({...gone,[k]:1},'after'));
});
test('both fresh sign-ins require password, OTP, validated SDK and an admitted agency read',()=>{
    const before={authorizations:0,passwordPosts:0,otpPosts:0,callbackDeliveries:0};
    const after=Object.fromEntries(Object.keys(before).map(k=>[k,1]));
    const result={code:0,providerTokenStatuses:[200],events:['driver_validated','session_admitted','api_read','end'].map(event=>({event,loginEntries:1,refreshEntries:0}))};
    assert.equal(checkOwnerLogin(result,before,after).agencyRead,true);
    assert.throws(()=>checkOwnerLogin(result,before,{...after,otpPosts:0}));
    assert.throws(()=>checkOwnerLogin({...result,providerTokenStatuses:[200,200]},before,after));
    assert.throws(()=>checkOwnerLogin({...result,events:result.events.filter(e=>e.event!=='api_read')},before,after));
});
