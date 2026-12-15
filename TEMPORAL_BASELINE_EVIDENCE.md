# Temporal baseline and implementation evidence

Recorded 2026-12-03. Scope: AB#51030, not a native fix or full M12 qualification.
Read this alongside the [proposed contract](TEMPORAL_CONTRACT.md).

The original S10.1 receipt below is historical. The final S10.2 section records
the subsequently approved AB#51031 source implementation and validation.

## Source and runtime receipt

| Item | Observed value |
| --- | --- |
| Requested destination | `https://github.com/Ananya2/tedious` |
| Feature branch | `temporal/51030-contract-baseline` |
| Source base / fetched `origin/master` | `61fb18413ed1a06799ae79a11f0466693ad20e86` |
| Source package | `tedious@0.0.0-dev`, Node >=22 |
| Source lock SHA-256 | `07fb9eb6dbfe4a8c05be61245eefab9de12d9b29ad7f5df0b412d89c320f219f` |
| Client | Windows x64 |
| Default host timezone | `Asia/Calcutta` (Kolkata) |
| Default runtime | Node `26.13.0` |
| Additional runtime | Node `24.22.1`, isolated `npm exec --package=node@24.22.1` installation |
| Proposed Temporal implementation | `@js-temporal/polyfill@0.5.1`, ISC, published Node >=12 requirement |

No production source, dependency manifest or lockfile changes belong to this
slice. The user authorized pushing this branch to the named fork, not package
publication, a new PR, upstream contribution or automatic contract approval.

### Dependency restoration limitation

The initial focused test failed because Mocha was unavailable. `npm ci` then
failed with proxy HTTP 404 for the locked, release-tooling transitive dependency
`npm@11.21.3`. A public-registry retry failed with a TLS handshake error; TLS
verification was not disabled.

Validation instead used an isolated session-directory installation of the
manifest's runtime/development ranges, excluding release-only `semantic-release`,
initially exposed through an ignored local `node_modules` junction. The restored
directory was moved into the repository's ignored `node_modules` before final
validation, removing the session-directory dependency and the incomplete CI
install. No dependency manifest or lockfile was changed. This is **not a
successful locked `npm ci`**, release-toolchain test or exact locked-dependency
qualification. Relevant resolved tool versions were:

| Tool | Version |
| --- | --- |
| Mocha | 12.0.3 |
| Chai | 4.5.0 |
| TypeScript | 6.0.3 |
| ESLint | 9.39.5 |
| Babel core / register | 7.29.13 |
| Babel CLI | 7.29.7 |

Repeat qualification with a normal locked install when the package feed is
available. Do not copy the local junction or session paths into a package.

## Native executable reproductions

The [baseline suite](test/unit/temporal-baseline-test.ts) exercises actual
parameter resolution, type writers and shared value readers. It does not mock
SQL Server or claim to execute it.

| Case | Existing result | Intended exact / SQL-compatible result |
| --- | --- | --- |
| Scale-7 ISO input, each of `time`, `datetime2`, `datetimeoffset` | 452967890000 time units | 452967891011 units, retaining the final four digits |
| Scale-7 parser -> writer, each of those types | Same loss to 452967890000 units | Original 452967891011 units |
| Fractional carrier | Parser sets `nanosecondsDelta = 1011 / 1e7`; writer reads absent `nanosecondDelta` | New path must carry the fraction without this mismatch |
| Signed offsets +330 and -480 minutes | Collapse to the same `Date` | Distinct original offsets retained |
| Write supplied +05:30 instant under UTC/Kolkata/Los_Angeles, both `useUTC` modes | Written offsets 0 / 330 / -480 minutes | Supplied +330 minutes in every process |
| `smalldatetime` 12:34:29.998 | Minute 754 | Minute 754 |
| `smalldatetime` 12:34:29.999 and 12:34:45 | Minute 754 | Minute 755 |
| `datetime` tick fixtures | 900 native tick identities preserved | Identity remains required; no false fractional-accuracy claim |
| `datetime` maximum date, .999 input | Serializes day 2958464, tick 0 (year 10000) | Reject overflow under the proposed new contract |

The final overflow fixture is evidence-only; it does not invent an approved
error API. The final valid tick remains representable for .997/.998 inputs.
No live server conversion oracle was used to establish finer legacy fractions.

### Normal green baseline

From the repository root, after installing dependencies:

```powershell
node .\node_modules\mocha\bin\mocha.js --forbid-only test\unit\temporal-baseline-test.ts
```

Result: **15 passing** on both Node 24.22.1 and Node 26.13.0. The suite itself
starts separate UTC, Asia/Kolkata and America/Los_Angeles processes and verifies
their observations. These are three timezones on one Windows client, not three
operating systems.

The normal assertions document current defects so the baseline can be merged
without making normal CI deliberately red. They must be revisited alongside
the future approved opt-in implementation.

### Deliberately red corrected-value comparisons

```powershell
$env:TEDIOUS_TEMPORAL_CONTRACT = '1'
node .\node_modules\mocha\bin\mocha.js --forbid-only test\unit\temporal-baseline-test.ts
Remove-Item Env:\TEDIOUS_TEMPORAL_CONTRACT
```

Result: **11 intentional failures, 4 passing, zero skips; exit code 11**.
The red comparisons express corrected values against the existing lossy
`Date` path. They are executable defect evidence, not tests of an available
`useTemporal` option and not approval to change legacy defaults. One timezone's
host offset happens to equal the original +05:30; the other processes prove
the defect.

### Affected existing suites

```powershell
$env:TZ = 'UTC'
node .\node_modules\mocha\bin\mocha.js --forbid-only test\unit\temporal-baseline-test.ts test\unit\value-parser-test.ts test\unit\data-type.ts --reporter dot
```

Result: **196 passing** on Node 24.22.1 and Node 26.13.0.
The native-regression agent also ran the full existing unit suite under UTC:
**765 passing** on Node 26.13.0; the parent independently repeated that full run
after all artifacts and final dependency placement were ready.

The existing `SmallDateTime` daylight-saving fixture fails under the default
Kolkata host timezone: actual day 42172, expected 42171. The same source and
existing test are unchanged from the base; UTC clears the failure. This is a
pre-existing timezone-sensitive failure, not a green default-host full suite
or a fix included here.

### Build and static checks

- Final `npm run lint`: ESLint, including the public proof, and TypeScript passed.
- `npm run build`: Babel compiled 107 files and declaration generation passed.
- Proposed polyfill smoke on Node 24.22.1 and Node 26.13.0: exact year-one date,
  seven-digit `PlainTime`/`PlainDateTime`, fixed +05:30 offset and local fields,
  and unchanged `globalThis.Temporal` all passed. This used an isolated install,
  not a production dependency change or the native Temporal global.

The module-scoped loading strategy can be reproduced without adding a Tedious
dependency (PowerShell; the temporary dependency directory is local-only):

```powershell
$proofRoot = Join-Path $env:TEMP 'tedious-51030-polyfill'
npm install --prefix $proofRoot --no-save --package-lock=false --ignore-scripts @js-temporal/polyfill@0.5.1
$module = Join-Path $proofRoot 'node_modules\@js-temporal\polyfill'
$proof = 'const a=require("node:assert/strict");const before=globalThis.Temporal;const {Temporal:T}=require(process.argv[1]);a.equal(T.PlainDate.from("0001-01-01").toString(),"0001-01-01");a.equal(T.PlainTime.from("12:34:56.1234567").toString(),"12:34:56.1234567");a.equal(T.PlainDateTime.from("2026-12-03T12:34:56.1234567").toString(),"2026-12-03T12:34:56.1234567");const z=T.ZonedDateTime.from("2026-12-03T12:34:56.1234567+05:30[+05:30]");a.equal(z.offset,"+05:30");a.equal(z.toPlainDateTime().toString(),"2026-12-03T12:34:56.1234567");a.equal(globalThis.Temporal,before);console.log(process.version+" exact polyfill smoke passed");'
npm exec --yes --package=node@24.22.1 -- node -e $proof $module
node -e $proof $module
```

Independent native-test/contract Rubber Duck review found no blocking issues.
It checked wire layout/counts, day/tick constants, timezone subprocess
observations and compatibility boundaries. This was read-only inspection, not
an additional live execution or platform qualification.

## Public Prisma representation proof

The [public-codec fixture](test/temporal-contract/public-codec-proof.js) and its
[instructions and provenance limits](test/temporal-contract/README.md) are
standalone proof artifacts, not production codecs or normal Tedious unit-test
dependencies. They load packages from an explicitly supplied consumer checkout;
the sibling checkout was not modified.

Run with the consumer's qualified Node 24.22.1 runtime:

```powershell
node .\test\temporal-contract\public-codec-proof.js '..\mssql-prisma'
```

Final parent execution: **PASS, 9 valid / 25 invalid vectors**, Windows x64,
Node 24.22.1. The fixture intentionally rejects other runtimes (the parent also
confirmed that Node 26.13.0 is refused), missing consumer roots and mismatched
pins; those refusals are not claims of Node-26 incompatibility in Prisma or
Tedious.

