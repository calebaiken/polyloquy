"""Freeze the signed-grant rehearsal, including the complete pinned JOSE runtime."""
import hashlib,json,sys
from pathlib import Path
def sha(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def require(v):
    if not v:raise ValueError('unexpected freeze input')
repo=Path.cwd().resolve()
family=Path(__file__).resolve().parent
wip=Path(sys.argv[1]).resolve()
prev=repo/'docs/local/native-bootstrap-v13'
prior=prev/'source-freeze-v9.json'
require(family==repo/'docs/local/native-bootstrap-v14' and sha(prior)=='7e1ad12e6d01d78f48f6d8d389cc52731b8c36ecf70c9595c1cd069740ae484d')
v9=json.loads(prior.read_bytes())
items={r['path']:r for r in v9['inputs']}
for k,r in items.items():require(sha(repo/k)==r['sha256'])
for k,v in v9['externalToolsAndArchives'].items():require(sha(Path(k))==v)
recipe=family/'recipe'
recipe.mkdir(exist_ok=False)
for name in ['prepare-native-bootstrap-grant.py']:
    with (recipe/name).open('xb') as output:output.write((wip/'scripts'/name).read_bytes())
protected=repo/'docs/local/native-keycloak-run-835e639f-60a6-447b-a197-b70a5fd80c7e'
js=sorted((repo/'node_modules/jose/dist/webapi').rglob('*.js'))
require(len(js)==46 and json.loads((repo/'node_modules/jose/package.json').read_bytes())['version']=='6.2.13')
paths=[p for p in family.rglob('*') if p.is_file()]+[prior,prev/'admission-v13.json',prev/'execute-v13.json',
    protected/'report.json',protected/'userinfo-lightweight-reason.json',repo/'node_modules/jose/package.json',*js]
for p in paths:
    k=p.relative_to(repo).as_posix()
    items[k]={'path':k,'sha256':sha(p)}
v10={**v9,'predecessorSha256':sha(prior),'inputs':[items[k] for k in sorted(items)],
     'temporarySubjectProof':'RS256 ID token, exact issuer, single audience, authorized client, fresh time, matched canonical subject and exact accepted bearer at_hash',
     'diskBeforeExtraction':{'providerReserveBytes':8*1024**3, 'selectedVendorAllocatedBytes':650756096, 'additionalRuntimeReserveBytes':96*1024**2, 'clusterBytes':4096}}
v10.pop('candidateSourceHashes',None)
out=family/'source-freeze-v10.json'
with out.open('x',encoding='utf-8') as f:json.dump(v10,f,indent=2);f.write('\n')
print(len(items),len(v10['externalToolsAndArchives']),sha(out))
