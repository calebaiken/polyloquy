import assert from 'node:assert/strict';
import test from 'node:test';
import {ownerOtpCredentialId, parseNativeLoginForm} from '../scripts/native-keycloak-forms.mjs';

const issuer = 'http://127.0.0.1:18181/realms/synthetic';
const clientId = 'synthetic-installation-b';
const credential = '10000000-0000-4000-8000-000000000001';
const different = '20000000-0000-4000-8000-000000000002';
const action = issuer + '/login-actions/authenticate?session_code=s&execution=e&client_id=' + clientId + '&tab_id=t';
const selector = '<input id="selectedCredentialId" type="hidden" name="selectedCredentialId" value="' + credential + '">';
const otp = '<input id="otp" name="otp" type="text" autocomplete="one-time-code">';

function form(fields, target = action, id = 'kc-otp-login-form') {
    return '<form id="' + id + '" action="' + target.replaceAll('&', '&amp;') + '" method="post">' + fields + '</form>';
}
function parse(html, stage = 'otp', enrolledOtpId = credential) {
    return parseNativeLoginForm(html, {issuer, clientId, stage, enrolledOtpId});
}

test('the Keycloak 26.8.2 single-credential OTP form submits only the trusted owner selector', () => {
    const metadata = [{type: 'password', id: different}, {type: 'otp', id: credential}];
    assert.deepEqual(parse(form(selector + otp), 'otp', ownerOtpCredentialId(metadata)), {
        action, body: {selectedCredentialId: credential},
    });
});

test('owner metadata requires exactly one identifiable enrolled OTP credential', () => {
    for (const rows of [undefined, {}, [], [{type: 'password', id: credential}],
        [{type: 'otp', id: ''}], [{type: 'otp', id: credential + '\n'}],
        [{type: 'otp', id: credential}, {type: 'otp', id: different}]]) {
        assert.throws(() => ownerOtpCredentialId(rows), {message: 'Native fixture refused: owner_otp_metadata'});
    }
});

test('the enrolled OTP selector is mandatory, unique, hidden and equal to trusted metadata', () => {
    for (const controls of ['', selector.replace(credential, ''), selector.replace(credential, different),
        selector.replace('type="hidden"', 'type="text"'), selector + selector,
        selector + '<input type="hidden" name="mode" value="manual">']) {
        assert.throws(() => parse(form(controls + otp)), /^Error: Native fixture refused: (enrolled_otp_binding|duplicate_form_field)$/);
    }
    assert.throws(() => parse(form(selector + otp), 'otp', ''), /enrolled_otp_binding/);
    assert.throws(() => parse(form(selector + otp.replace('type="text"', 'type="hidden"'))), /enrolled_otp_form/);
});

test('the selector is scoped to the current client and the exact enrolled OTP action', () => {
    const markup = form(selector + otp);
    for (const changed of [
        markup.replace('/authenticate?', '/required-action?'),
        markup.replace('kc-otp-login-form', 'unrelated-form'),
        markup.replace('/realms/synthetic/', '/realms/different/'),
        markup.replace('127.0.0.1:18181', '127.0.0.1:18182'),
        markup.replace(clientId, 'another-installation'),
        markup.replace('method="post"', 'method="get"'),
        markup.replace('tab_id=t', 'tab_id=t&amp;client_id=' + clientId),
    ]) assert.throws(() => parse(changed), /Native fixture refused/);
});

test('password and enrollment retain their original hidden fields and reject a credential selector', () => {
    const password = '<input name="password" type="password"><input name="credentialId" type="hidden" value="">';
    const enrollment = '<input name="totpSecret" type="hidden" value="synthetic"><input name="totp" type="text">';
    const enrollAction = action.replace('/authenticate?', '/required-action?');
    assert.deepEqual(parse(form(password), 'password').body, {credentialId: ''});
    assert.deepEqual(parse(form(enrollment, enrollAction), 'enrollment').body, {totpSecret: 'synthetic'});
    assert.throws(() => parse(form(password + selector), 'password'), /unknown_hidden_authority/);
    assert.throws(() => parse(form(enrollment + selector, enrollAction), 'enrollment'), /unknown_hidden_authority/);
});