| Consumer dependency | Installed and declarative version |
| --- | --- |
| `@prisma/orm-framework` | 8.0.0-rc.25 |
| `@prisma/orm-family-sql` | 8.0.0-rc.25 |
| `@prisma/orm-toolchain` | 8.0.0-rc.25 |
| `@prisma/cli-engine` | 0.10.4 |
| `tedious` | 20.3.8 |

The recorded ORM reference is
`e023771490d318a8586017871db80d4cc9f618d5`. CLI 8.0.0-rc.35 is verified only
against historical consumer evidence, not a fresh root CLI installation.
Package signatures and exact pinned upstream-source/PostgreSQL conformance
were not freshly established. Existing S08/G0 receipts remain bounded; this
proof does not upgrade their approval or qualification status.

Public exports exercised include `sqlDataType`, `CodecDescriptorImpl`,
`CodecImpl`, `materializeCodec`, `readContractValue`,
`SqlContractSerializerBase`, `SqlNamespaceBase`, `StorageColumn`,
`validateSqlContractFully`, `canonicalizeContract` and `computeStorageHash`.
The fixture uses exported package subpaths, not copied framework internals.

The shared public `dateTimeStoredText` helper is contrasted directly: its
rc.25 declaration permits `maxFractionDigits` 3 or 6; configured for six-digit
instants, it normalizes offset text to UTC `Z` and refuses seven digits with
`CONTRACT.CAST_REFUSED`. A target-owned codec instead preserves seven digits
and distinct numeric offsets through conversion, serialization, hydration,
canonicalization and storage hashing.

Invalid calendar, range, precision, offset and null cases are rejected by
**the fixture's own validator**. This demonstrates that public contracts allow
the proposed representation; it is not independent validation by SQL Server,
a complete production canonical policy, equality/ordering qualification,
adapter binding, installed-consumer execution or driver transport. No concrete
missing public extension point was found for this bounded text-codec proof.

## Evidence boundaries and approval gate

| Capability / platform | Status | Evidence or gap |
| --- | --- | --- |
| Reproduce the four requested defect families | verified | Executable native baseline and intentional red comparisons |
| Native modern / legacy fixes | not started | This slice changes no production code |
| Proposed Node-24 Temporal loading | verified, smoke only | Explicit polyfill import; no driver integration |
| Public Prisma seven-digit/offset representation | verified, bounded proof | 9 valid / 25 invalid vectors through public contracts on Node 24 |
| Current CLI and exact upstream/G0/S08 conformance | blocked for integration | Historical CLI evidence only; no new signature/source or prerequisite qualification |
| Live SQL Server 2022 / 2025 | not started | No live SQL executed in this slice |
| Windows client synthetic evidence | verified | Node 24/26 commands above |
| Linux / macOS client evidence | not started | No runs performed |
| Locked dependency / release qualification | blocked | Package-feed 404 and direct-registry TLS failure |
| Human approval of proposed native contract | pending | Required before AB#51031/51032/51033 behavior changes |

Final independent Rubber Duck review found **no blocking issues or
high-confidence defects** across the native baseline, proposed contract and
public proof. The reviewer independently executed the Node-24 public proof
(9 valid / 25 invalid vectors), checked public-only imports, wire/range math,
fail-loud guards, provenance limitations and publication-sensitive content.
Stale review-status wording was corrected. No row above establishes full M12
completion, and this review is not human approval of the proposed contract.

## Fork CI scope

The four Azure SQL authentication jobs in Node CI are intentionally skipped on
`Ananya2/tedious`, as approved by the requester. They are not fixed or qualified.
Their existing execution conditions are preserved for other repositories,
including upstream `tediousjs/tedious`. Local SQL Server Windows/Linux jobs,
their Node-version matrices, lint and unit/integration steps remain enabled.
Disabling the separate Azure provisioning/cleanup workflows alone does not
disable these four authentication jobs.

## S10.2 exact temporal implementation, 2026-12-04

The requester approved implementation with the shared `options.useNewTypes`
switch, not a temporal-specific switch. Source is the working tree on
`temporal/51031-exact-transport`, based on merged fork commit
`c608c2dcd37c1cc2a9ed46f2af2acd4d840ff2d5`. Package identity remains
`tedious@0.0.0-dev`; no immutable package, release, commit, push or upstream
contribution is established by this receipt.

### Implemented contract

- `useNewTypes` defaults to false and is validated as a boolean. The new path
  requires the exported polyfill classes for `date`, `time` and `datetime2`;
  there is no global Temporal mutation or implicit string/Date conversion.
- `date` uses integer calendar days; `time` and `datetime2` use integer scaled
  time units for every precision 0..7. The scale-7 limit, 863999999999 units,
  is safely representable as a JavaScript integer. No exact fraction passes
  through the old millisecond carrier or its mismatched sidecar properties.
- RPC/prepared inputs, row/NBC row results, output parameters and temporal
  variant results use the new path. Typed nulls retain the default scale 7,
  including the SQL declaration; explicit scale 0 is preserved.
- Temporal bulk columns are refused during registration; temporal TVP columns
  are refused before iterating either array or streamed rows. Encryption
  requests/metadata identifying temporal values are explicitly refused.
- Offset and legacy temporal conversions remain unimplemented and refused in
  the new mode, with no silent Date fallback. Flag-off behavior and unrelated
  datatypes, including decimal, are unchanged.

### Source validation

Client: Windows x64. Runtime versions: Node 22.23.5, 24.22.1 and 26.13.0.
The complete UTC unit suite passed **798 tests on each runtime**, with no
pending tests. The final focused combination of exact temporal tests,
connection-option tests and parameter-contract tests passed **58 tests on
each runtime**, including the strengthened actual prepare/execute refusal
checks and no-global-mutation assertions.

The final regression also reuses each typed-null Request across new-mode and
flag-off connections, verifying default scales 7 and 0, explicit scale 0, and
unchanged caller metadata. A supplementary Node 22 run hit the new timezone
tests' 25-second instrumented-process startup deadline. That bounded deadline
is now 60 seconds; the final full and focused reruns passed on all three
runtimes without skips.

```powershell
$env:TZ = 'UTC'
node .\node_modules\mocha\bin\mocha.js --forbid-only --reporter dot test\unit test\unit\token test\unit\tracking-buffer
node .\node_modules\mocha\bin\mocha.js --forbid-only --reporter dot test\unit\temporal-test.ts test\unit\connection-config-validation.ts test\unit\parameter-contract-test.ts
npm run lint
npm run build
```

Final lint/type-check passed. Babel compiled 107 files and declaration generation
passed. The built CommonJS entry exports the same Temporal namespace as the
pinned dependency and leaves an existing native Temporal global unchanged.
The exact tests start separate UTC, Asia/Kolkata and America/Los_Angeles
processes, check both `useUTC` values, and include DST gaps/overlaps. These are
Windows-client timezone tests, not Linux/macOS client qualification.

### Live SQL Server evidence

Only task-owned disposable Docker instances were created, one at a time,
bound to automatically allocated localhost-only ports. Each authenticated
readiness probe succeeded before tests; each container was removed afterward.
The existing local SQL Server 2019 service and unrelated containers were not
modified. Ephemeral SA passwords were process-local and are not retained here.

| Database | Exact version | Server OS | Client runtimes | Result |
| --- | --- | --- | --- | --- |
| SQL Server 2022 CU27-GDR | 16.0.4305.5 | Ubuntu 22.04.5 | Node 22.23.5 / 24.22.1 / 26.13.0 on Windows | 22 passing per runtime, zero skips |
| SQL Server 2025 CU10 | 17.0.5035.5 | Ubuntu 24.04.5 | Node 22.23.5 / 24.22.1 / 26.13.0 on Windows | 22 passing per runtime, zero skips |

Image identities:

- `mcr.microsoft.com/mssql/server@sha256:cf8f0ab2ebe61feec2eed2629061a07d247f791c2a8ddda74a4ac9f06a291718`
- `mcr.microsoft.com/mssql/server@sha256:245f6b1c8903edae52cb20fa31419cefcde1a49938bb8c3447099011fc871ca3`

The [live suite](test/integration/temporal-test.ts) uses TDS 7.4 explicitly and
the existing test configuration by default. Local disposable-instance execution:

```powershell
$env:TEDIOUS_TEMPORAL_SQL_PORT = '<mapped localhost port>'
$env:TEDIOUS_TEMPORAL_SQL_PASSWORD = '<ephemeral test-only password>'
node .\node_modules\mocha\bin\mocha.js --forbid-only --timeout 30000 --reporter dot test\integration\temporal-test.ts
Remove-Item Env:\TEDIOUS_TEMPORAL_SQL_PORT, Env:\TEDIOUS_TEMPORAL_SQL_PASSWORD
```

These are **132 successful live cases** across six combinations, not mocked
round-trips. Native bound parameters are inserted into typed table variables
and selected back; independent server `DATEPART` values check calendar fields
and stored fractional units. No text-cast transport workaround is used.
The suite also exercises prepared values/nulls, variant subtypes, four procedure
outputs (including null), and invalid-input refusal followed by successful
connection reuse. Byte-fragmented row/NBC/output tokens and malformed wire
metadata/ranges are separately tested at the native parser boundary.

