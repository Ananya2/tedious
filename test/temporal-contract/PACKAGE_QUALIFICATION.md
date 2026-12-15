# AB#51034: internal temporal package qualification

This produces a **local, private candidate**, not an upstream release or a
registry publication. Qualification is bound to the exact source, artifact and
execution receipt. The [2026-12-16 installed live follow-up](../../TEMPORAL_BASELINE_EVIDENCE.md#2026-12-16-ist--ab51034-pr-8-installed-live-follow-up)
records the clean locked build and bounded Windows/Ubuntu-container installed
SQL Server 2022/2025 checks. Separate human approval for private delivery or
promotion remains pending. This does not establish a drop-in node-mssql/Prisma
integration or full release qualification.

## Build and identity

From the fork root, with Node >=22, npm, Git and tar available:

```text
node test/temporal-contract/package-candidate.js <new-output-directory>
```

The script archives the current commit, applies a recorded binary-safe diff
for source and validation inputs, installs the locked dependencies with lifecycle
scripts disabled, runs lint/types, units and the normal JS/declaration build,
and packs the normal npm payload. A private temporary Git index captures the
tracked tests and new qualification fixtures without changing the user index.
Untracked production inputs are rejected. The public CI test configuration is
copied for archive type checks; no developer's ignored configuration is copied.
No registry credentials, SQL credentials or developer source links enter the
package. Source tests and node_modules are excluded by the existing npm rules.

The generated manifest changes only the candidate version, `private: true`
and `gitHead`. The version includes the source commit and, if needed, a source
patch digest. A patched candidate is **not** represented by `gitHead` alone:
retain `candidate.json` and `source.patch` alongside the tarball.
The development version and dependency declarations in the repository are
not changed. Existing licenses and attribution remain in the payload.

The script verifies that applying the byte-preserving patch reproduces the
captured Git tree, repeats the build and pack and requires byte-identical
tarballs, and verifies that the commit and captured input tree did not change.
Use an output directory outside the checkout.
`candidate.json` records SHA-256, SHA-512 SRI, package file inventory, dependency
declarations, installed runtime dependency tree, source/lockfile/patch identity,
toolchain versions, platform and explicitly completed build gates.
Repeatability on one toolchain is not a claim of cross-toolchain reproducibility.

### Historical clean-install blocker and explicitly limited mode

On 2026-12-04 the configured npm feed returned 404 for the lockfile's
release-tool dependency `npm@11.21.3`. Direct registry access failed TLS
negotiation on both the Windows host and an isolated Linux client. System CA
trust did not resolve it. No TLS verification was disabled, dependency version
was substituted or lockfile entry rewritten.

The default packaging command fails on this error; it never silently falls
back. For a local evaluation candidate only:

```text
node test/temporal-contract/package-candidate.js <new-output-directory> --existing-toolchain
```

This explicit mode performs a clean locked **runtime** installation in the
archive, but runs lint, units and both builds with the existing checkout
toolchain. It verifies the source patch and records installed and locked
toolchain versions, including any mismatch.
The receipt sets `cleanLockedDevelopmentInstall: false` and states that full
qualification is blocked. Do not promote this receipt to a clean full build.
The later PR #8 receipt passed the default command using lock-verified cached
bytes for the unavailable package. This establishes that recorded clean locked
build, not restored feed access or installed live qualification. A new candidate
must pass the default command with its own exact receipt, using an available
feed or verified cache, before clearing its clean-build gate.

## Installed consumers

Install the tarball into an empty consumer directory, not into this checkout
and not through a source-directory dependency. Keep the resulting lockfile.
Use lifecycle scripts disabled and rerun `npm ci` to verify the locked install.
Pin the wrapper fixture to `mssql@12.8.1` and TypeScript to `6.0.3`.

The consumer manifest must declare the exact tarball as `tedious` and force
the wrapper to use that same dependency:

```json
{
  "private": true,
  "dependencies": {
    "tedious": "file:<relative-path-to-candidate.tgz>",
    "mssql": "12.8.1"
  },
  "devDependencies": { "typescript": "6.0.3" },
  "overrides": { "mssql": { "tedious": "$tedious" } }
}
```

The candidate SRI in the consumer lockfile must equal `candidate.json`.
`npm ls tedious mssql` must show the candidate deduplicated under the wrapper.
Copy `installed-consumer.ts.fixture` into that consumer as `consumer.ts`, then:

```text
node node_modules/typescript/bin/tsc --strict --noEmit --target es2024 --module node16 --moduleResolution node16 --types node consumer.ts
node <fork>/test/temporal-contract/installed-consumer.js <consumer-directory>
```

The live command requires `TEDIOUS_TEMPORAL_SQL_PORT` and
`TEDIOUS_TEMPORAL_SQL_PASSWORD`; optional `TEDIOUS_TEMPORAL_SQL_SERVER` defaults
to 127.0.0.1. Use a disposable SQL Server 2022/2025 instance with SQL
authentication. The fixture intentionally trusts its local self-signed SQL
certificate; this does not change npm TLS verification or qualify production
TLS/authentication. Credentials remain process-local and are never reported.

The JS fixture executes through the installed package's public entry points.
It reads the retained connection configuration solely for negotiated-TDS
diagnostics until a public accessor exists:

- CommonJS/ESM Temporal constructor identity and all six SQL temporal families.
- Native server-constructed results, binary parameter binding, outputs, typed
  nulls and prepared results. No Date or string intermediary on the new path.
- Omitted and false `useNewTypes`, each with both `useUTC` settings, retaining
  Date classes and legacy result property descriptors.
- Equal modern variant values with scales 2/7 and per-value metadata isolation.
- Precision rejection followed by reuse; deterministic cancellation after a
  server NOWAIT readiness message, followed by reuse; explicit bulk refusal.
- PR #8 finer legacy inputs through rows, outputs and prepared execution,
  binary storage witnesses, rounded-range preflight errors and subsequent reuse.
- Requested and effective timezone/offset diagnostics, installed version/source
  and the exact executed harness hash. Validate those fields in the receipt;
  printing a requested timezone alone is not proof that it was effective.
- Wrapper option/type forwarding, exact reads/outputs/prepared execution and
  the independently detected wrapper limitations below.

Fixture text constructors are test data, not text transport. The fixture's
`checks` counter counts selected value/contract checks, not all assertions.
The separate native integration suite exercises every modern scale and native
legacy binary/tick/rounding oracles. Its execution must be reported separately
from the installed-package fixture.
The finer-input checks require PR #8 or later; the older package's bounded
modern-four qualification is not invalidated by that newer harness requirement.

### node-mssql boundary

The unmodified installed `mssql@12.8.1` forwards the connection option and
supports exact temporal reads, outputs and prepared execution. However:

1. Public `Request.input()` calls an object's `valueOf()` before reaching
   Tedious. All Temporal classes deliberately throw on that coercion. Ordinary
   wrapper input calls therefore fail even with `useNewTypes: true`.
2. Wrapper recordsets expose shared column metadata, not each Tedious row's
   `variantMetadata`. Variant values remain exact, but per-row declared
   subtype/scale is unavailable through that recordset API.

These are observed integration blockers, not permission to patch installed
node_modules, add valueOf shims or convert through Date/text. Coordinate the
owning wrapper changes before claiming general node-mssql or 51035 support.

## Lifecycle audit

The audit reproduced an unhandled `ReferenceError` when a canceled request's
original response contained invalid tokens before its attention acknowledgement.
The parser-error handler referenced cleanup callbacks whose declarations had
been skipped by an early return. The owning connection handler now initializes
those callbacks before returning. No cancellation policy or lifecycle
abstraction was added.

The existing scripted-server regression covers malformed original responses
and malformed attention acknowledgements. Parser errors still take the
socket-error/FINAL/cleanup route; corrupt protocol state is discarded, not
reused. The live installed fixture separately verifies healthy reuse after
input rejection and acknowledged cancellation. Synthetic decoder failures
are not described as live server-generated corrupt temporal data.

## Explicit gates and exclusions

- Registry, feed and CI artifact distribution need the applicable approval.
  No such publication is performed by these tools. Local tarball availability
  is distinct from approved team-wide distribution.
- macOS arm64, Linux Node22/26, Azure SQL, other authentication methods,
  production TLS and node-mssql TypeScript option augmentation remain gaps.
- Temporal bulk, TVP and Always Encrypted paths remain explicitly refused.
  Public Variant parameter binding remains unimplemented; synthetic received
  output-token coverage does not enable that binding.
- Decimal remains independently owned and unchanged. These changes do not
  establish Decimal merge/regression coordination or block temporal work on
  implementing Decimal.
- No ADO state, upstream release or full Prisma/M12 readiness is implied.
  Exact execution/platform evidence belongs in the qualification receipt,
  rather than being inferred from SQL host OS or earlier CI exclusions.
