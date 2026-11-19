# Native enrollment verification

The Windows-hosted client tests used the registration and claim API from the approved E1 design. The independently reviewed increment adds operator export of pending setup and enrollment from the shared Flutter client. It is based on `e1c4e34`.

| Check | Observed result |
|---|---|
| Flutter suite | 68 passed, including the enrollment screen, cancellation, lost responses, malformed confirmations, existing sign-in, and client synchronization. |
| Dart to Node over loopback | The owner issued and delivered an invitation. The Dart client submitted one claim, verified its ordinary session and loaded state. SQLite recorded one consumption event and one new active grant. Audit records excluded the invitation ticket and both synthetic access tokens. |
| Server enrollment and setup export | 22 of 22 passed with localhost networking. The initial sandbox run passed 11 of 22. Protected requests received 401 and two tests reached their scheduling deadlines. |
| Analysis and build | Flutter analysis, strict TypeScript typechecking and the server compiler exited successfully. |
| Independent review | 9.0/10 within this component. An independent Dart probe observed a valid receipt, an explicit refusal and cancellation before sending. A separate SQLite probe checked expiry at the exact deadline, public setup export, one new grant and refusal to re-export a consumed reservation. All 12 reviewed source and test files matched before and after those checks. |

The cross-process test used a synthetic signed identity service, a synthetic registration adapter, an injected login driver and an in-memory credential store. Installed browser sign-in, Windows Credential Manager in the installed flow, real provider administration, owner recovery, iPhone and Linux need their own acceptance runs.

A subsequent Windows run repeated the claim against the same signed loopback API using a fresh Windows Credential Manager test item. A second session reopened the protected record and verified the binding. Local sign-out removed the item and a separate open confirmed its absence. Both this test and its in-memory control passed. The browser and identity provider were still synthetic. The unsigned 0.1.1 installer was tested separately through fresh installation, upgrade, native enrollment form interaction and uninstall. [Windows installer verification](../packaging/windows/README.md).

## November 19 regression

At `91455a5364bcbde53959a6bcfb1b43c0295dab9a`, all 69 Flutter tests passed in one serial run. This included Windows Credential Manager enrollment, reopen and sign-out, and the two-client test against an independent Node/SQLite runtime. The production web build completed. The respective log SHA-256 digests are `9c763409a9d4e10ab3cd44284ede65cf7c019105d8771256d0c5d8646c29e9a1` and `78c96006506b578bdcc6e81fa443106d055aa813239f62be727b1589eaec96a2`.

All 240 backend tests passed across the 28 registered test files. Each file ran in a fresh Node process and a Windows job capped at 512 MiB for its entire process tree. Peak job commit was 359.41 MiB. Independent readback checked the source hashes, each terminal TAP log and each process tree. It found zero failures, skips, cancellations, pending tests or surviving workers. The aggregate receipt is `docs/local/native-claim-validation/server-capped-slices-v1/complete.json`, SHA-256 `522b06ae5981f521a9bb64bae0078218299f2b65cb2efd78bfeb8d1752ea0c52`.

The earlier single-command backend run ended before its terminal summary, after 51 passing rows and three failures. Two allocation errors appeared in that log. All three affected files subsequently passed in fresh processes, including the WAL crash-recovery test.

The local evidence directory is `docs/local/native-claim-validation`. The independent receipt is `independent-review.json`, SHA-256 `e8c73265d510ee1963c2ad92aee613a3811c9eb6a6a2babaf0bb2533c25e772e`. The two initial independent probe setup failures are retained there.