### Dependency and remaining qualification boundaries

The production manifest pins `@js-temporal/polyfill@0.5.1` (ISC); the lock selects
`jsbi@4.3.2` (Apache-2.0). Their original package licenses remain with the
external dependencies.

A normal `npm install` still fails on the unrelated locked release dependency
`npm@11.21.3` with package-feed HTTP 404. A metadata-only lock update succeeded.
The missing Temporal dependency was restored in an isolated session directory
and moved into ignored local `node_modules`. Direct public-registry requests,
including an attempt using system CAs, still fail TLS; verification was not
disabled. The two new lock entries were normalized to public npm tarball URLs
and SHA-512 identities computed by `npm pack` and independently from those
archives, rather than retaining local feed URLs and SHA-1 metadata.

The final lockfile SHA-256 is
`A2774E15124F64026403CD8732E23A0E4D4689E5F13903129D56BEC65F4B80CC`.

This is not a successful full locked install or installed-package qualification.
The old baseline's restored development-dependency limitation still applies.

| Capability / platform | Status | Evidence or gap |
| --- | --- | --- |
| Modern date/time/datetime2 exact native source behavior | verified | Focused units and live SQL storage checks above |
| Node 22 / 24 / 26 Windows clients | verified | Full/focused units and both SQL versions |
| Linux SQL Server 2022 / 2025 hosts | verified | Version, image and live receipts above |
| Linux / macOS clients | not started | No client execution performed |
| Malformed-response connection discard | implemented | Uses existing parser-error/socket-error path; no new lifecycle policy |
| Offset / legacy temporal native support | not started | Separate 51032/51033 slices |
| Full locked install / immutable package qualification | blocked | Package-feed/TLS failures; separate 51034 |
| Prisma integration | not started | Separate 51035 |
| Independent implementation review | verified | Rubber Duck source inspection and targeted follow-up; no blocking or high-confidence findings |

The independent implementation review identified no blocking or high-confidence
defects. Its non-blocking observations led to the request-reuse regression and
declaration-copy fix above, and explicit prepared-output null documentation.
A targeted independent follow-up confirmed the fix, regression and documentation
with no high-confidence findings. Both reviews were code inspection, not
independent test execution; the executed validation is recorded above.

## S10.4 / AB#51033: native legacy conversion

The initial `temporal/51033-legacy-correctness` qualification started at merged
51031 commit `4bcba31c93309a1c1273b86d30a00414476794ac`, independently of the
then-unmerged datetimeoffset PR. That qualification did not include offset
implementation. See the PR #4 integration receipt below for the combined branch.

### Contract and SQL conversion oracles

With `useNewTypes: true`, both legacy types use the exported
`Temporal.PlainDateTime`. Native integer transport preserves every `datetime`
storage tick, with canonical `.000/.003/.007` millisecond labels, and rounds
`smalldatetime` to minutes instead of truncating seconds. Rounded overflow is
rejected before dispatch. Flag-off behavior is unchanged.

**Historical restriction, superseded by the 2026-12-14 follow-up below:**
the initial implementation rejected nonzero microsecond/nanosecond fields,
pending requester approval of a millisecond-only limit. That limit was not
accepted; the requester instead approved implementing finer native conversion.
Prisma's separate exact-value rejection policy is not implemented here.

Authenticated numeric probes on SQL Server 2022 and 2025 established that:

- `DATETIMEFROMPARTS` is the native tick-rounding oracle.
- Converting that native `datetime` to `smalldatetime` gives the required
  29.998-down / 29.999-up boundary, rounds 12:00:45 upward, carries through
  midnight, and rejects upper-bound carry at 2079-06-06.
- Direct `datetime2` casts differ: their minute boundary is 30 seconds, and a
  maximum `datetime` cast can saturate instead of overflowing. They are not the
  native oracle. The contract deliberately validates the rounded stored range.
- `DATEPART(millisecond)` on native `datetime` can report 996 for the `.997`
  display label. Verification therefore compares native binary storage values,
  not truncated fractional components.

The [live suite](test/integration/temporal-test.ts) persistently encodes those
oracles using numeric SQL constructors and native typed parameters. No
production `Date`, temporal text, parsing or fractional-sidecar intermediary
was added. The carry-before-range policy also accepts immediately preceding
values that round into the valid stored range.

### Executed validation

- ESLint and TypeScript: passed.
- Full units: **809 passing per runtime** on Node 22.23.5, 24.22.1 and 26.13.0.
- Focused temporal/configuration/parameter tests: **69 passing per runtime** on
  the same three runtimes, including separate timezone processes.
- Babel build (107 source files) and declaration build: passed.
- Independent post-implementation Rubber Duck review and test/document
  follow-up: completed with no blocking or high-confidence correctness findings.
  Stale approval wording and imprecise time-of-day wording were corrected; the
  existing opt-in TDS 7.3.A minimum is explicitly documented for legacy types.
  This was independent code inspection, not independent test execution.

| Database | Exact version | Server OS | Windows client runtimes | Cumulative 51031/51033 result |
| --- | --- | --- | --- | --- |
| SQL Server 2022 | 16.0.4305.5 | Ubuntu 22.04.5 | Node 22.23.5 / 24.22.1 / 26.13.0 | 32 passing each, zero skips |
| SQL Server 2025 | 17.0.5035.5 | Ubuntu 24.04.5 | Node 22.23.5 / 24.22.1 / 26.13.0 | 32 passing each, zero skips |

These are **192 cumulative live test executions**, including 60 legacy-specific
executions. Each runtime/server combination independently checks:

- Every input millisecond in a second against `DATETIMEFROMPARTS`: 1,000 values.
- Every millisecond across 29..30.999 seconds against native
  `datetime`-to-`smalldatetime` conversion: 2,000 values.
- All 300 subsecond ticks, at 00:00:00 / 12:34:56 / 23:59:59 on five dates including
  the minimum, signed pre-1900 day, epoch, leap day and maximum: 4,500 server
  read-write comparisons against the server's original binary storage bytes.

That is **45,000 binary storage comparisons** across the six combinations,
in addition to extrema/carry, typed null, variant, prepared input/output,
procedure output and named-error/connection-reuse assertions.
The [native unit suite](test/unit/temporal-test.ts) separately checks fixed and
nullable encodings, fragmented row/NBC/output tokens, malformed metadata,
day/time ranges, calendars, strict classes and precision, preflight before
stream/request effects, compatibility and unsupported-path gates.
UTC, Asia/Kolkata and America/Los_Angeles run in separate processes with both
`useUTC` settings, including DST gaps and overlaps. Their legacy wire bytes are
also checked against fixed fixtures independently calculated with Python's
Gregorian date arithmetic and little-endian `struct.pack`, so a cancelling
encode/decode timezone error cannot pass merely by round-tripping.

The two pinned image identities are the same as S10.2 above. Only task-owned
localhost-bound containers were created, authenticated and removed; no other
container or Windows SQL service was modified. Credentials stayed process-local.
This proves Windows clients against Linux SQL hosts, **not Linux/macOS client
parity**. Full locked-install/package qualification and Prisma integration remain
separate work items with the previously documented dependency limitations.

## S10.3 exact datetimeoffset implementation, 2026-12-04

Scope: AB#51032, approved for implementation and a separate branch/PR.
Branch `temporal/51032-exact-datetimeoffset` builds on PR #2's exact temporal
foundation at `a8abc84b4be38aeeacee4be78efc1651834bc5ed`. PR #2 was still open
when this slice began; the offset PR is stacked against its branch rather than
mixing the two work items. There is no new flag, dependency or lockfile change.

### Native contract and independent fixtures

- The existing `useNewTypes` opt-in now includes fixed-offset exported
  `Temporal.ZonedDateTime` inputs/results for `datetimeoffset(0..7)`.
  `UTC` is accepted as fixed zero; results use numeric zones such as `+00:00`.
  IANA named zones are rejected, even when their current offset would fit.
- The TDS value is UTC time units, UTC day count, then signed offset minutes.
  The writer preserves the supplied offset rather than consulting the host.
  The decoder reconstructs the fixed-offset value without an intermediate
  `Date`, text transport or SQL cast workaround.
- Whole-minute offsets must be within -840..840. Local and UTC ISO years must
  both be 1..9999. Exact scale, typed-null, explicit-zero and rejection rules
  from S10.2 apply unchanged. Non-ISO annotations preserve the underlying ISO
  day; the fractional value and numeric offset are never normalized away.
- Ordinary/prepared inputs, row/NBC results, procedure/prepared outputs and
  variant results share this path. Existing bulk/TVP/encryption guards remain;
  legacy `datetime`/`smalldatetime` and decimal are not implemented by this slice.
  Flag-off writer/parser logic remains unchanged.

Python `datetime`/`timedelta` plus integer arithmetic independently calculated
the following scale-7 wire fixtures (including the length prefix):

| Local value | Offset | Wire hex |
| --- | --- | --- |
| 2024-01-01T00:15:00.1234567 | +05:30 | `0a877435299d44460b4a01` |
| 2024-12-31T23:45:00.1234567 | -07:00 | `0a8794009438b3470b5cfe` |
| 2024-01-01T00:15:00.1234567 | +14:00 | `0a870030ea5544460b4803` |
| 2024-12-31T23:45:00.1234567 | -14:00 | `0a876c5f4073b3470bb8fc` |

