// Closed form contract for the disposable, injected Keycloak browser fixture.
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const validId = id => typeof id === 'string' && id.length === 36 && uuid.test(id);
const ensure = (condition, code) => {
    if (!condition) throw new Error('Native fixture refused: ' + code);
};
const unescape = value => value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>');
function attributes(source) {
    const result = Object.create(null);
    for (const match of source.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const name = match[1].toLowerCase();
        ensure(!Object.hasOwn(result, name), 'duplicate_form_attribute');
        result[name] = unescape(match[2] ?? match[3]);
    }
    return result;
}

export function ownerOtpCredentialId(metadata) {
    ensure(Array.isArray(metadata) && metadata.length <= 16, 'owner_otp_metadata');
    const otp = metadata.filter(item => item?.type === 'otp');
    ensure(otp.length === 1 && validId(otp[0].id), 'owner_otp_metadata');
    return otp[0].id;
}

export function parseNativeLoginForm(html, {issuer, clientId, stage, enrolledOtpId}) {
    const requiredField = {password: 'password', enrollment: 'totpSecret', otp: 'otp'};
    ensure(Object.hasOwn(requiredField, stage), 'unknown_form_stage');
    const realm = new URL(issuer);
    const authenticate = realm.pathname + '/login-actions/authenticate';
    const requiredAction = realm.pathname + '/login-actions/required-action';
    for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
        const form = attributes(match[1]);
        const inputs = [...match[2].matchAll(/<input\b([^>]*)>/g)].map(item => attributes(item[1]));
        if (!inputs.some(input => input.name === requiredField[stage])) continue;
        ensure(form.method?.toLowerCase() === 'post' && typeof form.action === 'string', 'form_post_action');
        const action = new URL(form.action, issuer);
        ensure(action.origin === realm.origin && [authenticate, requiredAction].includes(action.pathname) &&
            !action.username && !action.password && !action.hash, 'form_action');
        const query = action.searchParams;
        ensure([...query.keys()].every(key => ['session_code', 'execution', 'client_id', 'tab_id', 'client_data'].includes(key)) &&
            [...new Set(query.keys())].every(key => query.getAll(key).length === 1) &&
            query.get('client_id') === clientId && ['session_code', 'execution', 'tab_id'].every(key => query.get(key)), 'form_query_binding');
        const named = inputs.filter(input => input.name);
        ensure(new Set(named.map(input => input.name)).size === named.length, 'duplicate_form_field');
        const hidden = named.filter(input => input.type?.toLowerCase() === 'hidden');
        if (stage === 'otp') {
            ensure(form.id === 'kc-otp-login-form' && action.pathname === authenticate &&
                named.some(input => input.name === 'otp' && input.type === 'text'), 'enrolled_otp_form');
            ensure(hidden.length === 1 && hidden[0].name === 'selectedCredentialId' &&
                validId(enrolledOtpId) &&
                hidden[0].value === enrolledOtpId, 'enrolled_otp_binding');
        } else {
            ensure(!named.some(input => input.name === 'selectedCredentialId') &&
                hidden.every(input => ['credentialId', 'totpSecret', 'mode', 'userLabel'].includes(input.name)), 'unknown_hidden_authority');
        }
        return {action: action.href, body: Object.fromEntries(hidden.map(input => [input.name, input.value ?? '']))};
    }
    throw new Error('Native fixture refused: expected_form');
}
