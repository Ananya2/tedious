# Temporal transport contract and regression baseline

Status: **proposed contract, not an implemented API**. This is the bounded
S10.1 / AB#51030 deliverable. Native behavior changes require explicit contract
and implementation-slice approval. The existing `Date` API and defaults are
unchanged.

## Scope and provenance

- The implementation destination is `Ananya2/tedious`, explicitly selected by
  the requester. It is not a private package registry or an authorization to
  publish packages or contribute to `tediousjs/tedious`.
- Branch: `temporal/51030-contract-baseline`.
- Fork base: `61fb18413ed1a06799ae79a11f0466693ad20e86`, matching
  `origin/master` when work began. The package identifies itself as
  `tedious@0.0.0-dev`; it is not the Prisma consumer's released `20.3.8`.
- Follow the existing TypeScript, Mocha, ESLint, declaration-build and MIT
  attribution conventions. No repository-specific `AGENTS.md` was present.
- Required families: `date`, `time(0..7)`, `datetime2(0..7)`,
  `datetimeoffset(0..7)`. Legacy `datetime` and `smalldatetime` are separately
  reviewable. Decimal is independently owned and is not a prerequisite.
- Excluded: temporal tables, `rowversion`/`timestamp`, aliases, new ORM APIs,
  catalog/DDL implementation, native transport fixes and package publication.

The accompanying [evidence receipt](TEMPORAL_BASELINE_EVIDENCE.md) distinguishes
source inspection, executable reproductions, public-contract feasibility and
unverified integration requirements.

## Proposed native API

Use one connection option, `options.useTemporal: boolean`, default `false`.
This name is a proposal, not an available option. Omitted/false keeps today's
accepted inputs, `Date` outputs, `useUTC` interpretation and sidecar behavior.
Do not silently fix the legacy path as part of enabling the new path.

With the option enabled:

| SQL type | Parameter and result representation | Stored meaning |
| --- | --- | --- |
| `date` | `Temporal.PlainDate` | Calendar day; years 0001..9999 |
| `time(p)` | `Temporal.PlainTime` | Time of day, exact to declared `p` |
| `datetime2(p)` | `Temporal.PlainDateTime` | Local calendar fields, exact to `p` |
| `datetimeoffset(p)` | Fixed-offset `Temporal.ZonedDateTime` | Instant and the supplied whole-minute offset |
| `datetime` | `Temporal.PlainDateTime` with SQL storage-value millisecond labels | Native 1/300-second tick identity, not exact rational ticks as nanoseconds |
| `smalldatetime` | `Temporal.PlainDateTime` | Stored whole-minute calendar value |

Use `@js-temporal/polyfill@0.5.1` as the proposed explicit module-scoped
implementation on Node 24 and the other supported Node versions. Its published
engine requirement is Node >=12 and its license is ISC. Import the same
implementation regardless of whether a host provides native Temporal. Do not
mutate `globalThis`, silently fall back to `Date`, or require Node 26.
Propose a `Temporal` namespace re-export from Tedious so callers can construct
the exact supported classes without depending on package deduplication or an
ambient native implementation. Dependency addition, this export and its types,
and attribution are part of the subsequent approved implementation, not this
baseline.

Accept instances of the selected implementation with the exact class for the
SQL type. Reject strings, `Date`, plain objects, named-zone `ZonedDateTime`
values and wrong Temporal classes in the new mode; avoid implicit parsing or
coercion. Application strings belong at the explicit Prisma codec boundary.
Acceptance of other Temporal implementations is not promised by this proposal
and must not be added through structural duck typing without a concrete need.

`useUTC` has no effect on the new representations. No host timezone or DST
rules may enter calendar arithmetic, validation or serialization. Fixed-offset
zones are required for `datetimeoffset`; preserve the numeric offset, not the
original spelling (`Z` and `+00:00` mean the same stored offset).

## Precision, ranges and validation

- `scale` is the SQL fractional-second precision for `time`, `datetime2` and
  `datetimeoffset`. It must be an integer from 0 through 7. Proposed new-mode
  default: 7, including typed nulls; an explicit 0 remains 0. Precision metadata
  is separate from the Temporal value, which does not retain declared scale.