These fixtures assert UTC day crossings in both directions, signed offsets,
decoder values and byte-identical read/write behavior, not just text equality.

### Executed validation

Windows x64 clients on Node 22.23.5, 24.22.1 and 26.13.0:

- Final full UTC unit suite: **810 passing per runtime**, no pending tests.
- Final focused temporal/configuration/parameter suite: **70 passing per
  runtime**. The S10.2 commands above select these same suites.
- Separate UTC, Asia/Kolkata and America/Los_Angeles processes verify every
  datetimeoffset scale 0..7, both `useUTC` settings, zero/positive/negative and
  extreme offsets, instant/offset identity and byte-identical re-encoding.
- Compiled public-entry checks on all nine runtime/timezone combinations verify
  the exported namespace is the pinned polyfill and native/global Temporal is
  unchanged. `npm run lint` (including TypeScript) and `npm run build` passed;
  Babel compiled 107 files and public declaration generation passed.
- Malformed native lengths, scales, offsets, 24-hour time units, out-of-range
  UTC day counts and reconstructed local-year overflow all throw explicitly.
  Byte-at-a-time row/NBC/output token decoding includes nonzero offsets.

The final cumulative S10.2/S10.3 live suite passed **33 cases per combination,
198 executions total**, with zero skips:

| SQL Server | Exact version | Server OS | Windows client runtimes | Result |
| --- | --- | --- | --- | --- |
| 2022 CU27-GDR | 16.0.4305.5 | Ubuntu 22.04.5 | Node 22.23.5 / 24.22.1 / 26.13.0 | 33 passing each |
| 2025 CU10 | 17.0.5035.5 | Ubuntu 24.04.5 | Node 22.23.5 / 24.22.1 / 26.13.0 | 33 passing each |

The two pinned image identities and local execution commands are the same as
S10.2. Only task-owned containers were created, authenticated and removed;
ephemeral credentials were process-local. Existing services/containers were
not modified.

Offset storage tests bind native values into typed `datetimeoffset(p)` table
columns at every scale. Independent server `DATEPART` checks assert offset
minutes, nanoseconds and all local date/time fields. Cases include zero,
+05:30, -07:00, +/-14:00, +05:45, UTC/local day/year crossings and valid local/UTC
range edges. A server equality check proves equal instants can retain distinct
stored offsets. Expanded prepared/variant/procedure tests include typed nulls,
one exactly-counted prepared output and six exactly-counted procedure outputs.
Invalid inputs fail before dispatch and subsequent queries reuse the connection.

Earlier exploratory runs exposed two test/environment issues, not silent
successes: the prepared-output test initially listened during preparation and
saw the internal handle output; its execution-output listener now starts after
`prepared`. Instrumented child startup and one SQL login also hit existing
bounded deadlines under host load. Native timezone fixtures now import their
datatype/parser owners instead of the unrelated connection/auth stack, while
the nine compiled public-entry checks retain API/global coverage. Serial final
unit/live reruns passed without increasing runtime connection deadlines or
changing pre-existing baseline tests.

### Review and remaining boundaries

Independent Rubber Duck inspection of the production diff and follow-up
inspection of unit/live tests and contract documentation found no blocking or
high-confidence correctness defects. The reviewer did not execute tests.

| Capability / platform | Status | Evidence or gap |
| --- | --- | --- |
| Exact datetimeoffset reads/writes, scales 0..7 and offset preservation | verified | Independent wire fixtures and live server storage assertions |
| Local/UTC ranges, precision and offset rejection | verified | Focused units, malformed native values and live preflight/reuse cases |
| Windows Node 22 / 24 / 26; Linux SQL Server 2022 / 2025 hosts | verified | Full/focused units and six live combinations above |
| UTC / Kolkata / Los Angeles client processes | verified | All-scale byte identity and nine compiled public-entry checks |
| Malformed-response connection discard | implemented | Existing parser-error/socket-error path; no new per-type live corruption injection |
| Linux / macOS clients | not started | No client execution performed |
| Full locked install / immutable package qualification | blocked | S10.2 package-feed/TLS limitation remains; separate 51034 |
| Legacy temporal types / Prisma integration / upstream contribution | not started | Separate 51033 / 51035 / 51036 work |

### PR #3 retained edge-case regressions, 2026-12-04

The review's supplemental checks are now represented by focused regressions in
the existing unit and live suites; no production implementation, dependency or
lockfile changed.

- Independent BigInt wire expectations cover seven numeric offsets
  (-14:00, -05:45, -00:01, +00:00, +00:01, +05:45, +14:00), all eight scales,
  the intersected local/UTC range boundaries and their neighboring units, and
  the units immediately before/after UTC midnight. The 336 valid fixtures
  exercise both `useUTC` settings, native/variant decoding and exact re-encoding;
  112 out-of-range values are rejected during parameter resolution.
- Byte-fragmented ROW/NBCROW fixtures include two distinct signed offsets,
  an intervening null and an adjacent integer sentinel at every scale.
  Non-temporal integer and null `sql_variant` compatibility is also retained.
- A conversion guard exercises parameter resolution, the RPC payload and
  decoding while legacy validation, `Date.parse` and Temporal
  `toString`/`toJSON`/`valueOf` throw. It preserves input object identity and
  rejects coercible objects without invoking their conversion methods. It does
  not ban the polyfill's internal, lossless calendar use of `Date`.
- New live cases read server-created `DATETIMEOFFSETFROMPARTS` values and variants
  independently of the writer, including the smallest fraction, final fraction
  before midnight and signed sub-hour offsets at scales 0..7. Procedure and
  prepared outputs retain the offset and scale, deliver each output exactly
  once and preserve typed nulls; prepared listeners start after preparation.
  Existing bound-storage assertions also include -05:45 and +/-00:01.

Executed on a Windows x64 Node 26.13.0 client: **814 full UTC unit tests** and
**74 focused temporal/configuration/parameter tests** passed. ESLint, TypeScript,
the 107-file build and declaration generation passed. The retained live suite
passed **49 tests each** against the same pinned SQL Server 2022
(16.0.4305.5) and 2025 (17.0.5035.5) Linux images above, with no skips.
Task-owned disposable containers were removed after execution.

Istanbul coverage from the full unit suite hit all **41/41 instrumented
statements and 78/78 branch arms starting on changed production lines** in the
original datetimeoffset PR diff against `a8abc84b`. This is not a claim of 100%
coverage for the complete parser or repository. Separate in-memory mutations
discarding the written offset and truncating fractions to milliseconds each
caused the newly retained tests to fail; source files were not mutated on disk.

This follow-up did not rerun Node 22/24 or Linux/macOS clients. The pre-existing
locked-install/package-feed blocker and installed-package qualification gap
remain; the restored non-release validation dependencies described above were
reused. No cross-platform or immutable-package qualification is added.

## PR #4 integration after the 51032 merge

PR #3 merged as `09094e17` (shortened; see the repository merge history).
PR #4 then merged that `origin/master` into the legacy branch without rebasing,
force-pushing or dropping either implementation. The combined branch supports
all six temporal families; its PR diff remains the 51033 legacy slice.
The offset implementation and its additional signed-offset, malformed-wire,
mixed-null, coercion, all-scale variant/output and timezone regressions are
preserved alongside the legacy tests.

The earlier implementation-time refusal guard is removed because no temporal
family remains unimplemented for results. `DateTimeN` parameters remain
explicitly refused; strict value/metadata validation and the TDS, encryption,
bulk and TVP gates are unchanged. At that revision the proposed millisecond-only
legacy input limit still required approval; the 2026-12-14 follow-up replaces it.

Fresh executed qualification of the resolved, combined code:

- ESLint and TypeScript: passed.
- Babel build (107 source files) and declaration generation: passed.
- Full units: **825 passing per runtime** on Node 22.23.5, 24.22.1 and 26.13.0.
- Focused temporal/configuration/parameter units: **85 passing per runtime** on
  the same three runtimes, including both offset and legacy timezone checks.

| Database | Exact version | Windows clients | Combined 51031/51032/51033 live result |
| --- | --- | --- | --- |
| SQL Server 2022 | 16.0.4305.5 | Node 22.23.5 / 24.22.1 / 26.13.0 | 59 passing each, zero skips |
| SQL Server 2025 | 17.0.5035.5 | Node 22.23.5 / 24.22.1 / 26.13.0 | 59 passing each, zero skips |

These are **354 cumulative live executions** across the six combinations,
including the 45,000 legacy binary storage comparisons described above.
The same pinned Linux SQL images were used. Only task-owned containers were
created, authenticated and removed, with process-local credentials.
Linux/macOS clients and immutable-package qualification remain unverified.
This receipt records fresh execution after conflict resolution, not an
additional independent review of the merge.

## PR #2 follow-up: request ownership, null metadata and protocol qualification

The follow-up starts from merged master
`f943a20029e7c2193f596c4e8acaa8cdcc0f9439`, which includes PRs #2, #3 and #4.
It does not replace the historical receipts above.

