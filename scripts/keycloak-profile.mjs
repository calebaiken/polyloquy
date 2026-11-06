// Exact Keycloak version exercised by scripts/verify-keycloak.mjs.
// These builders contain no credentials and perform no network operations.
export const keycloakVersion = '26.8.2';
export const apiClientId = 'polyloquy-api';
const flow = 'polyloquy-owner-mfa';
const execution = (authenticator, priority, authenticatorConfig) => ({
  authenticator, priority, requirement: 'REQUIRED', authenticatorFlow: false,
  ...(authenticatorConfig ? { authenticatorConfig } : {}),
});

export function realmProfile(realm) {
  if (!/^[a-z][a-z0-9-]{2,79}$/.test(realm) || realm === 'master') throw Error('Invalid dedicated realm name');
  return {
    realm, enabled: true, sslRequired: 'all', registrationAllowed: false,
    registrationEmailAsUsername: false, loginWithEmailAllowed: false,
    duplicateEmailsAllowed: false, resetPasswordAllowed: false,
    editUsernameAllowed: false, rememberMe: false,
    bruteForceProtected: true, permanentLockout: false, failureFactor: 5,
    waitIncrementSeconds: 60, maxFailureWaitSeconds: 900,
    minimumQuickLoginWaitSeconds: 60, quickLoginCheckMilliSeconds: 1000,
    maxDeltaTimeSeconds: 43200, defaultSignatureAlgorithm: 'RS256',
    accessTokenLifespan: 300, accessCodeLifespan: 60,
    ssoSessionIdleTimeout: 86400, ssoSessionMaxLifespan: 2592000,
    clientSessionIdleTimeout: 86400, clientSessionMaxLifespan: 2592000,
    revokeRefreshToken: true, refreshTokenMaxReuse: 0,
    otpPolicyType: 'totp', otpPolicyAlgorithm: 'HmacSHA1',
    otpPolicyDigits: 6, otpPolicyPeriod: 30, otpPolicyLookAheadWindow: 1,
    otpPolicyCodeReusable: false,
    passwordPolicy: 'length(16) and notUsername(undefined)',
    eventsEnabled: true, eventsExpiration: 604800,
    adminEventsEnabled: true, adminEventsDetailsEnabled: false,
    attributes: { 'acr.loa.map': JSON.stringify({ '1': 1, '2': 2 }) },
    browserFlow: flow,
    // No cookie/IdP/passkey alternatives: each code flow requires password then OTP.
    // The standard LoA conditions report achieved assurance, never a hardcoded claim.
    authenticatorConfig: [1, 2].map(level => ({ alias: `polyloquy-loa-${level}`, config: {
      'loa-condition-level': String(level), 'loa-max-age': '0',
    } })),
    authenticationFlows: [
      { alias: flow, providerId: 'basic-flow', topLevel: true, builtIn: false,
        authenticationExecutions: [1, 2].map((level, priority) => ({
          flowAlias: `${flow}-${level}`, authenticatorFlow: true,
          requirement: 'CONDITIONAL', priority,
        })) },
      ...[1, 2].map(level => ({ alias: `${flow}-${level}`, providerId: 'basic-flow', topLevel: false, builtIn: false,
        authenticationExecutions: [
          execution('conditional-level-of-authentication', 0, `polyloquy-loa-${level}`),
          execution(level === 1 ? 'auth-username-password-form' : 'auth-otp-form', 1),
        ],
      })),
    ],
  };
}

export function ownerScope() {
  return { name: 'polyloquy:owner', protocol: 'openid-connect', attributes: {
    'include.in.token.scope': 'true', 'display.on.consent.screen': 'false',
  }, protocolMappers: [{ name: 'polyloquy-api-audience', protocol: 'openid-connect',
    protocolMapper: 'oidc-audience-mapper', config: {
      'included.client.audience': apiClientId,
      'access.token.claim': 'true', 'id.token.claim': 'false', 'introspection.token.claim': 'true',
    } }] };
}

export function installationClient(clientId, redirectUri) {
  if (!/^polyloquy-device-[a-zA-Z0-9_-]{16,80}$/.test(clientId)) throw Error('Invalid installation client ID');
  const redirect = new URL(redirectUri);
  // Windows alpha spike only. iOS callback registration needs actual platform validation.
  if (redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' || !redirect.port ||
      redirect.pathname !== '/callback' || redirect.search || redirect.hash || redirect.username || redirect.password)
    throw Error('Register one exact Windows loopback callback');
  return { clientId, enabled: true, protocol: 'openid-connect', publicClient: true,
    standardFlowEnabled: true, implicitFlowEnabled: false, directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false, frontchannelLogout: false, fullScopeAllowed: false,
    consentRequired: false, redirectUris: [redirect.href], webOrigins: [],
    defaultClientScopes: ['basic', 'acr', 'polyloquy:owner'], optionalClientScopes: [],
    attributes: { 'pkce.code.challenge.method': 'S256', 'minimum.acr.value': '2',
      'default.acr.values': '2', 'access.token.lifespan': '300',
      'post.logout.redirect.uris': new URL('/logout-callback', redirect.origin).href,
      'client.session.idle.timeout': '86400', 'client.session.max.lifespan': '2592000',
      'standard.token.exchange.enabled': 'false', 'oauth2.device.authorization.grant.enabled': 'false',
      'oidc.ciba.grant.enabled': 'false', 'oauth2.jwt.authorization.grant.enabled': 'false',
      'backchannel.logout.session.required': 'true', 'backchannel.logout.revoke.offline.tokens': 'true',
    } };
}

export function introspectionClient() {
  return { clientId: apiClientId, enabled: true, protocol: 'openid-connect', publicClient: false,
    clientAuthenticatorType: 'client-secret', standardFlowEnabled: false,
    implicitFlowEnabled: false, directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false, fullScopeAllowed: false, redirectUris: [], webOrigins: [],
    defaultClientScopes: [], optionalClientScopes: [], attributes: {
      'standard.token.exchange.enabled': 'false', 'oauth2.device.authorization.grant.enabled': 'false',
      'oidc.ciba.grant.enabled': 'false', 'oauth2.jwt.authorization.grant.enabled': 'false',
    } };
}