- For these three exact types, nanoseconds must be divisible by
  `10 ** (9 - scale)`. Reject excess precision rather than truncating, rounding,
  carrying into another day or inferring scale from a string.
- Valid `date`/`datetime2` local dates are 0001-01-01 through 9999-12-31.
  `time(p)` is 00:00:00 through the final representable fraction before
  24:00:00. Reject leap-second strings during application parsing; Temporal
  coercion that would constrain them is not validation.
- `datetimeoffset` requires a whole-minute offset in -14:00 through +14:00.
  Both the local date-time and the corresponding UTC date-time must be in
  0001..9999. Equal instants with different offsets remain distinct values.
- `null` is a typed SQL NULL. In the proposed exact native mode, reject
  `undefined`; the existing flag-off nullish behavior is unchanged. At the ORM
  boundary, omitted/missing is distinct from explicit null and follows the
  existing public contract rather than being silently converted to null.
- Reject invalid class, range, scale, offset and nonrepresentable precision at
  the owning input boundary before that operation writes request bytes, where
  knowable. Retain the existing parameter-named `InputError` wrapping and
  original cause; do not introduce a parallel error hierarchy.
- Server values with impossible metadata/ranges must produce explicit decode
  errors, never clipped values. Existing request error/completion and connection
  discard rules still apply. Prove safe reuse or explicit discard in later
  native integration tests; this slice does not redesign connection lifecycle.

Use integer calendar days and integer scaled time units on the exact path.
The maximum `time(7)` count, 863999999999, is within JavaScript's safe integer
range. Do not route exact input through `Date.parse`, millisecond-only carriers
or the legacy fractional sidecar properties.

### Legacy types: a different conversion contract

`datetime` has 300 ticks per second. Results use SQL's millisecond display
labels `.000`, `.003`, `.007`, etc.; serializing a decoded value must reproduce
its native tick. Millisecond-aligned native inputs use SQL-compatible tick rounding.
Handle day carry before range validation; reject rounded values outside
1753-01-01 through 9999-12-31 23:59:59.997. Do not claim that a finite decimal
nanosecond representation exactly expresses every 1/300-second tick.

`smalldatetime` uses SQL-compatible rounding of native inputs to stored minutes.
The conversion-oracle fixtures must distinguish 29.998 from 29.999 seconds,
include 12:00:45, and verify midnight carry and overflow at
2079-06-06. The stored range starts at 1900-01-01. The treatment of fractions
finer than the documented millisecond boundary must be established against
SQL Server before accepting them. The proposed initial legacy input contract
therefore rejects nonzero microsecond or nanosecond fields for both legacy
types. This explicit limit needs approval; no speculative nanosecond rounding
rule or silently reduced input scope is authorized here.

The Prisma exact-value boundary instead rejects any legacy input whose value
would change in storage. For `datetime`, equality means the canonical SQL
millisecond tick label survives encode/decode, not that `.003` is an exact
nanosecond representation of 1/300 second. For `smalldatetime`, inputs must
already be whole minutes. Rejecting an inexact input is not a substitute for
fixing native Tedious conversion. Neither legacy fix may change the default
`Date` behavior without a separately approved compatibility decision.

## Transport-path audit and implementation gates

No path below supports the proposed mode yet.

| Path | Current owning boundary | Required disposition before enabling mode |
| --- | --- | --- |
| RPC and prepared parameters | `resolveParameter`, `RpcRequestPayload`, type writers | Validate exact class and metadata before serialization; test direct, prepared and typed-null calls |
| Row / NBC row results | Shared `readValue` via token readers | Thread the option through parser options and test chunked decoding |
| Output parameters | `ReturnValueTokenReader` also calls `readValue` | Same exact decoding as rows; include output-null and precision tests |
| `sql_variant` results | Variant dispatch in `value-parser.ts` reuses temporal readers | Preserve subtype precision/offset and test the shared route |
| `sql_variant` parameters | Currently explicitly unimplemented | Remain refused; do not introduce implicit string transport |
| Bulk load | Column metadata and row transform/type writers | Qualify exact input validation and scale, or refuse temporal columns in this mode before starting the bulk request |
| TVP | `tvp.ts` validates cells separately, including streamed rows | Qualify option-aware validation or refuse temporal columns before request execution; late streamed-cell validation is not a preflight guarantee |
| Always Encrypted temporal paths | Separate encryption serialization/metadata | Remain unqualified; audit and explicitly gate unsupported combinations before encryption/request effects |