- Invalid prepare declarations now emit an asynchronous `error` without
  setting `request.error` or `request.preparing` or invoking its callback.
  Mock TDS regressions cover successful, subsequently aborted and already
  aborted active executions, callback/completion counts and subsequent reuse.
- Shared metadata preflight covers normal rows, NBC bitmap nulls, PLP wrappers,
  output values and direct value parsing. Invalid temporal scales and
  DateTimeN metadata fail equally for both null-row encodings. Encrypted
  temporal results remain refused; datetimeoffset itself is now supported.
- The live suite honors the selected protocol and asserts the negotiated
  version. Unsupported 7.1/7.2 runs test rejection rather than quietly using
  7.4. Unit cases cover all six types, nulls and values, through ordinary SQL,
  prepare, prepared execution and procedure parameter preflight.
- The sql_variant result API remains value-only. A new live case distinguishes
  equal values declared at scales 2 and 7 using `SQL_VARIANT_PROPERTY`, for
  time, datetime2 and datetimeoffset. Separate inserts prevent SQL's multi-row
  VALUES type unification from changing the fixture scale before storage.
  Automatically exposing per-value subtype/scale metadata remains a Prisma
  contract decision, not an implemented capability.

Executed qualification on 2026-12-04:

- The selected request/null regressions failed before the production fixes;
  the post-fix targeted run passed all five cases.
- ESLint, TypeScript, the 107-file Babel build and declaration generation passed.
- Full units passed **831 per runtime** on Node 22.23.5, 24.22.1 and 26.13.0,
  including the final encrypted-output regression extension.
- SQL Server 2022 **16.0.4305.5** and SQL Server 2025 **17.0.5035.5** each
  passed the full protocol/runtime matrix on the same three Windows clients.
  For each server/runtime pair, TDS **7.3.A, 7.3.B and 7.4** each passed
  **60 native transport cases**, and TDS **7.1 and 7.2** each passed
  **18 rejection/reuse cases**.
- This is **1,296 cumulative live test executions** over 30 combinations:
  1,080 supported-protocol executions and 216 old-protocol rejection
  executions, with zero failures or pending tests. The native legacy storage
  comparisons are repeated in each supported-protocol run.
- Independent Rubber Duck static review found no blocking, high or medium
  defects. Its clarification that variant declared scale cannot be recovered
  from the returned value alone is explicit in the contract.

Only disposable task-owned localhost SQL containers were started, checked for
authenticated readiness and removed. Credentials stayed process-local.
Linux/macOS clients, Azure SQL and immutable installed-package qualification
are not established by this receipt. No new public variant metadata API,
package publication or Prisma integration is claimed.

## Temporal sql_variant per-value metadata

The requester subsequently approved addressing the variant metadata limitation
on a new branch. This receipt supersedes only the variant limitation recorded
in the PR #5 follow-up above. The implementation starts from merged master
`847a4eceb601d65f635ce815cc6482aea9e1c241`, which includes PR #5.

With `useNewTypes: true`, each non-null temporal variant now carries
`metadata.variantMetadata` containing its existing Tedious datatype object and
the embedded scale for time/datetime2/datetimeoffset. The scale is undefined
for fixed-precision date/datetime/smalldatetime subtypes. The value remains
the original Temporal class; no wrapper, text transport or extra SQL metadata
query is required. Outer column type/scale and shared metadata are unchanged.
Null, non-temporal and flag-off results omit the field.

Executed qualification on 2026-12-04:

- All four new focused regression cases failed before implementation and
  passed afterward. Parameterized fixtures cover all six temporal families
  and every modern scale 0 through 7.
- Byte-fragmented ROW/NBCROW and RETURNVALUE streams cover mixed subtypes,
  changing scales, nulls, a non-temporal integer, flag-off classes and shape,
  named/positional columns, frozen shared metadata and retained earlier
  values. A following integer guards stream alignment.
- Malformed cases cover outer lengths smaller than the header, larger
  lengths with the extra bytes present, unknown base type IDs, invalid
  property counts/scales and truncated values. The oversized-payload case
  was added after review; all four focused cases were rerun successfully on
  all three runtimes afterward.
- ESLint, TypeScript, the 107-file Babel build and declaration generation
  passed. Full units passed **835 per runtime** on Node **22.23.5**,
  **24.22.1** and **26.13.0**.
- Compiled JavaScript smoke tests passed on all three runtimes, verifying
  public Temporal constructor identity, subtype/scale propagation to row
  metadata, shared metadata isolation and flag-off compatibility.
- Live SQL Server **2022 16.0.4305.5** and **2025 17.0.5035.5** each passed
  the complete runtime/protocol matrix on those Windows clients.
  TDS **7.3.A, 7.3.B and 7.4** each passed **62 native transport cases** per
  server/runtime; TDS **7.1/7.2** each passed **18 rejection/reuse cases**.
  This is **1,332 cumulative executions across 30 combinations**: 1,116
  supported-protocol executions and 216 rejection executions, with zero
  failures or pending tests.
- Native SQL constructors and `SQL_VARIANT_PROPERTY` independently verify
  subtype, value and modern scale across mixed server-created rows. Equal
  time/datetime2/datetimeoffset values at scales 2 and 7 are distinguished
  by driver metadata. Prepared variant results cover those scales and nulls.
- Independent Rubber Duck review of source, docs and changed tests found no
  blocking, high or medium findings.

Variant input/output parameter binding remains unimplemented. RETURNVALUE
metadata coverage is synthetic token-level evidence, not live public variant
output binding. Flag-off evidence here is unit/compiled-smoke coverage, not
a separate live flag-off matrix. Non-temporal metadata, including Decimal,
is outside this temporal extension.

Only disposable task-owned localhost SQL containers were used; authenticated
readiness was checked, process-local credentials were not saved, and all owned
containers and scratch helpers were removed. Linux/macOS clients, Azure SQL,
immutable installed-package qualification and Prisma integration remain
unverified. Nothing was published by this implementation.

## 51034: internal installed-package evaluation

**Status: evaluation candidate verified; full qualification blocked.**
This is historical evidence for the exact artifact below, **not qualification
of the changed finer-input source from 2026-12-14**. Do not consume changed bytes
under this candidate's identity or reuse its receipts for a replacement package.
The tooling and consumption instructions are in
[PACKAGE_QUALIFICATION.md](test/temporal-contract/PACKAGE_QUALIFICATION.md).
This section supersedes the earlier Linux-client and installed-package gaps
only for the exact combinations below. It does not qualify Prisma integration.

### Artifact and source identity

- Version: `0.0.0-internal.temporal.gae53f8803114.pad3fd1ba6bc9`.
- File: `tedious-0.0.0-internal.temporal.gae53f8803114.pad3fd1ba6bc9.tgz`.
- Base commit: `ae53f8803114c16ce5f69a30e5357a3a4625aa7e`.
- Captured source/test tree: `f46b4c5f8b9b310833cc47cbf628dad511f0f1f6`.
- Source patch SHA-256:
  `ad3fd1ba6bc9b8a8820557501e7677bb658bc6f0d008d9f33824cf8f67964190`.
- Source lockfile SHA-256:
  `a2774e15124f64026403cd8732e23a0e4d4689e5f13903129d56bec65f4b80cc`.
- Tarball SHA-256:
  `35d41c9f8c0e06473a3f32c048cc1b0a4ea3d2783d73434257b6a27af03d24f5`.
- Tarball SRI:
  `sha512-zXDWwwJjAFakcY5v6Ay9397TZnY5njY9nf73Z1QuaG/fE82vp77vlpl4IWuN6MHn6Sr4YHL/K+M5VpBuJHFGdA==`.

The local deliverable includes the tarball, `source.patch`, `candidate.json`
and `qualification.json`. The latter binds the exact artifact to the installed
consumer locks, harness hashes, platform/runtime results and limitations.
Its SHA-256 is
`a41c72687c263f2b82f0e78672337e7469b750e505934f6d759bb31e0cb54876`.
Base commit alone is not the patched candidate's identity. This evidence
appendix is maintained separately from the captured build inputs.

### Evidence

| Boundary | Status | Evidence |
| --- | --- | --- |
| Locked production dependency installation | verified | Fresh `npm ci --omit=dev --ignore-scripts`; source lock unchanged |
| Locked full development installation | blocked | Mirror 404 for locked `npm@11.21.3`; direct registry TLS attempts also failed |
| Existing-toolchain JS/declaration build | verified | Windows x64 Node 26.13.0; lint/type checks and two byte-identical normal build/pack runs |
| Full source units | verified | 836 passing each on Windows Node 22.23.5, 24.22.1 and 26.13.0 |
| Installed Windows consumers | verified | Node 22/24/26 against SQL Server 2022 and 2025: six combinations |
| Installed Linux x64 consumer | verified | Node 24.22.1 against both servers: two combinations |
| Installed public TypeScript declarations | verified | Strict compilation after clean Windows and Linux consumer installations |
| Native source temporal integration | verified | Node 24, TDS 7.4: 62 cases per server, 124 total, zero failures/pending |
| Independent review | verified | Read-only Rubber Duck review; no remaining blocking/high/medium findings |
| macOS/arm64; Linux Node 22/26 | not started | No execution evidence |
| Approved package distribution | not started | Local evaluation tarball only; no publication |

