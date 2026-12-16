"""Read-only verification and bounded mock work for a disposable systemd guest."""
import http.client
import json
import os
from pathlib import Path
import sqlite3
import sys
from time import monotonic, sleep
from uuid import uuid4

assert not sys.flags.optimize
assert Path('/sys/class/dmi/id/product_serial').read_text().strip() == 'PQ-DISPOSABLE-1215'
assert os.listdir('/sys/class/net') == ['lo']
home = Path('/root/pqtest')
def load(p):
    return json.loads(Path(p).read_text())

def save(p, data):
    with Path(p).open('x') as stream:
        json.dump(data, stream)

def uid():
    return str(uuid4())

def configure():
    config = dict(issuer='https://127.0.0.1:8443/realms/test', subject=uid(), secret=uid(),
                  clients={k:'polyloquy-device-' + uid() for k in ('one','two','fresh')})
    save('/var/lib/pqfixture/fixture.json', config)
    save('/var/lib/pqinputs/owner.json', {k:config[k] for k in ('issuer','subject')})
    for name, client in config['clients'].items():
        save('/var/lib/pqinputs/'+name+'.json', dict(clientId=client, idpClientId=uid(), label='Lab '+name))
    with Path('/etc/polyloquy/runtime.env').open('x') as env:
        env.write('FORUM_OIDC_ISSUER='+config['issuer']+'\nFORUM_OIDC_AUDIENCE=polyloquy-api\n')
        env.write('FORUM_OIDC_CLIENT_ID=inspector\nFORUM_OIDC_CLIENT_SECRET='+config['secret']+'\n')
        env.write('NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/pqfixture.crt\n')
    save(home/'boot.json', boot)

def request(path, data=None, who='one', expected=None, method=None):
    headers = {}
    if who:
        headers['Authorization'] = 'Bearer '+load('/run/pqfixture/tokens')[who]
        if path!='/session':
            headers.update({'X-Polyloquy-Agency':owner['id'], 'X-Polyloquy-Epoch':epoch,
                            'X-Polyloquy-Workspace':owner['workspaceId']})
    if data is not None:
        headers['Content-Type']='application/json'
    conn=http.client.HTTPConnection('127.0.0.1',4317,timeout=35)
    try:
        conn.request(method or ('GET' if data is None else 'POST'),'/api'+path,
                     None if data is None else json.dumps(data),headers)
        response=conn.getresponse()
        body=response.read()
        if path=='/session' and not expected and response.status==401:
            raise PermissionError('Session rejected')
        assert (response.status==expected if expected else 200<=response.status<300), (path,response.status)
        return json.loads(body) if body else None
    finally:
        conn.close()

def health(who):
    info=request('/session',who=who)
    assert info['deviceId']==load(home/(who+'.json'))['id']
    for key in ('id','accountId','workspaceId'):
        assert info[key]==owner[key]
    assert info['epoch']==epoch
    assert request('/health',who=who)==dict(ok=True,storage='sqlite-wal',scheduler=True)
    return info['deviceId']

def ready():
    deadline=monotonic()+135
    while True:
        try:
            request('/health',who=None,expected=401)
            break
        except (ConnectionRefusedError,ConnectionResetError,http.client.RemoteDisconnected):
            if monotonic()>=deadline:raise
            sleep(1)
    # The unaccelerated VM can exceed the real issuer deadline on cold TLS.
    # Report that explicitly. Retry only a read, never change server timeouts.
    for attempt in range(3):
        try:
            health('fresh' if restored else 'one')
            break
        except PermissionError:
            print('PQ-COLD-SESSION-REFUSED',attempt+1,flush=True)
            if attempt==2:raise
            sleep(1)
    if restored:
        for old in ('one','two'):
            request('/session',who=old,expected=401)
        health('fresh')
        print('PQ-RESTORED-HEALTH oldGrantsDenied=2 newGrantAccepted=1')
    else:
        assert health('one')!=health('two')
        print('PQ-HEALTH anonymous=401 devices=2 scheduler=running')

