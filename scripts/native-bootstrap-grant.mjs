// Validate a fresh master-realm ID token and its OIDC hash of this exact access token.
import {createHash, timingSafeEqual} from 'node:crypto';
import {createLocalJWKSet, jwtVerify} from 'jose';

export const bootstrapIssuer = 'http://127.0.0.1:18181/realms/master';
const client = 'admin-cli';
const requireProof = (ok, code) => { if (!ok) throw Error(code); };

export async function verifyBootstrapGrant({idToken, accessToken, jwks}) {
    requireProof(typeof idToken==='string' && idToken.length<=16384 && typeof accessToken==='string' &&
        accessToken.length<=16384 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(accessToken),
        'BOOTSTRAP_GRANT_SHAPE');
    requireProof(Array.isArray(jwks?.keys) && jwks.keys.length>0 && jwks.keys.length<=32, 'BOOTSTRAP_PROVIDER_JWKS');
    let signed;
    try {
        signed=await jwtVerify(idToken, createLocalJWKSet(jwks), {
            issuer:bootstrapIssuer, audience:client, algorithms:['RS256'], maxTokenAge:120,
            requiredClaims:['iat','exp','azp','sub','at_hash']
        });
    } catch { throw Error('BOOTSTRAP_ID_TOKEN_SIGNATURE_OR_CLAIMS'); }
    const {payload,protectedHeader}=signed;
    requireProof(typeof protectedHeader.kid==='string' && protectedHeader.kid.length>0 &&
        protectedHeader.kid.length<=128 && protectedHeader.alg==='RS256', 'BOOTSTRAP_ID_TOKEN_KEY');
    requireProof(payload.azp===client && (payload.aud===client ||
        (Array.isArray(payload.aud) && payload.aud.length===1 && payload.aud[0]===client)), 'BOOTSTRAP_ID_TOKEN_CLIENT');
    const now=Math.floor(Date.now()/1000);
    requireProof(Number.isSafeInteger(payload.iat) && Number.isSafeInteger(payload.exp) &&
        payload.iat<=now && payload.iat>=now-120 && payload.exp>now && payload.exp>payload.iat, 'BOOTSTRAP_ID_TOKEN_TIME');
    requireProof(typeof payload.sub==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(payload.sub),
        'BOOTSTRAP_ID_TOKEN_SUBJECT');
    const expected=createHash('sha256').update(accessToken,'ascii').digest().subarray(0,16).toString('base64url');
    requireProof(typeof payload.at_hash==='string' && /^[A-Za-z0-9_-]{22}$/.test(payload.at_hash) &&
        timingSafeEqual(Buffer.from(payload.at_hash,'ascii'),Buffer.from(expected,'ascii')), 'BOOTSTRAP_ID_TOKEN_BEARER_HASH');
    return {subject:payload.sub, signatureVerified:true, exactAudience:true, authorizedParty:true,
        issuerVerified:true, fresh:true, accessTokenHashVerified:true};
}
