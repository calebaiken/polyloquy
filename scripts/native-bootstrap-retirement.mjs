// Pure readiness and evidence checks for a single disposable bootstrap account.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const check = (v,code) => { if(!v) throw Error(code); };
export function retirementName(runId) {
    check(typeof runId==='string' && uuid.test(runId),'INVALID_BOOTSTRAP_RUN');
    return 'polyloquy-bootstrap-'+runId;
}
export function bootstrapBindingFlags({runId,username,found,detail,claims,ownerId,grant}) {
    const name=retirementName(runId);
    const selected=Array.isArray(found) && found.length===1 ? found[0] : undefined;
    const validId=typeof detail?.id==='string' && uuid.test(detail.id);
    const hasSubject=claims!=null && Object.hasOwn(claims,'sub');
    return {
        runNameMatches:username===name,
        singleNamedLookup:selected?.username===name,
        lookupIdMatches:validId && selected?.id===detail.id,
        detailNameMatches:detail?.username===name,
        enabledHuman:detail?.enabled===true && !detail.serviceAccountClientId,
        distinctOwner:validId && typeof ownerId==='string' && uuid.test(ownerId) && ownerId!==detail.id,
        issuerMatches:claims?.iss==='http://127.0.0.1:18181/realms/master',
        clientMatches:claims?.azp==='admin-cli',
        accessSubjectPresent:hasSubject,
        accessSubjectMatches:validId && hasSubject && claims.sub===detail.id,
        grantSubjectMatches:validId && grant?.subject===detail.id,
        grantSignatureVerified:grant?.signatureVerified===true,
        grantIssuerVerified:grant?.issuerVerified===true,
        grantAudienceVerified:grant?.exactAudience===true,
        grantAuthorizedParty:grant?.authorizedParty===true,
        grantFresh:grant?.fresh===true,
        grantAccessHashVerified:grant?.accessTokenHashVerified===true,
    };
}
export function boundTemporaryId(input) {
    const {accessSubjectPresent,accessSubjectMatches,...required}=bootstrapBindingFlags(input);
    check(Object.values(required).every(value=>value===true) &&
        (!accessSubjectPresent || accessSubjectMatches), 'TEMPORARY_ADMIN_IDENTITY_DIFFERS');
    return input.detail.id;
}
export function checkBootstrapCounts(data,stage) {
    const keys=['masterRealms','masterUsers','temporaryUsers','markedTemporary','adminSessions','masterClientSessions','ownerRealms','owners','ownerOtp','ownerPasswords'];
    check(data && Object.keys(data).length===keys.length && keys.every(k=>Number.isSafeInteger(data[k])&&data[k]>=0),
        'TEMPORARY_ADMIN_COUNTS_INVALID');
    check(data.masterRealms===1 && data.ownerRealms===1 && data.owners===1 && data.ownerOtp===1 && data.ownerPasswords===1,
        'OWNER_BINDING_OR_MFA_CHANGED');
    if(stage==='before') {
        check(data.masterUsers===1 && data.temporaryUsers===1 && data.markedTemporary===1 &&
            data.adminSessions>=1 && data.masterClientSessions>=1,'TEMPORARY_ADMIN_POSITIVE_CONTROL_MISSING');
    } else {
        check(stage==='after' && data.masterUsers===0 && data.temporaryUsers===0 && data.markedTemporary===0 &&
            data.adminSessions===0 && data.masterClientSessions===0,'TEMPORARY_ADMIN_STILL_PRESENT');
    }
    return data;
}
export function checkOwnerLogin(result, before, after) {
    const events=result.events ?? [];
    check(result.code===0 && !result.timedOut && !result.spawnError &&
        JSON.stringify(result.providerTokenStatuses)==='[200]' &&
        events.some(e=>e.event==='driver_validated') && events.some(e=>e.event==='session_admitted') &&
        events.some(e=>e.event==='api_read') && events.at(-1)?.loginEntries===1 && events.at(-1)?.refreshEntries===0 &&
        ['authorizations','passwordPosts','otpPosts','callbackDeliveries'].every(k=>after[k]-before[k]===1),
        'FRESH_OWNER_MFA_UNCONFIRMED');
    return {passwordPosts:1,otpPosts:1,callbackDeliveries:1,providerTokenStatuses:[200],sdkValidated:true,agencyRead:true};
}