All eight installed-consumer combinations ran against the final tarball, with
139 counted checks per combination. These are check counts, not a claim about
the number of individual assertions. Fresh Windows installation generated a
consumer lock and then passed `npm ci`; Linux installed independently with
`npm ci --offline` from the integrity-verified npm cache, not copied
`node_modules`. Both locks match the tarball SRI, and every installed JS,
declaration and manifest byte matches the candidate. CJS/ESM constructor
identity, all six temporal families, omitted/false/true opt-in with both
`useUTC` values, native Date compatibility, parameters, outputs, prepared
execution, nulls, variant scale isolation, validation/reuse, deterministic
active cancellation/reuse and explicit bulk refusal were exercised.

SQL versions were 2022 **16.0.4305.5** and 2025 **17.0.5035.5**, both Linux
x64 server containers. Clients used SQL-password authentication and encrypted
localhost connections trusting the fixture certificate. Windows SQL Server
hosting, Azure SQL, integrated/Entra authentication and production certificate
validation remain unverified. Only task-owned containers were used and removed.

The lifecycle audit reproduced a canceled-request malformed-response crash
caused by cleanup callbacks remaining in their temporal dead zone. The
owning connection state now initializes those callbacks before its early
attention transition. Scripted-server regressions cover corrupt original and
attention responses; this is synthetic malformed-wire evidence, not live SQL
generating corrupt TDS. A focused 98-case parser/abort/temporal run passed.

One earlier concurrent SQL/Node 22 unit attempt hit an existing timezone
child-process `ETIMEDOUT`; serial full-suite retries passed without changing
timeouts or code. An initial ad-hoc unscoped Mocha invocation loaded integration
CI configuration requiring an absent fixture certificate; the successful
runs used the package-defined unit selectors.

### Remaining gates

The explicit `--existing-toolchain` build is not a hermetic locked development
build. Installed/locked versions differ for Babel core (7.29.13/7.29.7),
preset-env (7.29.14/7.29.7) and ESLint (9.39.5/9.39.4). Exact pairs and all
other measured tool versions are recorded in `candidate.json`. Same-toolchain
repeatability does not prove cross-platform byte reproducibility. No dependency
versions, lockfiles, installed modules or TLS verification were bypassed to
hide the clean-install blocker.

Unmodified `mssql@12.8.1` forwards the opt-in and passes reads, outputs and
public prepared execution. Its ordinary `Request.input()` instead invokes
Temporal's rejecting `valueOf()` before reaching Tedious; its recordsets also
discard per-row variant metadata. Both limitations are asserted by the fixture,
not treated as supported behavior or patched with coercion shims. General
node-mssql/Prisma support is not qualified. Unsupported temporal bulk/TVP/Always
Encrypted and variant parameter paths remain unchanged; Decimal stays separate.
The qualification run itself did not commit, push, publish a registry release
or distribute a CI artifact. Subsequent PR submission does not promote the
local evaluation candidate to a fully qualified or published package.

## 2026-12-14 / AB#51033: finer native legacy inputs

The requester explicitly approved implementing sub-millisecond inputs, not
acceptance of the old millisecond-only restriction. That restriction was an
implementation gap, not just missing approval paperwork. This section supersedes
the earlier restriction and approval-gate wording; earlier results remain
historical receipts, not fresh qualification of changed bytes.

### Source and conversion contract

- Checkout: `Ananya2/tedious`, clean at the start; origin
  `https://github.com/Ananya2/tedious.git`, separate upstream remote unchanged.
- Implementation base: `ee1ca08d0be2f024421e353505dd71a7d188357a`,
  initially on `temporal/51034-internal-package`. The requester subsequently
  authorized a dedicated branch and push; these changes are isolated on
  `temporal/51033-finer-legacy-inputs`. Merged PR #4 commit
  `f943a20029e7c2193f596c4e8acaa8cdcc0f9439` is an ancestor.
- Validated source/test delta SHA-256, captured before commit:
  `d4a585ab1c58ade0d48d5739cfa3f9b339e9d35c967ff32dbfd19e61d6b570b6`,
  over the raw bytes of `git diff --binary --no-ext-diff -- src test` at that time.
  This identifies the changed implementation/tests, not a package artifact;
  documentation is excluded to avoid a self-referential receipt.
- No applicable `AGENTS.md` was found in the repository or ancestor directories.
  The checkout's Temporal contract, existing helpers/callers, source tests and
  evidence were inspected before editing. No installed module was patched.
- Production behavior changes are confined to `legacyTemporalParts`: all nine Temporal
  fractional digits feed exact BigInt rational tick rounding, followed by the
  existing minute rounding, day carry and stored-range validation. The public
  `useNewTypes` option JSDoc is also updated to remove the obsolete restriction.
- `datetime` retains native 1/300-second ticks and SQL millisecond labels on
  reads. `smalldatetime` retains whole-minute storage, including 29.998-down,
  29.999-up and 45-second-up behavior. This is native coercion, not lossless
  seven-digit legacy storage or Prisma exact-value integration.
- No `Date`, text transport, SQL cast workaround, flag, Temporal-provider
  change, bulk/TVP expansion or upstream change was added to production.
  Omitted/false `useNewTypes`, modern types and unsupported-path gates remain
  unchanged. The lockfile SHA-256 remains
  `a2774e15124f64026403cd8732e23a0e4d4689e5f13903129d56bec65f4b80cc`.

### Independent SQL oracle

Authenticated SQL Server 2022 and 2025 executions independently compare native
storage bytes, not Tedious's decoded display labels, for:

- Every millisecond using `DATETIMEFROMPARTS`, and all milliseconds across
  the two-second smalldatetime boundary using native datetime-to-small conversion.
- 901 seven-digit and 901 nine-digit fractions per legacy type: a `.1234567`
  representative plus neighbors of every one of 300 subsecond tick boundaries.
  Datetime is exercised in the last second of a day; smalldatetime in the last
  minute's 29th second, including midnight carry.
- Seven-digit witnesses use numeric `DATETIME2FROMPARTS` converted to `datetime`
  first, then to `smalldatetime`. Direct datetime2-to-small instead uses the
  30-second boundary. A dedicated contrast also proves the direct datetime2
  maximum-datetime saturation, which is not the native overflow contract.
- Nine-digit non-tie witnesses use native fractional-day conversion at the
  1900 epoch before adding integer seconds/days. Exploratory probes found that
  floating-day conversion biases some exact half-tick ties downward, so those
  integral-millisecond ties use `DATETIMEFROMPARTS` instead. Neither float days
  nor datetime2 alone is treated as a universal oracle. The production rational
  rule needs neither; no semantic policy remains deferred.
- The existing 4,500 server-created datetime tick read/write identities per
  combination remain checked against original server storage bytes.

The new unit regression was run **before** the production edit: 0 passing,
1 failing, with `RangeError: DateTime requires millisecond-aligned input`.
Final tests cover exact half-ticks and +/-1ns neighbors, the repeating rational
29.998333333/29.998333334 minute boundary, unchanged millisecond inputs,
calendar normalization, nulls, invalid classes/ranges, minimum carry-in, maximum
overflow, fragmented results, prepared values/outputs, refusal before request
or stream effects, and live failure followed by finer-input connection reuse.

### Fresh executed validation

Client: **Windows x64, Node 26.13.0**, using the existing installed toolchain.
The initial lint found only two test-indentation errors; ESLint fixed them,
then the complete existing lint/type command passed. No dependency installation
was attempted or new locked-install qualification claimed.

```powershell
# Run this command in a separate process for each TZ:
$env:TZ = 'UTC' # also Asia/Kolkata, America/Los_Angeles
node .\node_modules\mocha\bin\mocha.js --forbid-only --reporter dot test\unit\temporal-test.ts test\unit\connection-config-validation.ts test\unit\parameter-contract-test.ts
npm run lint
npm run build
git --no-pager diff --check

# Per task-owned server, in a separate process for each of the same three TZs:
$env:TEDIOUS_TEMPORAL_SQL_PORT = '<localhost-only mapped port>'
$env:TEDIOUS_TEMPORAL_SQL_PASSWORD = '<ephemeral fixture password>'
node .\node_modules\mocha\bin\mocha.js --forbid-only --timeout 30000 --reporter dot test\integration\temporal-test.ts
```

| Check | Fresh result |
| --- | --- |
| Focused temporal/config/parameter units | 93 passing per timezone, 279 total; zero failures/skips |
| ESLint and TypeScript (`npm run lint`) | Passed |
| Babel and declaration build (`npm run build`) | Passed, 107 source files |
| Whitespace validation | Passed |
| SQL Server 2022, TDS 7.4 | 65 passing per timezone, 195 total; zero failures/skips |
| SQL Server 2025, TDS 7.4 | 65 passing per timezone, 195 total; zero failures/skips |

