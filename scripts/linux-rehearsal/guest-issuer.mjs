// Test-only issuer for the disposable Linux VM. No credential input endpoint.
import {readFileSync, writeFileSync, renameSync, readdirSync} from 'node:fs';
import {createServer} from 'node:https';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {exportJWK, generateKeyPair, SignJWT} from 'jose';

const read = name => readFileSync(name, 'utf8');
assert.equal(read('/etc/pqlab-marker').trim(), 'PQ-DISPOSABLE-1215');
assert.deepEqual(readdirSync('/sys/class/net'), ['lo']);
const {issuer, subject, clients, secret} = JSON.parse(read('fixture.json'));
assert.equal(issuer,'https://127.0.0.1:8443/realms/test');
const pair=await generateKeyPair('RS256');
const key={...await exportJWK(pair.publicKey),kid:'lab',alg:'RS256',use:'sig'};
const active=new Map();
async function rotate(){
  const tokens={}, now=Math.floor(Date.now()/1000), exp=now+300;
  for (const [name,client] of Object.entries(clients)) {
    const token=await new SignJWT({iss:issuer,sub:subject,aud:'polyloquy-api',iat:now,exp,
      jti:randomUUID(),typ:'Bearer',azp:client,sid:randomUUID(),scope:'openid polyloquy:owner',
      auth_time:now,acr:'2'}).setProtectedHeader({alg:key.alg,kid:key.kid,typ:'JWT'}).sign(pair.privateKey);
    active.set(token,{active:true,sub:subject,client_id:client,exp});
    tokens[name]=token;
  }
  for(const [k,v] of active)if(v.exp<=now)active.delete(k);
  writeFileSync('/run/pqfixture/tokens.tmp',JSON.stringify(tokens),{mode:0o600,flag:'wx'});
  renameSync('/run/pqfixture/tokens.tmp','/run/pqfixture/tokens');
}
const protocol='/realms/test/protocol/openid-connect/';
const url=issuer+'/protocol/openid-connect/';
const server=createServer({key:read('issuer.key'),cert:read('issuer.crt')},async (req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.method==='GET' && req.url==='/realms/test/.well-known/openid-configuration')
    return res.end(JSON.stringify({issuer,authorization_endpoint:url+'auth',token_endpoint:url+'token',
      introspection_endpoint:url+'token/introspect',jwks_uri:url+'certs',code_challenge_methods_supported:['S256'],
      id_token_signing_alg_values_supported:['RS256']}));
  if(req.method==='GET' && req.url===protocol+'certs')return res.end(JSON.stringify({keys:[key]}));
  if(req.method==='POST' && req.url===protocol+'token/introspect' &&
    req.headers.authorization==='Basic '+Buffer.from('inspector:'+secret).toString('base64')){
    let body='';
    for await (const part of req){body+=part;if(body.length>32000)return res.writeHead(413).end()}
    return res.end(JSON.stringify(active.get(new URLSearchParams(body).get('token'))??{active:false}));
  }
  res.writeHead(404).end();
});
await rotate();
setInterval(()=>void rotate(),90000);
server.listen(8443,'127.0.0.1');
