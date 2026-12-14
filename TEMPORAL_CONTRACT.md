# Temporal transport contract and regression baseline

Status: **AB#51031 implements exact `date`, `time` and `datetime2`;
AB#51032 adds exact, offset-preserving `datetimeoffset` in this fork**.
The requester approved implementation on 2026-12-04 with
one shared `useNewTypes` switch, replacing the proposed temporal-only option.
AB#51033 adds native legacy conversion and incorporates merged AB#51032.
The requester approved removing the remaining millisecond-only legacy input
restriction on 2026-12-14; finer inputs use native tick/minute conversion.
The existing flag-off `Date` API and defaults are unchanged. Package publication,
upstream integration and complete MVP/platform qualification are not implied.

## Scope and provenance

- The implementation destination is `Ananya2/tedious`, explicitly selected by
  the requester. It is not a private package registry or an authorization to
  publish packages or contribute to `tediousjs/tedious`.
- Baseline branch: `temporal/51030-contract-baseline` (merged).
- Implementation branch: `temporal/51031-exact-transport`, based on
  `c608c2dcd37c1cc2a9ed46f2af2acd4d840ff2d5`.
- Offset branch: `temporal/51032-exact-datetimeoffset`, stacked on
  `a8abc84b4be38aeeacee4be78efc1651834bc5ed` (PR #2).
- Fork base: `61fb18413ed1a06799ae79a11f0466693ad20e86`, matching
  `origin/master` when work began. The package identifies itself as
  `tedious@0.0.0-dev`; it is not the Prisma consumer's released `20.3.8`.
- Follow the existing TypeScript, Mocha, ESLint, declaration-build and MIT
  attribution conventions. No repository-specific `AGENTS.md` was present.
- Required families: `date`, `time(0..7)`, `datetime2(0..7)`,
  `datetimeoffset(0..7)`. Legacy `datetime` and `smalldatetime` are separately
  reviewable. Decimal is independently owned and is not a prerequisite.
- Excluded: temporal tables, `rowversion`/`timestamp`, aliases, new ORM APIs,
  catalog/DDL implementation, decimal changes and package publication.

The accompanying [evidence receipt](TEMPORAL_BASELINE_EVIDENCE.md) distinguishes
source inspection, executable reproductions, public-contract feasibility and
unverified integration requirements.

## Native API and remaining proposals

Use one connection option, `options.useNewTypes: boolean`, default `false`.
This is the shared opt-in for new datatype representations, not a per-family
flag. It implements the four modern types and two legacy types below; decimal
and other migrations remain separate. It does not duplicate or alias upstream
PR 1839's proposed read-only `decimalAsString` option. Omitted/false keeps today's
accepted inputs, `Date` outputs, `useUTC` interpretation and sidecar behavior.
Do not silently fix the legacy path as part of enabling the new path.

With the option enabled:

| SQL type | Parameter and result representation | Stored meaning |
| --- | --- | --- |
| `date` | `Temporal.PlainDate` | Calendar day; years 0001..9999 |
| `time(p)` | `Temporal.PlainTime` | Time of day, exact to declared `p` |
| `datetime2(p)` | `Temporal.PlainDateTime` | Local calendar fields, exact to `p` |
| `datetimeoffset(p)` | Fixed-offset `Temporal.ZonedDateTime` | Instant and the supplied whole-minute offset |
| `datetime` | `Temporal.PlainDateTime` input, including sub-millisecond fractions; SQL storage-value millisecond labels on output | Native 1/300-second tick identity, not exact rational ticks as nanoseconds |
| `smalldatetime` | `Temporal.PlainDateTime` input, including sub-millisecond fractions; whole-minute output | Native SQL-compatible minute rounding |

Internal `DateTimeN` is supported only as nullable result metadata (length 4 or 8), not
as a parameter type. Unrelated existing datatypes retain their behavior.

Use `@js-temporal/polyfill@0.5.1` as the explicit module-scoped
implementation on Node 24 and the other supported Node versions. Its published
engine requirement is Node >=12 and its license is ISC. Import the same
implementation regardless of whether a host provides native Temporal. Do not
mutate `globalThis`, silently fall back to `Date`, or require Node 26.
Tedious re-exports its `Temporal` namespace so callers can construct
the exact supported classes without depending on package deduplication or an
ambient native implementation. The dependency, export and declarations are now
implemented for 51031 and reused unchanged by 51032. The external package retains its ISC license; no library
internals are copied into Tedious.

Enable the mode on a connection, then construct values with the exported
implementation. For example, inside a connected client's request:

```js
const { Request, TYPES, Temporal } = require('tedious');
// Configure that client's Connection with options: { useNewTypes: true }.
const request = new Request('SELECT @value', (error) => {
  if (error) console.error(error);
  connection.close();
});
request.addParameter('value', TYPES.DateTime2,
  Temporal.PlainDateTime.from('2026-12-04T12:34:56.1234567'), { scale: 7 });
request.on('row', (columns) => console.log(columns[0].value.toString()));
connection.execSql(request);
```

All new-mode temporal parameters retain the shared opt-in's TDS 7.3.A minimum,
including the legacy types. Their native wire formats also exist on older
protocols, but expanding the opt-in's protocol qualification is outside 51033.
The flag-off legacy API retains its existing protocol behavior.
A prepare call requires
only parameter names, types and optional scales, not values; values are validated
when executing it. Supply explicit `null` for an output parameter's initial
value or a typed SQL NULL. Omitted execution values are not implicit NULLs.
For prepared output parameters, pass an explicit null in the `execute` value
map as well (for example, `{ outputValue: null }`).
Invalid prepare declarations emit the request's `error` event asynchronously;
they do not start an execution, change an active execution's state, or complete
its callback or cancellation ownership.

Accept instances of the selected implementation with the exact class for the
SQL type. Reject strings, `Date`, plain objects, named-zone `ZonedDateTime`
values (except the fixed `UTC` identifier) and wrong Temporal classes in the new mode; avoid implicit parsing or
coercion. Application strings belong at the explicit Prisma codec boundary.
Acceptance of other Temporal implementations is not promised by this proposal
and must not be added through structural duck typing without a concrete need.

`useUTC` has no effect on the new representations. No host timezone or DST
rules enter calendar arithmetic, validation or serialization. SQL uses the ISO
calendar: non-ISO Temporal calendar annotations preserve their underlying ISO
day and are returned in the ISO calendar, not as stored calendar annotations.
Fixed-offset zones are required for `datetimeoffset`; preserve the numeric offset, not the
original spelling (`Z` and `+00:00` mean the same stored offset).
Construct offset inputs with, for example,
`Temporal.PlainDateTime.from('2024-01-01T00:15:00.1234567').toZonedDateTime('+05:30')`.
`UTC` is accepted as fixed zero; all offset results use a numeric fixed zone
such as `+05:30` or `+00:00`. IANA zones such as `Asia/Kolkata` are rejected
even when their current offset would fit: their rules are not stored by SQL.

The datetimeoffset TDS payload contains UTC day/time fields followed by signed
offset minutes. The exact writer derives those UTC fields from the supplied
instant, not the host timezone, and writes the supplied offset. Decoding applies
that offset to the UTC fields, preserving both instant and local calendar fields.
Tedious does not route the exact value through a `Date` or temporal text payload.
The pinned Temporal polyfill internally uses `Date` for calendar arithmetic while
retaining microseconds and nanoseconds separately; this is not a millisecond-only
transport intermediary. Formatting a numeric `+HH:mm` zone identifier for the
Temporal constructor is not string transport.

## Precision, ranges and validation

- `scale` is the SQL fractional-second precision for `time`, `datetime2` and
  `datetimeoffset`. It must be an integer from 0 through 7. New-mode
  default for the implemented types: 7, including typed nulls; an explicit 0 remains 0. Precision metadata
  is separate from the Temporal value, which does not retain declared scale.
- For the three fractional exact types (`time`, `datetime2`, `datetimeoffset`), nanoseconds must be divisible by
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
  knowable. Normal RPC validation retains the existing parameter-named
  `RequestError` (`EPARAM`) and cause. Prepared resolution and writer failures
  use parameter-named `InputError` with the original cause; no parallel error
  hierarchy is introduced.
- Server values with impossible metadata/ranges must produce explicit decode
  errors, never clipped values. Metadata validation also applies to nulls
  omitted by an NBC bitmap and to encrypted temporal PLP wrappers.
  Existing request error/completion and connection
  discard rules still apply. Prove safe reuse or explicit discard in later
  native integration tests; this slice does not redesign connection lifecycle.

Use integer calendar days and integer scaled time units on the exact path.
The maximum `time(7)` count, 863999999999, is within JavaScript's safe integer
range. Do not route exact input through `Date.parse`, millisecond-only carriers
or the legacy fractional sidecar properties.

### Legacy types: a different conversion contract (51033)

`datetime` has 300 ticks per second. Results use SQL's millisecond display
labels `.000`, `.003`, `.007`, etc.; serializing a decoded value must reproduce
its native tick. Native inputs, including microsecond/nanosecond fields, round
to the nearest tick, with exact half-tick ties rounded upward.
Handle day carry before range validation; reject rounded values outside
1753-01-01 through 9999-12-31 23:59:59.997. Do not claim that a finite decimal
nanosecond representation exactly expresses every 1/300-second tick.
Thus `.998` on the last day becomes `.997`, but `.999` overflows and is rejected.
A value immediately before the lower bound may round into the stored range.

`smalldatetime` uses SQL-compatible rounding of native inputs to stored minutes.
The conversion-oracle fixtures must distinguish 29.998 from 29.999 seconds,
include 12:00:45, and verify midnight carry and overflow at
2079-06-06. The stored range starts at 1900-01-01. Finer inputs first round to
`datetime` ticks, then to the nearest stored minute, with half-minute ties up.
Thus 29.998333333 seconds rounds down, but 29.998333334 rounds up.
Both types accept `.1234567`; neither stores seven fractional digits unchanged.
For `N` integer nanoseconds since midnight, the tick count is exactly
`floor((3*N + 5,000,000) / 10,000,000)`, evaluated with BigInt before conversion
to a safe integer tick count. There is no preliminary millisecond truncation.

The millisecond oracle is native `DATETIMEFROMPARTS`, followed by conversion from
`datetime` to `smalldatetime` for minute rounding. SQL Server 2022 and 2025
agree: 29.998 seconds rounds down, 29.999 and 45 seconds round up, with carry
before stored-range validation. A direct `datetime2` cast is **not** an
equivalent oracle: it uses a different minute boundary and can saturate the
maximum `datetime` value. The native contract explicitly rejects rounded
overflow rather than reproducing that saturation. SQL `DATEPART(millisecond)`
can expose the truncated underlying fraction (for example 996 for the `.997`
display label), so storage verification uses native binary values, not that
display-component proxy.

For finer-input witnesses, the live suite converts numeric `DATETIME2FROMPARTS`
100ns fractions to `datetime` first, then to `smalldatetime`. Below 100ns,
native numeric fractional-day conversion at the 1900 epoch independently
witnesses tick-boundary neighbors before integer seconds/days are added.
Floating-day conversion can bias exact half-tick ties downward, so those ties
(always integral milliseconds) instead use `DATETIMEFROMPARTS`. These are
test-only, bounded oracles, not production casts or a general float conversion
contract. Every one of 300 subsecond tick boundaries has neighboring witnesses.
The rational rule extends those witnesses to Temporal's integer nanoseconds;
SQL's datetime2 constructor alone cannot witness sub-100ns precision.

Conversion uses integer day/tick/minute arithmetic and Temporal calendar
operations only. There is no `Date`, temporal text, parsing or fractional
sidecar intermediary. Fixed and nullable results validate native ranges.
Nullable metadata must declare length 4 or 8 even for nulls; non-null body
lengths must match that declaration. Legacy
`sql_variant` subtypes require zero property bytes and exactly 4 or 8 data bytes.

The Prisma exact-value boundary instead rejects any legacy input whose value
would change in storage. For `datetime`, equality means the canonical SQL
millisecond tick label survives encode/decode, not that `.003` is an exact
nanosecond representation of 1/300 second. For `smalldatetime`, inputs must
already be whole minutes. Rejecting an inexact input is not a substitute for
fixing native Tedious conversion. Neither legacy fix may change the default
`Date` behavior without a separately approved compatibility decision.

## Transport-path audit and implementation gates

The status below applies to `date`, `time`, `datetime2`, `datetimeoffset`, `datetime` and
`smalldatetime` on this branch.

| Path | Current owning boundary | 51031/51032/51033 disposition |
| --- | --- | --- |
| RPC and prepared parameters | `resolveParameter`, `RpcRequestPayload`, type writers | Supported; exact class/metadata validation before execution, including prepared declarations and typed nulls |
| Row / NBC row results | Shared `readValue` via token readers | Supported; byte-at-a-time token tests exercise the shared route |
| Output parameters | `ReturnValueTokenReader` also calls `readValue` | Supported; live procedure outputs, nulls and scale-7 precision tested |
| `sql_variant` results | Variant dispatch in `value-parser.ts` | Exact values and per-value temporal subtype/scale metadata supported for the six implemented subtypes; scale/length/property validation remains explicit |
| `sql_variant` parameters | Currently explicitly unimplemented | Remain refused; do not introduce implicit string transport |
| Bulk load | Column registration | Temporal columns refused at `addColumn`, before request execution |
| TVP | `tvp.ts` resolves the table before iterating rows | Temporal columns refused before execution or consuming streamed rows |
| Always Encrypted temporal paths | Parameter resolution and result metadata | Refused when temporal encryption is requested/identified; no encryption qualification claimed |

The legacy `resolveParameter` adapter intentionally does not pass connection options
to legacy `validate`; TVP cells also call `validate` without options. Merely
adding an option to a writer cannot implement this contract. Keep the new
validation at the existing owning boundary. 51031/51032 dispatch the four exact
types at the shared `resolveParameter` boundary without changing that legacy
adapter; bulk/TVP paths remain explicit. No connection-lifecycle abstraction is
added. Invalid input is rejected before dispatch and live tests prove subsequent
connection reuse. Malformed results use the existing parser-error/socket-error
path, which discards the connection rather than trying to resume a corrupt
TDS response.
The 51034 lifecycle audit additionally covers malformed original responses
after cancellation, not only malformed attention acknowledgements. Cleanup
handlers are initialized before that early state transition.

The live temporal suite honors `TEDIOUS_TDS_VERSION` (or the configured version,
defaulting to 7.4) and checks the negotiated version. On 7.3.A, 7.3.B and 7.4 it
runs native temporal transport cases. On 7.1/7.2 it instead verifies explicit
parameter rejection and subsequent connection reuse; it does not silently
substitute 7.4 for an unsupported protocol.

### sql_variant precision scope

A `sql_variant` column's metadata describes the variant container, not the
subtype of each row. The embedded temporal scale is validated and used to
decode the exact value. With `useNewTypes: true`, non-null temporal variants
also expose `column.metadata.variantMetadata`:

- `type`: the existing Tedious datatype object for the stored subtype, such
  as `TYPES.Time` or `TYPES.DateTimeOffset`.
- `scale`: the declared scale from 0 through 7 for `time`, `datetime2` and
  `datetimeoffset`. It is `undefined` for the fixed-precision `date`,
  `datetime` and `smalldatetime` subtypes; their precision follows the type.

The outer `metadata.type` remains `TYPES.Variant`, and `metadata.scale`
remains the container's scale (`undefined`). Row metadata is copied only
when per-value metadata is present. Shared `columnMetadata` is never mutated,
and previously delivered rows retain their own subtype and scale.

The value itself remains the exported Temporal instance. Equal values stored
as `time(2)` and `time(7)` remain equal as values, but their nested metadata
distinguishes scales 2 and 7. Consumers can format using that scale without
an extra `SQL_VARIANT_PROPERTY` query, inferred precision or string transport.
Declared scale cannot be recovered from the Temporal value alone.

`variantMetadata` is absent for SQL NULL, non-temporal variants and flag-off
results. A null variant has no embedded subtype or scale to report.
Non-temporal variant metadata, including Decimal, is not expanded by this
temporal feature.
Opt-in decoding explicitly rejects lengths smaller than the variant header
and unknown base type IDs. Temporal properties, scales, lengths and ranges
must validate before per-value metadata is delivered.

The same per-value metadata is retained on a received temporal variant
`RETURNVALUE` token. This does not enable `sql_variant` parameter binding:
input and output parameters declared with `TYPES.Variant` remain unimplemented.
Synthetic output-token coverage is distinct from live public parameter
binding qualification.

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

The requester approved the modern-type implementation with these decisions:

1. Shared `useNewTypes`, unchanged defaults and strict class inputs.
2. Explicit pinned polyfill import, no global mutation, and a `Temporal`
   namespace re-export for constructor/type interoperability.
3. Default scale 7 in the new mode, exact rejection for modern types, and the
   null/undefined distinction.
4. The supported/refused modern-type path matrix and preflight guarantees.

The requester also approved fixed-offset `ZonedDateTime` implementation in 51032.
After PR #5, the requester approved retaining per-value temporal variant
subtype/scale metadata without changing the Temporal value representation.
On 2026-12-14 the requester explicitly approved the bounded 51033 finer-input
implementation, not acceptance of the earlier millisecond-only restriction.
51033 implements native legacy rounding, not Prisma's exact-value rejection.
The source/evidence update does not qualify a replacement installed package:
changed package bytes require a new immutable identity and fresh qualification
before consumption. Earlier 51034 receipts apply only to their original bytes.

AB#51031 implements modern exact transport; AB#51032 builds
offset preservation on it. AB#51033 implements native legacy conversion,
including finer inputs, and need not wait for offsets.
AB#51034 qualifies an immutable package and independent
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
