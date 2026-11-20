// Explicit isolated Windows interoperability runner; not production startup.
// node --max-old-space-size=192 scripts/verify-native-keycloak.mjs
//   --flutter-root ABS --identity-archives ABS [--execute]
// Without --execute this only compiles the opt-in engine probe.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, realpathSync, statfsSync, createReadStream,renameSync } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeKeycloakPolicy as policy } from './native-keycloak-policy.mjs';
import { validateNativeLabFrame, validateRefreshAckPhase } from './native-keycloak-frames.mjs';
import { nativeLabEnvironment } from './native-keycloak-env.mjs';
import {validateBackendCorrespondence,validateCompiledProbeReceipt,inspectFrozenFiles} from './native-keycloak-correspondence.mjs';
import {NativeStartupBudget,waitForNativeStartupPermit} from './native-keycloak-startup.mjs';
import {checkOwnerLogin} from './native-bootstrap-retirement.mjs';
import {warmController,warmPgEnvironment} from './native-warm-environment.mjs';
const exec = promisify(execFile), app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Quarkus request path excludes query parameters from the dedicated identity log.
const accessLogPattern = 'NATIVE_HTTP %m %R %s';
const ensure = (value, code) => {
    if (!value)
        throw Error(code);
};
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
async function archiveSha(path) {
    const hash = createHash('sha256');
    for await (const block of createReadStream(path, { highWaterMark: 65536 }))
        hash.update(block);
    return hash.digest('hex');
}
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const env = () => nativeLabEnvironment();
async function ps(code) { const { stdout } = await exec('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';" + code], { env: env(), windowsHide: true, timeout: 20000, maxBuffer: 65536 }); return stdout.trim(); }
const options = {};
for (let index = 2; index < process.argv.length; index++) {
    const flag = process.argv[index];
    ensure(['--execute', '--bootstrap-retirement', '--recover-owner-sessions','--warm-workspace-tools', '--recovery-operator-root','--recovery-operator-receipt',
        '--recovery-operator-sha256','--flutter-root', '--identity-archives', '--compiled-run', '--compiled-report-sha256','--backend-receipt','--backend-receipt-sha256'].includes(flag) && !Object.hasOwn(options, flag.slice(2)), 'arguments');
    if (['--execute','--bootstrap-retirement','--recover-owner-sessions','--warm-workspace-tools'].includes(flag))
        options[flag.slice(2)] = true;
    else {
        const value = process.argv[++index];
        ensure(value && !value.startsWith('--'), 'arguments');
        options[flag.slice(2)] = value;
    }
}
ensure(process.platform === 'win32' && options['flutter-root'], 'explicit_windows_flutter_root');
ensure(options['backend-receipt']&&/^[a-f0-9]{64}$/.test(options['backend-receipt-sha256']??''),'explicit_backend_receipt_and_hash');
const flutter = realpathSync(options['flutter-root']);
const bootstrapRetirement = options['bootstrap-retirement'] === true;
const recoverOwner=options['recover-owner-sessions']===true;
const warmTools=options['warm-workspace-tools']===true;
const warmControl=warmTools?process.env.POLYLOQUY_NATIVE_WARM_CONTROL:undefined;
if(warmTools){ensure(recoverOwner,'WARM_ONLY_EXPLICIT_RECOVERY');warmController(app,warmControl);}
const operatorOptions=['recovery-operator-root','recovery-operator-receipt','recovery-operator-sha256'];
ensure(recoverOwner ? bootstrapRetirement&&operatorOptions.every(k=>options[k])&&/^[a-f0-9]{64}$/.test(options['recovery-operator-sha256']) :
    operatorOptions.every(k=>!options[k]),'EXPLICIT_RECOVERY_OPERATOR_BINDING');
const runId = randomUUID(), folder = join(app, 'docs/local', `native-keycloak-run-${runId}`);
mkdirSync(folder);
const report = { runId, baseRevision: null, scope: 'Actual SDK/Keycloak/PostgreSQL/Windows test targets; form bridge, no installed browser or cross-device release acceptance', policy, spawns: [], resources: [], cases: [], requiredLedger: Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`NK${String(i + 1).padStart(2, '0')}`, { result: 'NOT_RUN', observations: [] }])), status: 'IN_PROGRESS', limitations: ['System-browser/installed Windows NOT_RUN', 'iPhone NOT_RUN', 'Linux NOT_RUN', 'IdP client/session retirement NOT_RUN', 'Wire-level refresh response loss NOT_RUN', 'Shared-SSO retirement isolation NOT_RUN', 'Session root SQL aggregate absence NOT_RUN', 'OS listener/network-isolation readback NOT_RUN'], cleanup: 'NOT_STARTED' };
const children = new Set(), binaryHashes = new Map();
if (bootstrapRetirement) report.scenario = 'BOOTSTRAP_RETIREMENT';
if(recoverOwner)report.scenario='OWNER_RECOVERY_SESSIONS';
if(warmTools)report.toolDistribution='TRUSTED_WORKSPACE_CACHE_PRIVATE_ENTRYPOINTS_AND_STATE';
let recoveryOperator;
let fixture, wrapper, runtimeRoot, clientConfig, clientLauncher, artifactRefused = false, fixtureSetupAttempted = false;
const save = () => { fixture?.guardArtifact(report); writeFileSync(join(folder, 'report.json'), JSON.stringify(report, null, 2) + '\n'); };
save();
const cancellationFile = join(folder, 'stop-requested');
const validFrame = (value, childPid) => validateNativeLabFrame(value, childPid, item => fixture?.guardArtifact(item));
function safeOutput(text) { ensure(text.length <= 2 * 1024 * 1024 && !/eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/.test(text), 'unsafe_or_oversize_child_diagnostic'); return text; }
async function resource(stage, limits, credentialCleanup = false) {
    ensure(credentialCleanup || !existsSync(cancellationFile), 'OWNED_RUN_CANCELLED');
    const sample = JSON.parse(await ps('$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory; @{physicalMiB=$m.AvailableMBytes;commitMiB=[Math]::Floor(($m.CommitLimit-$m.CommittedBytes)/1MB);at=[DateTime]::UtcNow.ToString("o")} | ConvertTo-Json -Compress'));
    const disk = statfsSync(app);
    sample.diskGiB = Number(disk.bavail) * Number(disk.bsize) / 1024 ** 3;
    sample.stage = stage;
    sample.limits = limits;
    sample.ownedChildPids = [...children].map(child => child.pid);
    report.resources.push(sample);
    save();
    ensure(sample.physicalMiB >= limits.physicalMiB && sample.commitMiB >= limits.commitMiB && sample.diskGiB >= limits.diskGiB, 'RESOURCE_FLOOR_REFUSED');
}
function ownedProcess(executable, args, { label, environment = env(), seconds = policy.probe.seconds, frames = false, onDeadline } = {}) {
    if (!binaryHashes.has(executable))
        binaryHashes.set(executable, sha(executable));
    const receipt = { label, executable, executableSha256: binaryHashes.get(executable), args, started: new Date().toISOString(),startedMonotonic:performance.now(), result: 'START_REQUESTED' };
    report.spawns.push(receipt);
    save();
    const child = spawn(executable, args, { cwd: app, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    receipt.pid = child.pid;
    save();
    let stdout = '', stderr = '', size = 0, timedOut = false, spawnError = false;
    const events = [];
    let line = '';
    child.stdout.on('data', part => {
        size += part.length;
        if (size > 2 * 1024 * 1024) {
            timedOut = true;
            if (onDeadline)
                onDeadline();
            else
                child.kill();
            return;
        }
        stdout += part;
        if (frames) {
            line += part;
            for (;;) {
                const split = line.indexOf('\n');
                if (split < 0)
                    break;
                const raw = line.slice(0, split).trim();
                line = line.slice(split + 1);
                if (raw.startsWith('{')) {
                    try {
                        const event = validFrame(JSON.parse(raw), child.pid);
                        events.push({ ...event, observedAt: performance.now() });
                    }
                    catch {
                        spawnError = true;
                        artifactRefused = true;
                        child.kill();
                    }
                }
            }
        }
    });
    child.stderr.on('data', part => {
        size += part.length;
        if (size > 2 * 1024 * 1024) {
            timedOut = true;
            if (onDeadline)
                onDeadline();
            else
                child.kill();
            return;
        }
        stderr += part;
    });
    child.once('error', () => { spawnError = true; });
    const timer = setTimeout(() => {
        timedOut = true;
        if (onDeadline)
            onDeadline();
        else
            child.kill();
    }, seconds * 1000);
    const done = new Promise(resolveDone => child.once('close', (code, signal) => {
        clearTimeout(timer);
        children.delete(child);
        receipt.code = code;
        receipt.signal = signal;
        receipt.timedOut = timedOut;
        receipt.spawnError = spawnError;
        receipt.closedAt = performance.now();
        receipt.result = 'CLOSED';
        if (frames) {
            writeFileSync(join(folder, `${label}.events.json`), JSON.stringify(events, null, 2) + '\n');
            receipt.rawDiagnostics = 'SUPPRESSED_BY_DESIGN';
            receipt.rawDiagnosticBytes = size;
        }
        else {
            try {
                fixture?.guardArtifact(stdout);
                fixture?.guardArtifact(stderr);
                writeFileSync(join(folder, `${label}.stdout.log`), safeOutput(stdout));
                writeFileSync(join(folder, `${label}.stderr.log`), safeOutput(stderr));
            }
            catch {
                receipt.diagnosticSuppressed = true;
                artifactRefused = true;
            }
        }
        receipt.events = events;
        save();
        resolveDone(receipt);
    }));
    return { child, events, done, receipt, async event(predicate, seconds = policy.probe.seconds) {
            const end = Date.now() + seconds * 1000;
            while (Date.now() < end) {
                const match = events.find(predicate);
                if (match)
                    return match;
                ensure(receipt.result !== 'CLOSED', 'CHILD_CLOSED_BEFORE_EXPECTED_EVENT');
                await delay(100);
            }
            throw Error('EVENT_DEADLINE');
        } };
}
function check(id, value, observations = {}) {
    report.cases.push({ id, result: value ? 'PASS' : 'FAIL', observations });
    const rows = id.match(/\d{2}/g) ?? [];
    for (const row of rows) {
        const key = `NK${row}`;
        if (report.requiredLedger[key]) {
            report.requiredLedger[key].result = value ? 'PARTIAL_OBSERVATIONS' : 'FAIL';
            report.requiredLedger[key].observations.push(id);
        }
    }
    save();
    ensure(value, `CASE_${id}_FAILED`);
}
function cleanupFault(phase) {
    const faults = report.processCleanupFaults ??= {};
    faults[phase] = (faults[phase] ?? 0) + 1;
}
async function cleanupPhase(phase, action) {
    try { return await action(); }
    catch { cleanupFault(phase); save(); return undefined; }
}
function acceptReap(phase, rows) {
    ensure(Array.isArray(rows) && rows.length <= 128, 'INVALID_PROCESS_READBACK');
    if (rows.some(row => row.closed !== true)) cleanupFault(phase);
    return rows;
}
const reaperPrelude = () => `. ${quote(join(app, 'scripts/native-keycloak-ownership.ps1'))};`;
async function observeProcessCount(phase, command) {
    return cleanupPhase(phase, async () => {
        const value = await ps(command);
        ensure(/^\d{1,9}$/.test(value), 'INVALID_PROCESS_COUNT');
        return Number(value);
    });
}
async function stopOwnedJava() {
    if (!runtimeRoot)
        return;
    const executable = join(runtimeRoot, 'java/jdk-25.0.5+8/bin/java.exe');
    // Exact fresh-root executable and creation time are rechecked on the process
    // handle. Never choose a process by name or by its listening port.
    const code = reaperPrelude() + `$target=${quote(executable)};$rows=@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq $target});$out=@();foreach($row in $rows){$out+=Close-NativeLabProcess -Row $row -ExpectedExecutable $target};ConvertTo-Json -InputObject @($out) -Compress`;
    (report.identityStops ??= []).push(...acceptReap('java_reap', JSON.parse(await ps(code))));
    save();
}
async function stopFixtureProcesses() {
    writeFileSync(cancellationFile, 'Owned run cancellation requested\n');
    const deadline = Date.now() + 40000;
    while (wrapper.receipt.result !== 'CLOSED' && Date.now() < deadline) {
        await cleanupPhase('java_during_wrapper_wait', stopOwnedJava);
        await delay(500);
    }
    if (wrapper.receipt.result !== 'CLOSED') {
        // Stop the owned wrapper first so it cannot enter a later startup phase.
        wrapper.child.kill();
        await Promise.race([wrapper.done, delay(10000)]);
        ensure(wrapper.receipt.result === 'CLOSED', 'OWNED_WRAPPER_DID_NOT_EXIT');
        report.wrapperForced = true;
        if (runtimeRoot) await cleanupPhase('forced_wrapper_children', async () => {
            const owner = JSON.parse(readFileSync(join(runtimeRoot, 'native-launcher-owner.json'), 'utf8'));
            ensure(owner.wrapperPid === wrapper.child.pid && owner.nativeRunId === runId, 'FALLBACK_RUNTIME_OWNER');
            const identityCommand = join(runtimeRoot, 'identity/keycloak-26.8.2/bin/kc.bat');
            report.fallbackCommandShells = acceptReap('fallback_shell_reap', JSON.parse(await ps(reaperPrelude() + `$command=${quote(identityCommand)};$systemCmd=Join-Path $env:SystemRoot 'System32/cmd.exe';$rows=@(Get-CimInstance Win32_Process | Where-Object {$_.ParentProcessId -eq ${wrapper.child.pid} -and $_.ExecutablePath -eq $systemCmd -and $_.CommandLine.Contains($command)});$out=@();foreach($row in $rows){$out+=Close-NativeLabProcess -Row $row -ExpectedExecutable $systemCmd};ConvertTo-Json -InputObject @($out) -Compress`)));
            // External fixture commands already launched by the wrapper cannot start a
            // later PowerShell phase. Reap only this fresh root's exact executable paths.
            const executables = ['java/jdk-25.0.5+8/bin/java.exe', 'database/pgsql/bin/initdb.exe', 'database/pgsql/bin/pg_ctl.exe', 'database/pgsql/bin/psql.exe'].map(path => join(runtimeRoot, path));
            const code = reaperPrelude() + `$targets=@(${executables.map(quote).join(',')});$rows=@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -in $targets});$out=@();foreach($row in $rows){$out+=Close-NativeLabProcess -Row $row -ExpectedExecutable $row.ExecutablePath};ConvertTo-Json -InputObject @($out) -Compress`;
            report.fallbackChildren = acceptReap('fallback_child_reap', JSON.parse(await ps(code)));
            await delay(500);
            const data = join(runtimeRoot, 'pgdata'), postmaster = join(data, 'postmaster.pid');
            if (existsSync(postmaster)) {
                const lines = readFileSync(postmaster, 'utf8').split(/\r?\n/);
                ensure(resolve(lines[1]) === resolve(data), 'FALLBACK_POSTGRES_DATA');
                const executable = join(runtimeRoot, 'database/pgsql/bin/postgres.exe');
                const actual = await ps(`$p=[Diagnostics.Process]::GetProcessById(${Number(lines[0])});try{$p.MainModule.FileName}finally{$p.Dispose()}`);
                ensure(actual === executable, 'FALLBACK_POSTGRES_PROCESS');
                const control = join(runtimeRoot, 'database/pgsql/bin/pg_ctl.exe');
                const { stdout } = await exec(control, ['-D', data, '-m', 'fast', '-w', '-t', '30', 'stop'], { env: warmPgEnvironment(runtimeRoot,env()), windowsHide: true, timeout: 35000, maxBuffer: 65536 });
                report.fallbackPostgresStop = { command: 'Exact fresh-root pg_ctl fast stop', diagnosticBytes: stdout.length };
            }
        });
    }
    report.wrapperClosed = wrapper.receipt.result === 'CLOSED';
    if (runtimeRoot) {
        const owner = JSON.parse(readFileSync(join(runtimeRoot, 'native-launcher-owner.json'), 'utf8'));
        ensure(owner.wrapperPid === wrapper.child.pid && owner.nativeRunId === runId, 'FINAL_RUNTIME_OWNER');
        // A closed PowerShell wrapper does not prove its batch shell or Java
        // children exited. Reap the shell first so it cannot relaunch Java.
        const identityCommand = join(runtimeRoot, 'identity/keycloak-26.8.2/bin/kc.bat');
        const commandSelector = `$command=${quote(identityCommand)};$systemCmd=Join-Path $env:SystemRoot 'System32/cmd.exe';`;
        report.finalCommandShellStops = await cleanupPhase('final_shell_phase', async () => acceptReap('final_shell_reap', JSON.parse(await ps(reaperPrelude() + commandSelector + `$rows=@(Get-CimInstance Win32_Process | Where-Object {$_.ParentProcessId -eq ${wrapper.child.pid} -and $_.ExecutablePath -eq $systemCmd -and $_.CommandLine.Contains($command)});$out=@();foreach($row in $rows){$out+=Close-NativeLabProcess -Row $row -ExpectedExecutable $systemCmd};ConvertTo-Json -InputObject @($out) -Compress`))));
        await cleanupPhase('final_java_phase', stopOwnedJava);
        await cleanupPhase('final_postgres_phase', async () => {
        const record = join(runtimeRoot, 'process.json');
        if (existsSync(record)) {
            const final = JSON.parse(readFileSync(record, 'utf8'));
            report.postgresStopped = final.postgresStopped === true;
            report.identityExitCode = final.identityExitCode;
        }
        // Independent status readback also covers cancellation before PG ever started.
        const control = join(runtimeRoot, 'database/pgsql/bin/pg_ctl.exe'), data = join(runtimeRoot, 'pgdata');
        if (existsSync(control) && existsSync(data)) {
            const inspectStatus = async () => {
                try {
                    await exec(control, ['-D', data, 'status'], { env: warmPgEnvironment(runtimeRoot,env()), windowsHide: true, timeout: 15000, maxBuffer: 65536 });
                    return 0;
                } catch (error) {
                    if (typeof error.code !== 'number') throw error;
                    return error.code;
                }
            };
            const before = await inspectStatus();
            if (before === 0) {
                // The wrapper may already have exited before its finally ran.
                // Stop only the exact fresh cluster, never a port-selected peer.
                const lines = readFileSync(join(data, 'postmaster.pid'), 'utf8').split(/\r?\n/);
                const pid = Number(lines[0]);
                ensure(Number.isSafeInteger(pid) && pid > 0 && resolve(lines[1]) === resolve(data), 'FINAL_POSTGRES_DATA');
                const executable = join(runtimeRoot, 'database/pgsql/bin/postgres.exe');
                const actual = await ps(`$p=[Diagnostics.Process]::GetProcessById(${pid});try{$p.MainModule.FileName}finally{$p.Dispose()}`);
                ensure(actual === executable, 'FINAL_POSTGRES_PROCESS');
                await exec(control, ['-D', data, '-m', 'fast', '-w', '-t', '30', 'stop'], { env: warmPgEnvironment(runtimeRoot,env()), windowsHide: true, timeout: 35000, maxBuffer: 65536 });
                report.finalPostgresStop = 'EXACT_CLUSTER_FAST_STOP';
            }
            report.postgresStatus = before === 0 ? await inspectStatus() : before;
            report.postgresStopped = report.postgresStatus === 3;
        }
        else
            report.postgresStopped = true;
        });
        const rootPostgres = join(runtimeRoot, 'database/pgsql/bin/postgres.exe');
        report.remainingOwnedPostgres = await observeProcessCount('final_postgres_inventory', `@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq ${quote(rootPostgres)}}).Count`);
        const rootJava = join(runtimeRoot, 'java/jdk-25.0.5+8/bin/java.exe');
        report.remainingOwnedJava = await observeProcessCount('final_java_inventory', `@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq ${quote(rootJava)}}).Count`);
        report.remainingOwnedCommandShells = await observeProcessCount('final_shell_inventory', commandSelector + `@(Get-CimInstance Win32_Process | Where-Object {$_.ParentProcessId -eq ${wrapper.child.pid} -and $_.ExecutablePath -eq $systemCmd -and $_.CommandLine.Contains($command)}).Count`);
    }
    report.ownedProcessesClosed = report.wrapperClosed && report.postgresStopped && report.remainingOwnedJava === 0 && report.remainingOwnedPostgres === 0 && report.remainingOwnedCommandShells === 0 && Object.keys(report.processCleanupFaults ?? {}).length === 0;
    save();
    ensure(report.ownedProcessesClosed, 'OWNED_PROCESS_CLEANUP_UNCONFIRMED');
    save();
}
try {
    report.baseRevision = (await exec('git', ['rev-parse', 'HEAD'], { cwd: app, windowsHide: true })).stdout.trim();
    const files = ['scripts/verify-native-keycloak.mjs', 'scripts/native-keycloak-correspondence.mjs','scripts/native-keycloak-backend-v3.mjs','tests/native-keycloak-backend-v3.test.mjs','tests/native-keycloak-correspondence.test.mjs','scripts/native-keycloak-startup.mjs','scripts/native-keycloak-startup.ps1','tests/native-keycloak-startup.test.mjs','tests/native-keycloak-startup.test.ps1', 'tests/native-keycloak-postgres-archive.test.ps1', 'scripts/native-keycloak-env.mjs', 'scripts/native-keycloak-ownership.ps1', 'tests/native-keycloak-ownership.test.ps1', 'tests/native-keycloak-env.test.mjs', 'scripts/native-keycloak-fixture.mjs', 'scripts/native-keycloak-forms.mjs', 'tests/native-keycloak-forms.test.mjs', 'scripts/native-keycloak-policy.mjs', 'scripts/native-keycloak-frames.mjs', 'scripts/native-keycloak-sql.mjs', 'tests/native-keycloak-frames.test.mjs', 'tests/native-keycloak-sql.test.mjs', 'scripts/start-native-keycloak-lab.ps1', 'scripts/postgres-lab.mjs', 'scripts/keycloak-profile.mjs', 'scripts/export-native-setup.mjs', 'clients/polyloquy/lab/native_keycloak_lab.dart', 'clients/polyloquy/pubspec.lock'];
    files.push('scripts/native-bootstrap-retirement.mjs', 'tests/native-bootstrap-retirement.test.mjs');
    files.push('scripts/native-bootstrap-grant.mjs', 'tests/native-bootstrap-grant.test.mjs', 'tests/native-keycloak-extraction-space.test.ps1');
    files.push('scripts/native-owner-recovery-copy.mjs','scripts/native-owner-recovery-fence.mjs','scripts/native-warm-environment.mjs');
    if(warmTools)files.push('scripts/native-warm-tools.ps1','tests/native-warm-tools.test.ps1','tests/native-warm-environment.test.mjs');
    if(recoverOwner)files.push('scripts/native-owner-recovery-provider.mjs','scripts/native-owner-recovery-runtime.ps1',
        'scripts/native-owner-recovery-command.ps1','scripts/recover-native-owner.mjs','scripts/native-owner-sessions.mjs',
        'scripts/native-owner-recovery-rehearsal.mjs','scripts/native-recovery-operator-correspondence.mjs',
        'tests/native-recovery-operator-correspondence.test.mjs','tests/native-owner-recovery.test.mjs');
    if(recoverOwner)files.push('scripts/native-owner-recovery-permit.mjs','scripts/native-owner-recovery-permit.ps1',
        'tests/native-owner-recovery-permit.test.mjs','tests/native-owner-recovery-permit.test.ps1');
    files.push('node_modules/jose/package.json');
    function freezeJose(dir) {
        for (const entry of readdirSync(join(app,dir),{withFileTypes:true})) {
            const name=dir+'/'+entry.name;
            if (entry.isDirectory()) freezeJose(name);
            else if (entry.isFile() && entry.name.endsWith('.js')) files.push(name);
        }
    }
    freezeJose('node_modules/jose/dist/webapi');
    function clientSources(dir){for(const file of readdirSync(join(app,dir),{withFileTypes:true})){const path=dir+'/'+file.name;if(file.isDirectory())clientSources(path);else if(path.endsWith('.dart'))files.push(path);}}
    clientSources('clients/polyloquy/lib');
    report.inputs = Object.fromEntries(files.map(file => [file, sha(join(app, file))]));
    const backend = [];
    function enumerate(dir) {
        for (const item of readdirSync(join(app, dir), { withFileTypes: true })) {
            const path = `${dir}/${item.name}`;
            if (item.isDirectory())
                enumerate(path);
            else
                backend.push(path);
        }
    }
    enumerate('dist/server');
    enumerate('dist/shared');
    report.compiledBackend = Object.fromEntries(backend.map(file => [file, sha(join(app, file))]));
    save();
    report.backendCorrespondence=await validateBackendCorrespondence({root:app,receiptPath:options['backend-receipt'],expectedSha256:options['backend-receipt-sha256']});
    if(recoverOwner){
        const {validateRecoveryOperatorReceipt}=await import('./native-recovery-operator-correspondence.mjs');
        recoveryOperator=await validateRecoveryOperatorReceipt({root:options['recovery-operator-root'],
            receiptPath:options['recovery-operator-receipt'],expectedSha256:options['recovery-operator-sha256']});
        report.recoveryOperator={sourceRevision:recoveryOperator.sourceRevision,fingerprint:recoveryOperator.fingerprint,
            receiptSha256:options['recovery-operator-sha256']};
    }
    Object.assign(report.inputs,Object.fromEntries(report.backendCorrespondence.frozenInputs.map(item=>[item.path,item.sha256])));
    for(const item of report.backendCorrespondence.evidenceFiles)binaryHashes.set(item.path,item.sha256);
    binaryHashes.set(report.backendCorrespondence.receiptPath,report.backendCorrespondence.receiptSha256);
    binaryHashes.set(process.execPath,sha(process.execPath));
    save();
    const sdk = join(flutter, 'bin/cache/dart-sdk'), compiler = join(sdk, 'bin/dartaotruntime.exe'), snapshot = join(sdk, 'bin/snapshots/frontend_server_aot.dart.snapshot');
    let dill = join(folder, 'main.dill');
    const packages = join(app, 'clients/polyloquy/.dart_tool/package_config.json');
    report.snapshotSha256 = sha(snapshot);
    report.packageConfigSha256 = sha(packages);
    binaryHashes.set(compiler, sha(compiler));
    binaryHashes.set(snapshot, report.snapshotSha256);
    binaryHashes.set(packages, report.packageConfigSha256);
    save();
    const compileArgs = output => [`--old_gen_heap_size=${policy.compile.heapMiB}`, snapshot, '--sdk-root', join(flutter, 'bin/cache/artifacts/engine/common/flutter_patched_sdk/') + '/', '--target=flutter', '--no-print-incremental-dependencies', '-Ddart.vm.profile=false', '-Ddart.vm.product=false', '--enable-asserts', '--no-link-platform', '--packages', packages, '--output-dill', output, '--verbosity=error', new URL(`file:///${join(app, 'clients/polyloquy/lab/native_keycloak_lab.dart').replaceAll('\\', '/')}`).href];
    if (options['compiled-run']) {
        const priorRoot = realpathSync(options['compiled-run']);
        ensure(dirname(priorRoot) === realpathSync(join(app, 'docs/local')) && /^native-keycloak-run-[a-f0-9-]{36}$/.test(basename(priorRoot)), 'COMPILED_RUN_PATH');
        const receiptPath = join(priorRoot, 'report.json'), expected = options['compiled-report-sha256'];
        ensure(typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected) && sha(receiptPath) === expected, 'COMPILED_REPORT_HASH');
        binaryHashes.set(receiptPath, expected);
        const prior = JSON.parse(readFileSync(receiptPath, 'utf8'));
        dill = realpathSync(join(priorRoot, 'main.dill'));
        ensure(dirname(dill) === priorRoot, 'COMPILED_KERNEL_PATH');
        const reused=validateCompiledProbeReceipt({prior,currentInputs:report.inputs,compiler,compilerSha256:sha(compiler),compileArgs:compileArgs(dill),kernelSha256:sha(dill),packageConfigSha256:report.packageConfigSha256,snapshotSha256:report.snapshotSha256,runId:basename(priorRoot).slice('native-keycloak-run-'.length)});
        report.reusedKernel = { receiptPath, receiptSha256: expected, kernelSha256: prior.dillSha256,...reused,currentBackendRevision:report.baseRevision };
        save();
    }
    else {
        ensure(!options['compiled-report-sha256'], 'COMPILED_REPORT_WITHOUT_RUN');
        await resource('compile', policy.compile);
        const compile = ownedProcess(compiler, compileArgs(dill), { label: 'compile', seconds: policy.compile.seconds });
        const compiled = await compile.done;
        ensure(compiled.code === 0 && !compiled.timedOut, 'PROBE_COMPILE_FAILED');
    }
    report.dillSha256 = sha(dill);
    binaryHashes.set(dill, report.dillSha256);
    report.status = 'COMPILED_NOT_EXECUTED';
    save();
    if (!options.execute) {
        console.log(`COMPILED_NOT_EXECUTED ${folder}`);
        process.exitCode = 0;
    }
    else {
        ensure(options['identity-archives'], 'explicit_archive_folder');
        const archives = realpathSync(options['identity-archives']);
        report.archives = {};
        for (const name of ['jdk25.zip', 'keycloak-26.8.2.zip', 'postgresql-18.6-5-windows-x64-binaries.zip'])
            report.archives[name] = await archiveSha(join(archives, name));
        save();
        const before = new Set(readdirSync(join(app, 'docs/local')));
        const wrapperExecutable=realpathSync((await ps('(Get-Command pwsh).Source')));
        binaryHashes.set(wrapperExecutable,sha(wrapperExecutable));
        await resource('provider_startup', policy.provider);
        wrapper = ownedProcess(wrapperExecutable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', join(app, 'scripts/start-native-keycloak-lab.ps1'), '-JavaArchive', join(archives, 'jdk25.zip'), '-KeycloakArchive', join(archives, 'keycloak-26.8.2.zip'), '-PostgresArchive', join(archives, 'postgresql-18.6-5-windows-x64-binaries.zip'), '-CancellationFile', cancellationFile, '-NativeRunId', runId, ...(bootstrapRetirement ? ['-BootstrapRetirement'] : []), ...(recoverOwner ? ['-PrepareLostOwnerRecovery'] : []), ...(warmTools ? ['-WarmControlFile',warmControl] : [])], { label: 'identity-wrapper', seconds: 1800, onDeadline: () => { writeFileSync(cancellationFile, 'Owned outer deadline\n'); void stopOwnedJava().catch(() => { }); }, environment: { ...env(), KC_HTTP_ACCESS_LOG_ENABLED: 'true', KC_HTTP_ACCESS_LOG_FILE_ENABLED: 'true', KC_HTTP_ACCESS_LOG_FILE_NAME: 'native-probe-http-access', KC_HTTP_ACCESS_LOG_FILE_SUFFIX: '.log', KC_HTTP_ACCESS_LOG_FILE_ROTATE: 'false', KC_HTTP_ACCESS_LOG_PATTERN: accessLogPattern } });
        const startup=new NativeStartupBudget({runId,wrapperPid:wrapper.child.pid,startedAtMs:wrapper.receipt.startedMonotonic,limits:policy.startup});
        report.startup={limits:policy.startup,observations:[],permits:[]};
        let ready = false;
        function liveJson(path){try{return JSON.parse(readFileSync(path,'utf8'));}catch(error){if(error instanceof SyntaxError)return undefined;throw error;}}
        while (true) {
            ensure(!existsSync(cancellationFile),'OWNED_RUN_CANCELLED');
            const candidates = readdirSync(join(app, 'docs/local')).filter(name => !before.has(name) && /^keycloak-postgres-runtime-[a-f0-9-]{36}$/.test(name));
            ensure(candidates.length <= 1, 'AMBIGUOUS_FRESH_RUNTIME');
            if (candidates.length) {
                const candidate = join(app, 'docs/local', candidates[0]), ownerPath = join(candidate, 'native-launcher-owner.json');
                if (existsSync(ownerPath)) {
                    const owner = liveJson(ownerPath);
                    if(!owner){startup.tick(performance.now());await delay(100);continue;}
                    ensure(owner.wrapperPid === wrapper.child.pid && owner.nativeRunId === runId, 'RUNTIME_OWNER');
                    runtimeRoot = candidate;
                    report.runtimeRoot=runtimeRoot;
                    const phasePath=join(runtimeRoot,'native-startup-phases.json');
                    if(existsSync(phasePath)){
                        const frame=liveJson(phasePath);
                        if(frame){
                            const state=startup.observe(frame,performance.now());
                            if(report.startup.observations.at(-1)?.sequence!==state.sequence){report.startup.observations.push({...state,observedAtMs:performance.now()});save();}
                            if(state.needsPermit){
                                const journalSha256=sha(phasePath);
                                const permit=await waitForNativeStartupPermit({budget:startup,sequence:state.sequence,journalSha256,
                                    now:()=>performance.now(),pause:delay,sample:()=>resource('provider_'+state.phase,policy.provider),
                                    assertCurrent:()=>{ensure(!existsSync(cancellationFile)&&children.has(wrapper.child)&&
                                        wrapper.child.exitCode===null&&wrapper.child.signalCode===null,'OWNED_RUN_CANCELLED');
                                        ensure(sha(phasePath)===journalSha256&&JSON.stringify(liveJson(phasePath))===JSON.stringify(frame),
                                            'STARTUP_JOURNAL_CHANGED_DURING_ADMISSION');}});
                                const permitPath=join(folder,'startup-permit-'+state.sequence+'.json');
                                ensure(!existsSync(permitPath),'STARTUP_PERMIT_ALREADY_EXISTS');
                                writeFileSync(permitPath+'.tmp',JSON.stringify(permit));renameSync(permitPath+'.tmp',permitPath);
                                report.startup.permits.push({sequence:state.sequence,resourceIndex:report.resources.length-1,issuedAtMs:performance.now()});save();
                            }
                        }
                    }
                    const recordPath = join(runtimeRoot, 'process.json');
                    if (existsSync(recordPath)) {
                        const record = liveJson(recordPath);
                        if(!record){startup.tick(performance.now());await delay(100);continue;}
                        ensure(record.wrapperPid === wrapper.child.pid, 'WRAPPER_BINDING');
                        if (record.postgresStarted&&startup.snapshot().sequence===3&&!startup.snapshot().needsPermit) {
                            try {
                                const response = await fetch('http://127.0.0.1:18181/realms/master/.well-known/openid-configuration', { redirect: 'manual', signal: AbortSignal.timeout(1000) });
                                ready = response.status === 200;
                                await response.body?.cancel();
                            }
                            catch { }
                        }
                    }
                }
            }
            startup.tick(performance.now());
            if (ready)
                break;
            ensure(wrapper.receipt.result !== 'CLOSED', 'WRAPPER_EXITED_DURING_STARTUP');
            await delay(1000);
        }
        ensure(ready, 'PROVIDER_READINESS_DEADLINE');startup.ready(performance.now());
        report.runtimeRoot = runtimeRoot;
        const accessFile = join(runtimeRoot, 'identity/keycloak-26.8.2/data/log/native-probe-http-access.log');
        async function accessBarrier() {
            const path = `/native-lab-log-canary-${randomUUID()}`, query = randomUUID();
            const response = await fetch(`http://127.0.0.1:18181${path}?must_not_be_logged=${query}`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
            const expectedLine = `NATIVE_HTTP GET ${path} ${response.status}`;
            await response.body?.cancel();
            const end = Date.now() + 5000;
            let lines;
            while (Date.now() < end) {
                if (existsSync(accessFile)) {
                    const raw = readFileSync(accessFile, 'utf8');
                    ensure(!raw.includes(query) && !raw.includes('must_not_be_logged'), 'ACCESS_LOG_LEAKS_QUERY');
                    lines = raw.trim().split(/\r?\n/);
                    ensure(lines.every(line => /^NATIVE_HTTP [A-Z]+ \/[A-Za-z0-9_.\/%-]* [1-5][0-9]{2}$/.test(line)), 'UNSAFE_ACCESS_LOG_FORMAT');
                    if (lines.includes(expectedLine))
                        return lines;
                }
                await delay(100);
            }
            throw Error('ACCESS_LOG_BARRIER_DEADLINE');
        }
        await accessBarrier();
        report.accessLog = { pattern: accessLogPattern, queryCanaryAbsent: true, headersAndBodiesNotRequested: true, source: 'Pinned provider dedicated access log; barriers, actual endpoint request counts' };
        save();
        writeFileSync(join(runtimeRoot, 'native-parent-binding.json'), JSON.stringify({ runId, wrapperPid: wrapper.child.pid }) + '\n');
        const { openNativeKeycloakFixture } = await import('./native-keycloak-fixture.mjs');
        fixtureSetupAttempted = true;
        fixture = await openNativeKeycloakFixture({ bootstrapFile: join(runtimeRoot, 'bootstrap.json'), expectedRuntimeRoot: runtimeRoot, expectedWrapperPid: wrapper.child.pid, runId, bootstrapRetirement });
        const config = { kind: 'Disposable native Keycloak Windows lab', runId, pairings: fixture.pairings, fixtureControl: fixture.fixtureControl };
        clientConfig = config;
        const configFile = join(runtimeRoot, 'native-client-input.json');
        const writeConfig = () => writeFileSync(configFile, JSON.stringify(config) + '\n');
        writeConfig();
        const engine = join(flutter, 'bin/cache/artifacts/engine/windows-x64/flutter_tester.exe');
        async function client(role, operation, label) { await resource(`client_${label}`, policy.probe, operation === 'cleanup'); return ownedProcess(engine, ['--disable-vm-service', '--enable-checked-mode', '--verify-entry-points', '--enable-software-rendering', '--skia-deterministic-rendering', '--non-interactive', `--packages=${packages}`, `--flutter-assets-dir=${join(app, 'clients/polyloquy/build/unit_test_assets')}`, dill], { label, frames: true, environment: { ...env(), POLYLOQUY_NATIVE_LAB_CONFIG: configFile, POLYLOQUY_NATIVE_LAB_ROLE: role, POLYLOQUY_NATIVE_LAB_OPERATION: operation } }); }
        clientLauncher = client;
        async function wire() { const lines = await accessBarrier(); return lines.filter(line => line.startsWith(`NATIVE_HTTP POST /realms/${fixture.realm}/protocol/openid-connect/token `)).map(line => Number(line.slice(-3))); }
        async function phase(role, operation, label, expectedSuccess = true) { const before = await wire(); const child = await client(role, operation, label); const result = await child.done; const after = await wire(); result.providerTokenPosts = after.length - before.length; result.providerTokenStatuses = after.slice(before.length); save(); ensure(result.code === (expectedSuccess ? 0 : 1) && !result.timedOut && !result.spawnError, 'UNEXPECTED_CLIENT_OUTCOME'); const entries = result.events.at(-1); ensure(entries?.event === 'end', 'CLIENT_FINAL_RECEIPT_MISSING'); ensure(result.providerTokenPosts === (entries.loginEntries + entries.refreshEntries), 'DRIVER_WIRE_COUNT_MISMATCH'); return result; }
        if (bootstrapRetirement) {
            const before = {...fixture.report.counters};
            const first = await phase('A', 'login', 'bootstrap-owner-before');
            check('BOOTSTRAP-OWNER-BEFORE', true, checkOwnerLogin(first, before, fixture.report.counters));
            check('BOOTSTRAP-ADMIN-RETIRED', true, await fixture.retireBootstrap());
            const after = {...fixture.report.counters};
            const second = await phase('B', 'login', 'bootstrap-owner-after');
            const renewed = checkOwnerLogin(second, after, fixture.report.counters);
            const counts = await fixture.confirmBootstrapRetired();
            check('BOOTSTRAP-OWNER-AFTER', true, {...renewed, sameBoundOwner:true, counts});
            if(recoverOwner){
                const {rehearseOwnerSessionRecovery}=await import('./native-owner-recovery-rehearsal.mjs');
                await rehearseOwnerSessionRecovery({fixture,root:runtimeRoot,runId,operatorPath:recoveryOperator.operatorPath,
                    revalidateOperator:()=>recoveryOperator.revalidate(),phaseTool:join(app,'scripts/recover-native-owner.mjs'),
                    stopOwnedJava,expectedWrapperPid:wrapper.child.pid,check,capacity:()=>resource('provider_offline_recovery',policy.provider),
                    staleClient:()=>phase('A','restore','recovery-revoked-client',false),
                    wrapperActive:()=>children.has(wrapper.child)&&wrapper.child.exitCode===null&&
                        wrapper.child.signalCode===null&&!existsSync(cancellationFile)});
            }
        } else {
        const first = await phase('A', 'login', 'login-A');
        const write = first.events.find(e => e.event === 'api_write');
        ensure(write, 'AUTHENTICATED_WRITE_NOT_OBSERVED');
        const validated = first.events.find(e => e.event === 'driver_validated');
        check('NK02-03', validated?.fitsProtectedRecord === true && first.events.some(e => e.event === 'session_admitted'), { recordBytes: validated?.recordBytes, refreshBytes: validated?.refreshBytes });
        check('NK04-binding', write.anonymousStatus === 401 && write.wrongEpochStatus === 409);
        config.roomId = write.roomId;
        config.work = { threadId: write.threadId, body: { prompt: 'Bounded native closed-client mock work', mode: 'panel', selection: 'manual', participants: [{ modelId: 'mock-alpha', label: 'Lab', role: 'Summarize' }], limits: { maxConcurrent: 1, maxInvocations: 1, rounds: 1, maxDepth: 0, maxOutputTokens: 512, timeoutMs: 120000, maxRetries: 0, budgetUsd: 0 }, requestKey: `native-${runId}` } };
        writeConfig();
        await phase('B', 'login', 'login-B');
        const cold = await phase('A', 'restore', 'cold-A');
        check('NK06', cold.events.some(e => e.event === 'driver_validated' && e.rotated === true) && cold.events.at(-1)?.refreshEntries === 1 && cold.events.at(-1)?.loginEntries === 0);
        const hold = await client('A', 'hold', 'lease-owner');
        await hold.event(e => e.event === 'barrier' && e.name === 'lease_held');
        const competitor = await phase('A', 'restore', 'lease-loser', false);
        fixture.release('A', 'lease_held');
        const heldResult = await hold.done;
        check('NK05', competitor.events.at(-1)?.driverCount === 0 && competitor.providerTokenPosts === 0 && heldResult.code === 0 && heldResult.events.some(e => e.event === 'lease_owner_record_preserved' && e.unchanged === true));
        // Both contenders are fresh engines. Winner keeps the byte lease until loser
        // exits; a sequential pair of successful rotations is not accepted here.
        const competitionWire = await wire();
        const contenders = await Promise.all([client('B', 'compete', 'cold-competitor-1'), client('B', 'compete', 'cold-competitor-2')]);
        await Promise.all(contenders.map(c => c.event(e => e.event === 'barrier' && e.name === 'cold_start')));
        fixture.release('B', 'cold_start');
        let loser;
        while (!loser) {
            loser = contenders.find(c => c.receipt.result === 'CLOSED');
            if (!loser)
                await delay(100);
        }
        ensure(loser.receipt.code === 1 && loser.events.at(-1)?.driverCount === 0, 'COMPETITOR_DID_NOT_REFUSE_BEFORE_DRIVER');
        fixture.release('B', 'lease_held');
        const results = await Promise.all(contenders.map(c => c.done));
        const competitionAfter = await wire();
        check('NK07', results.filter(r => r.code === 0).length === 1 && competitionAfter.length - competitionWire.length === 1, { actualProviderTokenPosts: competitionAfter.length - competitionWire.length });
        await phase('state', 'login', 'bad-state-control');
        check('NK08', fixture.report.counters.badStateResponses === 1);
        const nonce = await phase('nonce', 'login', 'wrong-nonce', false), owner = await phase('owner', 'login', 'wrong-owner', false);
        fixture.correctNonceControl();
        const nonceControl = await phase('nonce', 'login_control', 'nonce-correct-control'), ownerControl = await phase('owner', 'login_control', 'owner-correct-control');
        check('NK09-refusal', nonce.events.some(e => e.event === 'auth_refused' && e.code === 'browser_authorization') && owner.events.some(e => e.event === 'auth_refused' && e.code === 'signed_token_validation') && !nonce.events.some(e => e.event === 'session_admitted') && !owner.events.some(e => e.event === 'session_admitted') && nonce.providerTokenStatuses[0] === 200 && owner.providerTokenStatuses[0] === 200 && ['nonce', 'owner'].every(role => fixture.report.checks.filter(c => c.role === role && c.browserReference === 'COMPLETED').length === 2) && nonceControl.events.some(e => e.event === 'session_admitted') && ownerControl.events.some(e => e.event === 'session_admitted'), { predicateAttribution: 'Real provider200 and completed callback; single mutation and corrected controls on the same registrations. Final attribution awaits independent review.' });
        await phase('pending', 'login', 'pending-login');
        const ackLoss = await phase('pending', 'refresh_ack_loss', 'pending-ack-loss', false);
        ensure(validateRefreshAckPhase(ackLoss, 'loss'), 'SDK_REFRESH_ACK_LOSS_UNCONFIRMED');
        const ackRestart = await phase('pending', 'ack_restart', 'pending-ack-restart', false);
        ensure(validateRefreshAckPhase(ackRestart, 'restart', ackLoss), 'SDK_REFRESH_ACK_RESTART_UNCONFIRMED');
        const freshLogin = await phase('pending', 'login', 'pending-fresh-login');
        check('NK10-sdk-refresh-ack-loss', validateRefreshAckPhase(freshLogin, 'login', ackRestart), {
            fault: 'Validated SDK refresh result withheld before the session could persist it',
            refreshPostStatuses: ackLoss.providerTokenStatuses,
            coldRestartTokenPosts: ackRestart.providerTokenPosts,
            freshLoginPostStatuses: freshLogin.providerTokenStatuses,
            wireLevelResponseLoss: 'NOT_RUN',
        });
        const beforeCut = await wire();
        const cut = await client('pending', 'pending_cut', 'pending-cut');
        await cut.event(e => e.event === 'barrier' && e.name === 'pending_before_refresh');
        cut.child.kill();
        await cut.done;
        const afterCut = await wire();
        const interrupted = await phase('pending', 'restore', 'pending-restart', false);
        check('NK10-marker-cut', interrupted.events.at(-1)?.driverCount === 0 && interrupted.providerTokenPosts === 0 && afterCut.length === beforeCut.length && cut.events.some(e => e.event === 'protected_readback' && e.phase === 'rotating'), { liveLostResponse: 'NOT_RUN', actualCutProviderTokenPosts: afterCut.length - beforeCut.length });
        const admitted = await phase('A', 'admit', 'work-admit');
        const run = admitted.events.find(e => e.event === 'run_receipt');
        ensure(run, 'RUN_NOT_ADMITTED');
        // Every prior engine has emitted close/readback and reached OS-process exit.
        ensure(children.size === 1 && children.has(wrapper.child), 'NATIVE_CLIENTS_STILL_RUNNING');
        report.clientsClosedAt = performance.now();
        const stillPending = await fixture.readback();
        ensure(stillPending.runs.some(r => r.id === run.runId && r.state !== 'completed') && fixture.report.checks.some(c => c.mock === 'ENTERED_RESPONSE_BARRIER' && c.at < report.clientsClosedAt), 'MOCK_COMPLETION_NOT_CAUSALLY_AFTER_CLIENT_CLOSE');
        fixture.releaseMock();
        let completed;
        const workEnd = Date.now() + 30000;
        while (Date.now() < workEnd) {
            const read = await fixture.readback();
            completed = read.runs.find(r => r.id === run.runId && r.state === 'completed');
            if (completed)
                break;
            await delay(100);
        }
        ensure(completed, 'CLOSED_CLIENT_WORK_DID_NOT_COMPLETE');
        const beforeRetry = await fixture.readback();
        const retry = await phase('B', 'reconnect', 'cold-retry-B');
        const afterRetry = await fixture.readback();
        check('NK13', retry.events.some(e => e.event === 'run_receipt' && e.runId === run.runId && e.state === 'completed') && JSON.stringify(beforeRetry.counts) === JSON.stringify(afterRetry.counts) && beforeRetry.invocations === 1 && afterRetry.invocations === 1 && afterRetry.counts.runs === 1 && afterRetry.counts.requests === 1 && afterRetry.counts.usage === 1 && afterRetry.counts.messages >= 2, { beforeRetry, afterRetry });
        const logout = await phase('A', 'logout', 'logout-A');
        const peer = await phase('B', 'restore', 'peer-after-logout');
        check('NK11-12-local-grant', peer.code === 0 && logout.events.some(e => e.event === 'raw_server_stream_closed_after_logout'), { idpCleanup: 'NOT_RUN' });
        const outage = await client('B', 'outage', 'introspection-unavailable');
        await outage.event(e => e.event === 'barrier' && e.name === 'idp_unavailable');
        const beforeOutage = await fixture.readback();
        await fixture.disableIntrospectionClient();
        fixture.release('B', 'idp_unavailable');
        const outageResult = await outage.done;
        const afterOutage = await fixture.readback();
        check('NK04-provider-refusal', outageResult.code === 0 && outageResult.events.some(e => e.event === 'introspection_unavailable' && e.status === 401) && beforeOutage.counts.rooms === afterOutage.counts.rooms, { fault: 'Actual confidential introspection client disabled. Whole-IdP process crash NOT_RUN.' });
        }
        report.status = 'PARTIAL_COMPONENT_CHECKS_COMPLETE';
    }
}
catch (error) {
    report.status = error.message === 'RESOURCE_FLOOR_REFUSED' ? 'NOT_STARTED_RESOURCE_FLOOR' : 'FAILED_OR_INCOMPLETE';
    report.failureCode = /^[A-Z0-9_-]+$/.test(error.message) ? error.message : 'SAFE_STAGE_FAILURE';
    process.exitCode = 1;
}
finally {
    for (const child of children) {
        if (child !== wrapper?.child)
            child.kill();
    }
    // Wait for owned client process handles before touching their targets/leases.
    const deadline = Date.now() + 15000;
    while ([...children].some(c => c !== wrapper?.child) && Date.now() < deadline)
        await delay(100);
    report.nativeClientsQuiescent = ![...children].some(c => c !== wrapper?.child);
    if (!report.nativeClientsQuiescent) {
        report.status = 'FAILED_OR_INCOMPLETE';
        report.failureCode ??= 'OWNED_NATIVE_CLIENT_DID_NOT_EXIT';
        process.exitCode = 1;
    }
    try {
        await fixture?.close({ clientsQuiescent: report.nativeClientsQuiescent });
    }
    catch {
        report.fixtureCleanup = 'UNCONFIRMED';
        process.exitCode = 1;
    }
    if (fixture && bootstrapRetirement)
        report.bootstrapCleanup = {realmDisposition:fixture.report.realmDisposition, stages:fixture.report.cleanupSteps, status:fixture.report.cleanup, binding:fixture.report.bootstrapBinding};
    if (fixture && !bootstrapRetirement)
        report.fixtureSql = { schema: fixture.report.sessionSchema, limits: fixture.report.sqlObserverLimits, before: fixture.report.sessionBefore, after: fixture.report.sessionAfter, proof: fixture.report.sessionProof, control: fixture.report.authSessionControl };
    if (wrapper) {
        try {
            await stopFixtureProcesses();
        }
        catch {
            report.ownedProcessCleanup = 'UNCONFIRMED';
            process.exitCode = 1;
        }
    }
    if (clientLauncher && clientConfig) {
        report.credentialCleanup = [];
        for (const role of Object.keys(clientConfig.pairings)) {
            try {
                const cleanup = await clientLauncher(role, 'cleanup', `cleanup-${role}`);
                const outcome = await cleanup.done;
                const absent = outcome.code === 0 && outcome.events.some(e => e.event === 'credential_absent');
                report.credentialCleanup.push({ role, absent });
                if (!absent)
                    process.exitCode = 1;
            }
            catch {
                report.credentialCleanup.push({ role, absent: false });
                process.exitCode = 1;
            }
            save();
        }
    }
    if(recoverOwner&&runtimeRoot&&existsSync(join(runtimeRoot,'owner-recovery'))){
        try{
            const {authorityDisposition}=await import('./native-owner-recovery-permit.mjs');
            const path=join(runtimeRoot,'owner-recovery');
            const disposition=authorityDisposition({authorityIntent:existsSync(join(path,'temporary-operator.json')),
                creationConfirmed:existsSync(join(path,'offline-admin-created.json')),
                retirementConfirmed:report.cases.some(row=>row.id==='OWNER-RECOVERY-AUTHORITY-RETIRED'&&row.result==='PASS'),
                isolatedProcessesClosed:report.ownedProcessesClosed===true});
            report.recoveryAuthorityDisposition=disposition;
            writeFileSync(join(path,'authority-disposition.json'),JSON.stringify(disposition)+'\n',{flag:'wx',mode:0o600});
            if(disposition.status==='TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED')process.exitCode=1;
        }catch{report.authorityDispositionUnconfirmed=true;process.exitCode=1;}
    }
    report.fixtureSetupAttempted = fixtureSetupAttempted;
    report.cleanup = !wrapper ? 'NO_PROVIDER_SPAWNED' : !fixtureSetupAttempted
        ? (report.ownedProcessesClosed ? 'OWNED_PROCESSES_CLOSED_BEFORE_NATIVE_FIXTURE' : 'UNCONFIRMED')
        : (fixture && report.ownedProcessesClosed && report.fixtureCleanup !== 'UNCONFIRMED' && report.credentialCleanup?.every(row => row.absent) ? 'OWNED_FIXTURE_CLOSED' : 'UNCONFIRMED');
    const sourceInspection=await inspectFrozenFiles(Object.entries(report.inputs??{}).map(([file,digest])=>[join(app,file),digest]));
    report.sourceDrift=sourceInspection.drift;
    report.sourceUnavailable=sourceInspection.unavailable;
    const allCompiled={...report.compiledBackend,...Object.fromEntries((report.backendCorrespondence?.frozenOutputs??[]).map(item=>[item.path,item.sha256]))};
    const compiledInspection=await inspectFrozenFiles(Object.entries(allCompiled).map(([file,digest])=>[join(app,file),digest]));
    const binaryInspection=await inspectFrozenFiles(binaryHashes);
    report.compiledDrift=compiledInspection.drift;
    report.compiledUnavailable=compiledInspection.unavailable;
    report.binaryDrift=binaryInspection.drift;
    report.binaryUnavailable=binaryInspection.unavailable;
    if(recoveryOperator){
        try{await recoveryOperator.revalidate();report.recoveryOperator.verifiedAtFinish=true;}
        catch{report.recoveryOperator.verifiedAtFinish=false;report.status='FAILED_OR_INCOMPLETE';
            report.failureCode??='RECOVERY_OPERATOR_SOURCE_OR_RUNTIME_DRIFT';process.exitCode=1;}
    }
    if ([...report.sourceDrift,...report.sourceUnavailable,...report.compiledDrift,...report.compiledUnavailable,...report.binaryDrift,...report.binaryUnavailable].length){
        report.status='FAILED_OR_INCOMPLETE';
        report.failureCode??='FROZEN_FILE_DRIFT_OR_UNAVAILABLE';
        process.exitCode = 1;
    }
    if (artifactRefused) {
        report.status = 'FAILED_OR_INCOMPLETE';
        report.failureCode = 'ARTIFACT_GUARD_REFUSED';
        process.exitCode = 1;
    }
    if (report.spawns.some(item => item.timedOut || item.spawnError || item.diagnosticSuppressed)) {
        report.status = 'FAILED_OR_INCOMPLETE';
        report.failureCode ??= 'OWNED_PROCESS_LIMIT_OR_SPAWN_FAILURE';
        process.exitCode = 1;
    }
    report.finished = new Date().toISOString();
    save();
    console.log(`${report.status} ${folder}`);
}