The baseline `resolveParameter` intentionally does not pass connection options
to legacy `validate`; TVP cells also call `validate` without options. Merely
adding an option to a writer cannot implement this contract. Keep the new
validation at the existing owning boundary (for example a type's existing
`resolve` hook), and keep bulk/TVP paths explicit. Do not enable all paths by
accident or add an unrelated lifecycle abstraction.

## Prisma boundary and dependency gates

Keep target-owned canonical strings, precision metadata and codecs separate
from adapter typed bindings and driver Temporal conversion. Preserve seven
digits and the stored numeric offset through public exports; do not reuse an
unchanged six-digit, UTC-normalizing helper, copy framework internals or add
a shared Prisma target branch.

Proposed canonical text is `YYYY-MM-DD` for `date`, `HH:mm:ss[.fraction]`
for `time(p)`, `YYYY-MM-DDTHH:mm:ss[.fraction]` for `datetime2(p)`, and that
date-time followed by `+HH:mm` or `-HH:mm` for `datetimeoffset(p)`. Fractions
have exactly `p` digits (no decimal point at `p=0`); UTC is `+00:00`.
Normalize equivalent zero-offset spellings, not the value to UTC. The declared
precision remains explicit metadata. A target-owned codec must validate
calendars, ranges and precision before accepting canonical text, rather than
relying on a permissive Temporal parser. Legacy canonical forms use three
millisecond label digits for `datetime` and whole-minute fields for
`smalldatetime`; exact-value acceptance must be tested separately from text
round-tripping.

The public-contract proof establishes feasibility only. It does not qualify
Tedious transport, generated application types, installed-consumer behavior,
SQL execution, migrations or cross-platform parity. S08/G0 prerequisite
evidence must be valid at the selected consumer revision before integration.
An existing unrelated dirty consumer worktree is not modified or qualified by
this slice.

## Review and next-slice approval

The following decisions are proposed together for human contract approval:

1. `useTemporal`, unchanged defaults, strict class inputs and fixed-offset-only
   `ZonedDateTime`.
2. Explicit pinned polyfill import, no global mutation, and a `Temporal`
   namespace re-export for constructor/type interoperability.
3. Default scale 7 in the new mode, exact rejection for modern types, and the
   null/undefined distinction.
4. Native millisecond-aligned legacy coercion versus exact Prisma rejection,
   including the explicit refusal of finer legacy inputs pending SQL-oracle
   evidence and separate approval.
5. The supported/refused path matrix and preflight guarantees.

After approval, AB#51031 implements modern exact transport; AB#51032 builds
offset preservation on it. AB#51033 follows the approved legacy policy and need
not wait for offsets. AB#51034 qualifies an immutable package and independent
review. AB#51035 integrates it into Prisma. AB#51036 requires separate upstream
contribution authorization. Package publication, new PRs and ADO state changes
are not implicit in pushing this baseline branch.

Live SQL Server 2022/2025 tests, Node 22/24/26 behavior as applicable,
UTC/Kolkata/Los_Angeles subprocesses, and Windows/Linux/macOS client evidence
remain separate requirements. A passing synthetic probe is not full M12
support, and an intentional red regression is not a completed native fix.

## Semantic references

- [MS-TDS specification](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-tds/):
  native temporal layouts and scale metadata.
- [SQL Server date/time types](https://learn.microsoft.com/en-us/sql/t-sql/data-types/date-and-time-types-transact-sql):
  supported ranges and storage precision.
- [SQL Server smalldatetime](https://learn.microsoft.com/en-us/sql/t-sql/data-types/smalldatetime-transact-sql):
  documented 29.998/29.999-second conversion boundary.
- [SQL Server datetimeoffset](https://learn.microsoft.com/en-us/sql/t-sql/data-types/datetimeoffset-transact-sql):
  local/UTC range validation and numeric offset.
- [Temporal polyfill](https://www.npmjs.com/package/@js-temporal/polyfill/v/0.5.1):
  proposed dependency; no dependency or licensing change is made by this slice.
