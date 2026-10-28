# Primary implementation references

Consulted during foundation implementation, 2026-10-27 (America/New_York):

- [Node SQLite API](https://nodejs.org/api/sqlite.html): DatabaseSync, statements, transactions, and runtime considerations. Code tested against the installed Node 24.17.0 API; generic documentation may describe newer releases.
- [Fastify server](https://fastify.dev/docs/latest/Reference/Server/): server configuration and local HTTP lifecycle.
- [Fastify static](https://github.com/fastify/fastify-static): Fastify 5 compatibility; patched 10.1.8 selected after npm audit flagged version 8.
- [Vite guide](https://vite.dev/guide/): development proxy and production frontend bundling.

Provider-specific official references and contract limitations are documented in PROVIDERS.md. No real model availability, prices, account access or live provider success is inferred from these documentation pages.
