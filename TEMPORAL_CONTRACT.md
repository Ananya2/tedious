# Temporal transport contract and migration

Status: local preparation for the temporal-only 21.0 proposal in
[tediousjs/tedious#1865](https://github.com/tediousjs/tedious/issues/1865).
The requester approved this alignment on 2026-12-17. This is not maintainer
acceptance, an upstream contribution, package publication or full Prisma M12
qualification. Numeric and JSON changes are outside this slice.

## Runtime and breaking API

All six SQL temporal families use `globalThis.Temporal`. There is no opt-in
flag, bundled runtime polyfill or Temporal namespace export from Tedious.

- On Node 26+, use the native global.
- On Node 22/24, install `temporal-polyfill` in the application and load
  `temporal-polyfill/global` before using temporal values. Tedious does not
  install, select or mutate the application's global implementation.
- Applications constructing non-ISO/non-Gregorian calendar values need
  `temporal-polyfill/full/global`; the basic entry point supports only ISO and
  Gregorian calendars. The test bootstrap uses the full entry point to retain
  non-ISO calendar normalization coverage on older runtimes.
- Importing Tedious and using unrelated scalar types do not require Temporal.
  Temporal parameter operations and non-null temporal decoding fail clearly
  if it is unavailable; there is no fallback to `Date`.
- Construct inputs with the same global Temporal implementation Tedious uses.
  Instances from another implementation are not promised to interoperate.

```js
async function main() {
  if (typeof globalThis.Temporal === 'undefined') {
    await import('temporal-polyfill/global');
  }
  const { Request, TYPES } = require('tedious');
  // Inside the application's connected client:
  const request = new Request('SELECT @value', (error) => {
    if (error) console.error(error);
    connection.close();
  });
  request.addParameter('value', TYPES.DateTime2,
    Temporal.PlainDateTime.from('2026-12-04T12:34:56.1234567'), { scale: 7 });
  connection.execSql(request);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
```

CommonJS applications use an awaited dynamic import because the polyfill is
ESM-only; synchronous `require` is unavailable on early Node 22 releases.

Migration from the internal evaluation API:

1. Remove `options.useNewTypes` and `options.useUTC`; supplying either now
   throws a migration error, including explicit false values.
2. Replace imports of `Temporal` from Tedious with the global implementation.
3. Replace temporal `Date`, string and fractional-sidecar inputs with the
   appropriate Temporal class. Results are Temporal instances, not `Date`.
4. Keep explicit precision metadata and distinguish missing values from SQL NULL.
5. Requalify consuming packages before changing their dependency pins.
6. This also breaks formerly default `Date` paths: `datetime`/`smalldatetime`
   parameters now require TDS 7.3.A+, and temporal TVP/bulk-load columns are
   refused rather than silently retaining the old representation. Support for
   those transport features is outside this scalar-only slice.

| SQL type | Parameter and result representation | Stored meaning |
| --- | --- | --- |
| `date` | `Temporal.PlainDate` | ISO calendar day, years 0001..9999 |
| `time(p)` | `Temporal.PlainTime` | Exact time of day at declared precision |
| `datetime2(p)` | `Temporal.PlainDateTime` | Exact calendar date and time |
| `datetimeoffset(p)` | Fixed-offset `Temporal.ZonedDateTime` | Instant and supplied whole-minute offset |
| `datetime` | `Temporal.PlainDateTime` | Rounded native 1/300-second ticks; SQL millisecond labels on output |
| `smalldatetime` | `Temporal.PlainDateTime` | Rounded native minutes |

`DateTimeN` is nullable result metadata of length 4 or 8, not a parameter type.
No host timezone or DST interpretation enters serialization. Non-ISO calendar
annotations preserve their underlying ISO day and return as ISO values.
`datetimeoffset` accepts numeric fixed zones and UTC, not IANA zones.

## Precision, ranges and validation

- For `time`, `datetime2` and `datetimeoffset`, scale is an integer 0..7,
  defaulting to 7 even for nulls. Reject excess fractional precision rather
  than rounding or truncating it: nanoseconds must divide by `10 ** (9-scale)`.
- Calendar values are limited to years 0001..9999. `datetimeoffset` additionally
  requires both local and UTC dates to fit, with a whole-minute offset in
  -14:00..+14:00. Equal instants with different offsets retain those offsets.
- The `datetimeoffset` wire payload stores UTC day/time fields followed by the
  signed offset. Do not substitute local fields, host offsets or temporal text.
- Accept explicit typed `null`, not `undefined`, strings, `Date`, plain objects
  or a Temporal class that does not match the SQL type. Prepared declarations
  need no value; validate actual values at execution. Output initial values
  and prepared output execution maps require explicit nulls.
- Preserve existing parameter-named RequestError/InputError causes. Invalid
  inputs fail before request dispatch or consumption of earlier streamed values.
  Failed prepare validation must not complete or alter another active execution.
- Validate metadata even for bitmap nulls and encrypted wrappers. Impossible
  ranges/lengths/scales fail explicitly; corrupt responses follow existing
  connection-discard rules rather than attempting to resume parsing.
  A missing global during non-null temporal decoding also fails through the
  parser/socket-error path and closes the connection; load the application
  polyfill before issuing queries that can return temporal values.

### Legacy SQL storage conversion

`datetime` and `smalldatetime` accept sub-millisecond Temporal inputs; neither
stores those fractions unchanged. For `N` integer nanoseconds since midnight,
compute datetime ticks as `floor((3*N + 5,000,000) / 10,000,000)` using BigInt.
Round ties upward and handle day carry before range validation.

`datetime` results use SQL's millisecond tick labels `.000`, `.003`, `.007`,
etc. Re-encoding a result must reproduce its tick; those labels are not exact
nanosecond representations of 1/300 second. The stored range is 1753-01-01
through 9999-12-31 23:59:59.997. On the last day `.998` rounds to `.997`,
whereas `.999` overflows and is rejected.

For `smalldatetime`, round first to datetime ticks and then to minutes.
29.998 seconds rounds down, 29.999 and 45 seconds round up. The finer boundary
is between 29.998333333 and 29.998333334 seconds. Handle midnight carry and
reject overflow past 2079-06-06; the stored range starts at 1900-01-01.
Native datetime-to-smalldatetime conversion is the oracle, not a direct
datetime2 cast, which has different conversion semantics.

The existing live suite uses native binary values and numeric constructors
to witness tick identity, every subsecond tick boundary and rounding carry.
Below 100ns it uses bounded numeric fractional-day witnesses; integral-ms
ties use DATETIMEFROMPARTS to avoid floating conversion bias. These are test
oracles, not production casts or a general float conversion contract.

## Supported paths and exclusions

Scalar RPC, prepared execution, ROW/NBCROW decoding and output parameters
use the existing resolve/write and shared value-parser boundaries. Non-null
temporal `sql_variant` results retain per-value `metadata.variantMetadata`
with their stored `type` and modern `scale`; outer/shared column metadata is
unchanged. Null variants have no subtype to report. Variant parameter binding
remains unimplemented.

Temporal bulk-load, TVP and Always Encrypted paths remain explicitly refused
at their existing preflight boundaries. This slice does not implement or
qualify those features. Other datatype behavior is unchanged.

The internal scalar parameter contract still requires TDS 7.3.A or later for
all six families; older protocols fail before dispatch. The live suite honors
`TEDIOUS_TDS_VERSION` and checks negotiation rather than silently testing 7.4.
Parameter/RPC success fixtures use the same minimum; dedicated older-protocol
cases verify explicit rejection and subsequent connection reuse.

The proposed compileWriter refactor
[tediousjs/tedious#1780](https://github.com/tediousjs/tedious/pull/1780)
was still open on 2026-12-17. This branch retains the current resolve/write
contract; it does not invent or vendor the unmerged interface.

## Provenance and evidence boundaries

This evolves Ananya2/tedious's AB#51031 exact modern transport, AB#51032 offset
handling, AB#51033 native legacy conversion, per-value variant metadata and
correctness fixes, starting at finer-input commit `0f4fc9d2`. Earlier evaluation
decisions used a shared opt-in and module-scoped polyfill; the requester
superseded those API choices for this branch. Existing MIT attribution remains
unchanged; no polyfill implementation is copied or distributed by Tedious.
Historical [baseline evidence](TEMPORAL_BASELINE_EVIDENCE.md) and AB#51034
installed-package receipts apply only to their original source/artifact bytes.

The Prisma consumer retains its target-owned canonical strings and driver
conversion responsibility. This branch does not change or qualify that
consumer, its dependency pin, generated typing, migrations or model APIs.
Adopting this breaking native API requires separate coordinated integration.

Use the existing temporal unit/integration suites, normal build, declarations,
lint and installed-consumer checks. Test native global Temporal and an
application-loaded global polyfill separately, including missing-runtime errors.
The polyfill is a development/test dependency only.

Windows, Linux and macOS client evidence, Node versions, SQL Server 2022/2025,
Windows/Linux SQL hosts, Azure SQL, authentication and production TLS remain
separate qualification claims. Earlier evaluation results do not qualify this
replacement API. No commit, push, PR, publication or ADO state change is implied.

### Local verification, 2026-12-18

Windows x64, Node 26.13.0, using the native global:

| Check | Result |
| --- | --- |
| `npm run lint` (ESLint and TypeScript) | Passed |
| `npm test -- --reporter dot` | 855 passing after integration with fork master `13bc0ff5`, including independent-review regression follow-ups |
| `npm run build` (JavaScript and declarations) | Passed |
| `npm exec -- mocha --forbid-only test/integration/temporal-test.ts --reporter dot` | 65 passing on each of Linux SQL Server 2022 and 2025, TDS 7.4 |
| Fresh installed tarball TypeScript fixture | Passed without a runtime polyfill dependency |
| `installed-consumer.js` against the fresh tarball | 113 counted checks per server, including retained finer-input/native-binary fixtures from the current master; SQL 2022 16.0.4325.4 and SQL 2025 17.0.5035.5 |

The awaited-ESM-loader follow-up was rerun on SQL Server 2022 with the updated
harness: 113 checks with native Temporal and 113 with both native Temporal and
synchronous ESM `require` disabled. The SQL Server 2025 receipt above applies
to the earlier harness. These controlled Node 26 runs reproduce the early-Node
ESM-loading restriction; they are not actual Node 22.0..22.11 execution evidence.

The unit suite also tests missing Temporal and an application-loaded global
polyfill in an isolated process, plus UTC/Kolkata/Los_Angeles subprocesses.
Those are not Node 22/24 execution receipts. Live tests used owned disposable
Linux containers, SQL-password authentication and encrypted localhost transport
with explicit self-signed-certificate trust. All owned SQL fixture containers
were removed afterward. Linux/macOS clients, older Node runtimes,
production TLS, Azure SQL and downstream Prisma integration are unverified
for this candidate. No full-MVP or release-readiness claim follows.

The three new development-package lock entries use public npm tarball URLs
and SHA-512 digests verified against their exact trusted-mirror tarballs.
Direct public-registry access from this machine failed TLS negotiation, so a
fresh public-network `npm ci` remains unverified. No TLS verification or
managed registry configuration was changed.

Independent read-only Rubber Duck review completed, including the final
regressions. Lock portability and non-temporal TVP preservation findings were
corrected; missing-runtime connection discard is now documented and tested.
No blocking findings remain. The review was static inspection with limited
local probes, not a separate execution of the reported test suites.

## References

- [MS-TDS layouts](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-tds/)
- [SQL Server date/time types](https://learn.microsoft.com/en-us/sql/t-sql/data-types/date-and-time-types-transact-sql)
- [SQL Server smalldatetime](https://learn.microsoft.com/en-us/sql/t-sql/data-types/smalldatetime-transact-sql)
- [SQL Server datetimeoffset](https://learn.microsoft.com/en-us/sql/t-sql/data-types/datetimeoffset-transact-sql)
- [Application global polyfill](https://www.npmjs.com/package/temporal-polyfill)