Final live matrix: **390 passing test executions** over six server/timezone
combinations, with **66,624** counted native binary storage comparisons from the
millisecond, finer-boundary and tick-identity cases. The preliminary 64-case
2022 runs are not added to these final counts.

| Database host (not client OS) | Version | Host OS | Image identity |
| --- | --- | --- | --- |
| SQL Server 2022 CU27-GDR | 16.0.4305.5 | Linux x64, Ubuntu 22.04.5 LTS | `mcr.microsoft.com/mssql/server@sha256:cf8f0ab2ebe61feec2eed2629061a07d247f791c2a8ddda74a4ac9f06a291718` |
| SQL Server 2025 CU10 | 17.0.5035.5 | Linux x64, Ubuntu 24.04.5 LTS | `mcr.microsoft.com/mssql/server@sha256:245f6b1c8903edae52cb20fa31419cefcde1a49938bb8c3447099011fc871ca3` |

Both servers used task-owned disposable Docker instances, localhost-only ports,
SQL-password authentication, encryption and trusted fixture certificates.
No unrelated container or Windows SQL service was modified.
Both task-owned containers were removed after the final reviewed runs.

### Remaining qualification boundaries

This follow-up does **not** freshly qualify Node 22/24, Linux/macOS clients,
Windows database hosts, Azure SQL, other authentication/TLS topologies, all
TDS versions, a full unit run or a locked development installation. None is
counted as a pass or hidden as a skip. Historical results cannot promote these
changed bytes to a qualified package.

No replacement tarball was created, installed in a consumer or published.
A replacement must have a new immutable package identity and fresh qualification
before consumption; the earlier 51034 candidate and its receipts remain bound
only to the old bytes. The requester's subsequent authorization covers committing
and pushing the dedicated branch, not package publication, a new PR, upstream
contribution or Prisma legacy-type integration.

### Independent Rubber Duck review

An independent read-only Rubber Duck reviewed the implementation, caller
boundaries, oracle construction, tests and documentation. No blocking
correctness finding was identified. It found two accuracy issues, both fixed:
stale `useNewTypes` public JSDoc (also emitted in declarations), and an incorrect
comment claiming the integer numerator exceeded Number's safe range. BigInt
instead makes the exact rational floor explicit. Its suggested additional
live 45.1234567-second smalldatetime witness was also added.

The reviewer independently ran the 93 focused units under
America/Los_Angeles and counted 65 live cases with Mocha dry-run. It did not
execute SQL Server, lint or build; those results above are the parent's
execution evidence, not independent live validation.
After addressing the findings and adding the live witness, the parent reran
lint/types, the JS/declaration build, whitespace validation and all six live
server/timezone combinations: the final results above remained green.

### ADO reporting blocker

The final progress-comment submission to AB#51033 failed because the Azure
DevOps integration access token expired. The existing Azure CLI path also could
not acquire an ADO token (ambiguous cached accounts). No login/account settings
were changed, and the requester was unavailable to refresh the connection.
The prepared progress update is retained outside the checkout for retry.
**No remote progress update or task closure is claimed.** The last observed
ADO state was Active; the earlier millisecond-limit closure wording must still
be superseded remotely once authentication is restored.

## 2026-12-16 (IST) / AB#51034: PR #8 replacement candidate, non-live only

Status: **clean locked build and installed non-live checks passed; installed
SQL Server qualification BLOCKED**. This is a local, private replacement
candidate for consuming PR #8's finer native legacy inputs, not a package
promotion, publication, ADO closeout or completed downstream integration.

### Exact source and artifact identity

| Field | Value |
| --- | --- |
| Source repository | `https://github.com/Ananya2/tedious` |
| Source commit | `49ac9607c721a6f357a95fc35681dfc2fd033012`, merged PR #8 |
| Source tree | `82ce216258e37d34219ee1ca7843939d3ed09110` |
| Source patch | None; the candidate uses the unmodified merged source |
| Source lock SHA-256 | `a2774e15124f64026403cd8732e23a0e4d4689e5f13903129d56bec65f4b80cc` |
| Candidate version | `0.0.0-internal.temporal.g49ac9607c721` |
| Local tarball | `tedious-0.0.0-internal.temporal.g49ac9607c721.tgz` |
| Tarball bytes | `794435` |
| Tarball SHA-256 | `56b317e1ad4e3424b080a46632ca0f630636d98419d066257b9ba97a9c40be64` |
| Tarball SRI | `sha512-h3pUfzlKnF5oBK0vjglMz1OWtlXOxH0fwoERktEr+c4wX1YT63PIisYL+/JzYxWDKv39i3KHy8ZmR0TkI8FR3A==` |
| Packaging harness SHA-256 | `d6416a0baf087f4b6f005983f56a3ca5b3f23468d141813e1d79429fd1dd263e` |

The candidate was built before this documentation-only follow-up. Its source
and manifest `gitHead` remain the commit above, not the later evidence commit.
No cancellation PR #9 changes or other unmerged source were included.

### Clean build and retained failed attempts

Client: Windows 11 Enterprise x64, OS version `10.0.26300`, Node `24.22.1`,
npm CLI `11.20.0`. Runtime selection and the final task-owned npm cache were
process-local; no shared checkout dependencies, registry, TLS or global runtime
settings were changed.

The first default attempt installed the locked dependencies and passed
lint/types, then reported **836 passing / 1 failing** in the unchanged,
flag-off `SmallDateTime` local-DST date fixture under the host
`Asia/Calcutta` timezone. The fixture's selected tests passed under explicit
UTC (**4 passing**). No compatibility code was changed to conceal that failure.
Full-unit success below applies to UTC, not every host timezone.

A fresh task-owned cache reproduced the feed's 404 for locked `npm@11.21.3`.
The final attempt seeded that private cache with existing cached tarball bytes
verified against the unchanged source lock's SHA-512 integrity, using normal
`npm cache add`. It did not substitute a version, disable TLS or establish fresh
feed availability.

With `candidateOutput` set to a new directory outside the clean checkout, the
unmodified default command was rerun:

```powershell
$env:TZ = 'UTC'
node .\test\temporal-contract\package-candidate.js $candidateOutput
```

| Check | Result |
| --- | --- |
| Clean locked development/runtime installation, lifecycle scripts disabled | Passed; 903 packages |
| Installed build tools versus source lock | Exact match |
| ESLint and TypeScript | Passed |
| Full native units, UTC | 837 passing |
| Normal Babel and declaration build | Passed; 107 source files |
| Second build and pack | Passed; byte-identical tarball |
| Source commit/tree and lock stability | Passed |

The clean build is not `--existing-toolchain` mode. Babel `7.29.7`,
TypeScript `6.0.3`, Mocha `12.0.3` and ESLint `9.39.4` match the source lock.
The installed development dependency `npm@11.21.3` is distinct from the
explicitly selected npm CLI `11.20.0`.

### Isolated installed non-live consumer

A separate empty consumer pinned this exact tarball, TypeScript `6.0.3` and
`@types/node@24.19.4`. It passed:

```text
npm install --ignore-scripts --no-audit --no-fund
npm ci --ignore-scripts --no-audit --no-fund
node node_modules/typescript/bin/tsc --strict --noEmit --target es2024 --module node16 --moduleResolution node16 --types node consumer.ts
```

- Installed version, `gitHead`, consumer-lock SRI and tarball SHA-256 matched
  the candidate receipt. All **314 installed library files** matched the normal
  reproducibly packed build by relative path and content SHA-256.
- Strict declarations covered public configuration and all six temporal
  parameter families, including finer legacy inputs and a typed-null output.
- A task-local, non-live harness used only public package imports and exposed
  type writers with a writer-buffer test double. It passed **89 selected fixture
  checks per process**, **267 total**, in separate UTC, Asia/Kolkata and
  America/Los_Angeles processes on Node `24.22.1`.
- Those checks include CommonJS/ESM Temporal identity, finer tick neighbors and
  exact ties, minute/midnight carry, minimum carry-in, maximum overflow,
  ISO-equivalent calendars, typed nulls, invalid classes, unchanged omitted/false
  behavior and retained modern precision rejection.

These are installed-byte/API/writer-fixture checks, **not live SQL, parser,
server conversion-oracle or independent-review executions**. The task-local
harness is not a new committed repository runner.

| Local validation input | SHA-256 |
| --- | --- |
| Consumer lock | `05b2c53fc965e5ae34a87038810d690e1922f739bf752573e34aae29d7246067` |
| Non-live harness | `56f559a8b694536316b54ddd3bc91d4c7c70ac02745ad582844a3fbfd74c0bcf` |
| Declaration fixture | `6e72d330b2793fb7d2d19040a4f67f99cc708329ff0b31910bac41cdc9dce689` |

### Remaining gates and ownership

- **Installed SQL Server 2022/2025 execution is BLOCKED:** no endpoint was
  configured or approved. No SQL resource was provisioned or borrowed.
  Earlier PR #8 source-level live results do not qualify this new tarball.
- No Linux installed-package execution, additional runtime, authentication/TLS,
  wrapper, ORM or package-distribution qualification is added by this receipt.
  macOS is not a pending gate under the current downstream MVP scope.
