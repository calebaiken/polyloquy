# Security design approval record

On 2026-10-28 the human owner explicitly selected **“Approve the proposed E1 design”** in response to the in-chat approval request for local implementation and isolated testing of [ALPHA_SECURITY_DESIGN.md](ALPHA_SECURITY_DESIGN.md).

Approved document SHA256: `ca757686109b93b356aadfa8b7ecbccf9065079f9f9e4ab4da6b395e9e73df66`.

The request named self-hosted Keycloak/PostgreSQL, one owner with MFA, PKCE system-browser login, per-installation registrations, rotated sessions and immediate local device revocation. The independent approval-readiness review scored 9.1/10 with no blocking design findings; it did not establish implemented security or platform acceptance.

This approves the proposed local security implementation and isolated tests. It does **not** approve public exposure, paid infrastructure, subscriptions, credential acquisition or broader external-tool powers. Material changes outside the approved design require another review/approval as appropriate. Actual IdP, Linux and native-device tests remain acceptance gates.