def begin():
    model=next(m for m in request('/models') if m['id']=='mock-alpha')
    assert model['provider']=='mock' and model.pop('credentialConfigured')
    request('/models/mock-alpha',{**model,'latencyMs':2000},method='PUT')
    room=request('/rooms',dict(name='Supervised laboratory'))['id']
    base='/rooms/'+room
    thread=request(base+'/threads',dict(title='Independent work'))['id']
    agent=request(base+'/agents',dict(modelId=model['id'],label='Analyst'))
    data=dict(requestKey=uid(),threadId=thread,kind='work_request',body='test-'+uid(),
              mentions=[dict(kind='agent',agentId=agent['id'])])
    sent=request(base+'/communications',data)
    inbox=request(base+'/communications?agentId='+agent['id'],who='two')
    item=inbox['items'][0]
    assert item['communication']['id']==sent['id']
    snap='/state?protocolVersion=1&view=native-v1&roomId='+room+'&threadId='+thread
    assert request(snap,who='two')['runs']==[]
    activate=base+'/deliveries/'+item['deliveries'][0]['id']+'/activate'
    activation=dict(expectedAgentVersion=agent['version'])
    task=request(activate,activation,who='two')
    assert task['state']=='running'
    save(home/'work.json',dict(base=base,snap=snap,data=data,activation=activation,activate=activate,
                              task=task['id'],sent=sent['id']))
    print('PQ-ACTIVATED passiveUntilExplicit=true state=running')

def confirm():
    w=load(home/'work.json')
    base=w['base']
    who='fresh' if restored else 'one'
    snap=request(w['snap'],who=who)
    assert len(snap['runs'])==1 and snap['runs'][0]['state']=='completed'
    assert snap['runs'][0]['invocations']==1
    assert all(len(snap[field])==1 for field in ('usage','jobs','artifacts'))
    task=request(base+'/tasks/'+w['task'],who=who)
    assert task['state']=='completed'
    inbox=request(base+'/communications',who=who)
    assert len(inbox['items'])==1
    result=inbox['items'][0]['communication']
    assert result['parentId']==w['sent'] and result['id']==task['responseCommunicationId']
    history={k:snap[k] for k in ('runs','jobs','messages','usage','artifacts','agents')}
    history.update(task=task,result=result)
    prior=home/'expected.json'
    if prior.exists():
        assert load(prior)==history
    else:
        assert not restored
        save(prior,history)
    assert request(base+'/communications',w['data'],who)['id']==w['sent']
    assert request(w['activate'],w['activation'],who)==task
    again=request(w['snap'],who='fresh' if restored else 'two')
    for field in ('runs','jobs','messages','usage','artifacts','agents'):
        assert history[field]==again[field],field
    print('PQ-READBACK',json.dumps(dict(boot=boot,restored=restored,task=w['task'],result=result['id'],
          invocations=1,usage=1,artifacts=1,retries=2),separators=(',',':')))

def inspect():
    db=sqlite3.connect('file:/var/lib/polyloquy/forum.sqlite?mode=ro',uri=True)
    try:
        assert db.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        def rows(table):
            return [json.loads(data) for data, in db.execute('select data from '+table)]
        deadline=monotonic()+45
        while rows('runs')[0]['state']=='running' and monotonic()<deadline:
            sleep(1)
        assert len(rows('runs'))==len(rows('jobs'))==len(rows('usage'))==len(rows('artifacts'))==1
        assert rows('runs')[0]['invocations']==1 and rows('runs')[0]['state']=='completed'
        assert rows('jobs')[0]['attempts']==1 and len(rows('communications'))==2
        assert rows('agent_tasks')[0]['id']==load(home/'work.json')['task']
        print('PQ-DATABASE integrity=ok jobs=1 attempts=1 invocations=1 usage=1 artifacts=1 communications=2')
    finally:
        db.close()

boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
command=sys.argv[1]
if command=='configure':
    configure()
else:
    owner=load(home/'owner.json')
    restored=(home/'restored.json').exists()
    epoch=load(home/'restored.json')['epoch'] if restored else owner['epoch']
    if restored:assert epoch!=owner['epoch']
    {'ready':ready,'begin':begin,'confirm':confirm,'inspect':inspect}[command]()