- The existing `g3d9e63f7c72e` candidate and mssql-prisma selection remain
  unchanged. Modern-four 51035 qualification does not depend on promoting this
  replacement; Prisma legacy integration remains separately scoped in 51299.
- Only this sanitized documentation follow-up was authorized for a new feature
  branch and Git push. Native binaries, receipts containing local paths,
  credentials and raw infrastructure data are not committed or uploaded.
  No PR, registry/feed/release publication, ADO mutation or upstream push is
  performed. This does not claim full 51034, M12 or downstream completion.

## 2026-12-16 (IST) / AB#51034: PR #8 installed live follow-up

Status: **bounded Windows/Linux installed-package checks passed; separate
human delivery/promotion approval remains pending**. The requester subsequently
authorized task-owned local fixtures. This section supersedes the earlier lack
of live access, not the earlier execution history or the distribution gate.

### Fixed artifact and separately versioned validation

The tarball is unchanged: source `49ac9607c721a6f357a95fc35681dfc2fd033012`,
tree `82ce216258e37d34219ee1ca7843939d3ed09110`, version
`0.0.0-internal.temporal.g49ac9607c721`, 794435 bytes, SHA-256
`56b317e1ad4e3424b080a46632ca0f630636d98419d066257b9ba97a9c40be64`.
The SRI, source lock and clean UTC build identity above remain unchanged.
No cancellation PR #9 source was included.

The [installed consumer](test/temporal-contract/installed-consumer.js) was
extended after that build, without changing production code or rebuilding the
tarball. Its identity is separate from the artifact's `gitHead` and from the
original build receipt's consumer-harness hash:

| Validation identity | Value |
| --- | --- |
| Executed harness Git blob | `7346203e953b3fa4ada75d2c3169b2c0e41faed2` |
| Executed harness SHA-256 | `7420c01d1677c1afb64eb521d36fd3d10ee6a7733fb3a182f8851d5edc3d4f2b` |
| Shared Windows/Linux consumer lock SHA-256 | `c9b2c000c3d49abf5273149268907061c631a02cd8f8d3fa0d39ad57bde82807` |
| Task-local installed-identity helper SHA-256 | `bde6d971094b083812b08e76545b84ed4397c1ded21c39bcb4c2d8c04d53184f` |
| Original build receipt SHA-256 | `ad5ed05c54f5a8e01896bc0333aefd6e2b85c7b67f7e6f18eca5b419e519d0d3` |
| External sanitized qualification receipt SHA-256 | `258b2e7a5fd2cf39682d377a0c45e1f7b7a0ed84afcd53bb9d9539a15c5a5950` |
| Sanitized final matrix SHA-256 | `47aae5545a7742706db2c8afb063f5f3915055099dbb9b5ecf2e1099e3c08377` |

These are external qualification receipts, not newly embedded tarball files.
The historical documentation inside the fixed package was not rewritten.
No local paths, credentials, raw infrastructure profiles or native binaries
are included in this Git follow-up.

### Installed clients and exact-byte checks

- Windows 11 Enterprise x64, version `10.0.26300`, Node `24.22.1`,
  npm CLI `11.20.0`.
- Ubuntu `24.04.5` LTS x64 **container client**, Node `24.22.1`, using the
  locked `npm@11.21.3` CLI. The container runs on Docker Desktop/WSL2
  (`6.18.64.2-microsoft-standard-WSL2`), not a bare-metal Ubuntu host.
  The existing Ubuntu 26/Node 22 WSL distribution was not used as profile proof.
- The task-local Linux runtime was `node-linux-x64@24.22.1`, SRI
  `sha512-ogMoFZRQLCX7VpzQAtfs7q0DVFa7D79LKhmttHZNGJrz0Yp5/LtU0MISM7gvThSo6AbVelac9uVu9Jfm1464ow==`.
  No global runtime, registry, feed or CA settings were changed.

Each client used the same exact tarball and frozen consumer lock, with
`mssql@12.8.1` deduplicated onto that Tedious, TypeScript `6.0.3` and
`@types/node@24.19.4`. Windows install plus `npm ci` replay passed; Linux
`npm ci --offline --ignore-scripts --no-audit --no-fund` passed from the
task-owned cache. Both strict declaration consumers passed.

The identity helper checked version, source `gitHead`, tarball SHA-256, lock
SRI, pinned consumer lock, and wrapper-to-Tedious module identity. All
**327 packaged files** matched a task-owned `tar` extraction of the fixed
tarball; all **314 library files** also matched with no extra library files.
The extraction is an operator-performed input to the helper, not a
self-contained extractor. Extra installed files outside `lib` were not checked.

The helper's array-form library inventory SHA-256 is
`20d15a2b525f68e37afb1ddc6e8b99ccda79cdbbc40602a7852ab12be785ca80`.
The proposed digest in mssql-prisma's existing qualified-verifier object/path
format is
`77c800d2e1184a1271481ff7931397cc7fb0fdef9811440efb4a1e57b123c1a2`.
These formats are different. The latter is a proposal value, not evidence that
the current verifier, its old package pin or a protected CI lane was changed.

### Final installed live matrix

The existing installed-consumer command was run in a separate process for each
client, server and requested timezone, using only task-owned fixture settings:

```powershell
node .\test\temporal-contract\installed-consumer.js $installedConsumer
```

| Client | SQL Server / database-host OS | Timezone runs | Selected checks |
| --- | --- | --- | --- |
| Windows 11 x64, Node 24.22.1 | 2022 `16.0.4305.5` / Ubuntu 22.04.5 container | 3 | 897 |
| Ubuntu 24.04.5 container x64, Node 24.22.1 | 2022 `16.0.4305.5` / Ubuntu 22.04.5 container | 3 | 897 |
| Windows 11 x64, Node 24.22.1 | 2025 `17.0.5035.5` / Ubuntu 24.04.5 container | 3 | 897 |
| Ubuntu 24.04.5 container x64, Node 24.22.1 | 2025 `17.0.5035.5` / Ubuntu 24.04.5 container | 3 | 897 |

Final total: **12 successful runs, 299 selected fixture checks per run,
3588 total**. This counter is not a Mocha-test or SQL-statement count.
The preliminary 12 runs of the earlier 231-check harness are excluded.
Every final result records the exact installed version/source and executed
harness SHA-256. Negotiated TDS was `7_4`; the fixture reads the existing
connection configuration only for this diagnostic, pending a public accessor.

Requested timezones were verified against the actual `Intl` result and January/
July 2024 `Date.getTimezoneOffset()` values in every matrix result:

| Requested timezone | Observed effective timezone | January / July minutes |
| --- | --- | --- |
| UTC | UTC | 0 / 0 |
| Asia/Kolkata | Asia/Calcutta | -330 / -330 |
| America/Los_Angeles | America/Los_Angeles | 480 / 420 |

The 17 finer legacy vectors now cover ordinary rows, output parameters and
prepared execution, including ties/neighbors, 29.998/29.999 and 45-second
rounding, leap-day carry, minimum carry-in and maximum stored values.
Native binary columns must be Buffers of the expected length and equal the
numeric SQL storage constructor's bytes. These witnesses confirm
contract-authored stored labels; they are not a new independent sub-100ns
SQL conversion oracle. The earlier PR #8 source-level oracle evidence remains
separate.

Four rounded-range failures must be `EPARAM` with a `RangeError` cause and
are followed by successful finer-input queries. This proves pre-wire rejection
does not poison subsequent execution, not wire-failure recovery. Existing
typed-null, modern precision, default/flag-off, live cancellation/reuse and
known wrapper-limit checks remain. No assertion or 15-second request deadline
was weakened.

### Review, cleanup and remaining delivery gate

Independent read-only Rubber Duck review and a focused follow-up found no
blocking correctness defect. Provenance, effective-timezone, binary-shape,
finer prepared/output coverage and test-config scope observations were
addressed. The reviewer recomputed the vectors and inspected code/receipts;
it did not execute live SQL. Actual-file syntax and focused ESLint passed.
The 837-unit/two-build results above remain the original artifact-build receipt,
not a new full-suite run for this later test/documentation commit.

SQL versions ran sequentially with bounded CPU/memory, loopback-only published
ports, a uniquely labelled private fixture network and ephemeral credentials.
All owned containers, anonymous volumes, network and encrypted credential file
were removed, with ownership and absence verified. Unrelated MCP containers,
sibling fixtures, shared checkouts and settings were not changed.

The prior unchanged flag-off non-UTC DST unit failure remains recorded above;
these installed checks do not erase it or prove every legacy `Date` behavior.
No native bare-metal Linux, Windows SQL host, other runtime/architecture,
Azure/Entra, production TLS or full-MVP qualification is claimed. macOS is not
a pending gate in the current downstream scope. The observed node-mssql
`Request.input`/Temporal coercion and per-row variant-metadata limitations remain.

**Separate object-scoped human approval for private ADO delivery/promotion is
still pending.** An unavailable-user fallback was not treated as approval.
No binary/ZIP was uploaded, no approval was self-issued or bypassed, and no
current `g3d9e63f7c72e` selector or protected workflow was changed. Modern-four
51035 and Prisma legacy integration 51299 remain separate; these native results
do not certify their integration or a public release.
