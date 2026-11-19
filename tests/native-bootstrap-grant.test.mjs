import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {SignJWT,generateKeyPair,exportJWK} from 'jose';
import {verifyBootstrapGrant,bootstrapIssuer} from '../scripts/native-bootstrap-grant.mjs';

test('a trusted, fresh, single-client signed identity binds the exact accepted access-token bytes',async()=>{
    const {publicKey,privateKey}=await generateKeyPair('RS256');
    const foreign=await generateKeyPair('RS256');
    const key={...await exportJWK(publicKey),kid:'test-key',alg:'RS256',use:'sig'};
    const jwks={keys:[key]};
    const accessToken='eyJ0eXAiOiJKV1QifQ.eyJ0ZXN0Ijp0cnVlfQ.fixture';
    const atHash=createHash('sha256').update(accessToken).digest().subarray(0,16).toString('base64url');
    const now=Math.floor(Date.now()/1000);
    const raw={iss:bootstrapIssuer,aud:'admin-cli',azp:'admin-cli',iat:now,exp:now+180,sub:randomUUID(),at_hash:atHash};
    const sign=(claims=raw,signer=privateKey,kid='test-key')=>new SignJWT(claims).setProtectedHeader({alg:'RS256',kid}).sign(signer);
    const idToken=await sign();
    const proof=await verifyBootstrapGrant({idToken,accessToken,jwks});
    assert.equal(proof.subject,raw.sub);
    assert.equal(proof.accessTokenHashVerified,true);
    const attempt=async (claims)=>verifyBootstrapGrant({idToken:await sign(claims),accessToken,jwks});
    for(const delta of [{iss:bootstrapIssuer+'x'},{aud:'unrelated'},{aud:['admin-cli','another']},{azp:'another'},
        {iat:now+30},{iat:now-200},{exp:now-10},{exp:now},{iat:'1'},{sub:null},{sub:'invalid'},
        {at_hash:atHash+'x'},{at_hash:'_'.repeat(22)},{at_hash:undefined},{azp:undefined}]) {
        await assert.rejects(()=>attempt({...raw,...delta}));
    }
    await assert.rejects(()=>verifyBootstrapGrant({idToken,accessToken:accessToken+'x',jwks}));
    await assert.rejects(()=>verifyBootstrapGrant({idToken,accessToken,jwks:{keys:[]}}));
    await assert.rejects(async()=>verifyBootstrapGrant({idToken:await sign(raw,foreign.privateKey),accessToken,jwks}));
    await assert.rejects(async()=>verifyBootstrapGrant({idToken:await sign(raw,privateKey,'untrusted'),accessToken,jwks}));
    await assert.rejects(()=>verifyBootstrapGrant({idToken:'e30.e30.',accessToken,jwks}));
    await assert.rejects(()=>verifyBootstrapGrant({idToken:null,accessToken,jwks}));
});
