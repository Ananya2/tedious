# AB#51030: bounded public-contract proof

This standalone fixture is **not** an ordinary Mocha unit test, a native temporal
serializer, or a Prisma integration change. It installs nothing and writes nothing.
It resolves only exported package subpaths from an explicitly supplied sibling root,
using `createRequire` and file URLs (including paths with spaces).

## Run

Use an existing Node **24.22.1** executable; no global tooling changes are needed.
From the Tedious root, on any platform:

```text
node test/temporal-contract/public-codec-proof.js ../mssql-prisma
```

The `.js` entry uses CommonJS with an async `main` and dynamic ESM imports. It is
included in the existing TypeScript/ESLint project without configuration changes.

For PowerShell with a separately provisioned runtime:

```powershell
& '<path-to-Node-24.22.1>/node.exe' test/temporal-contract/public-codec-proof.js ../mssql-prisma
```

Missing/wrong dependencies, missing provenance receipts, and assertion failures
terminate nonzero. No fallback to a different SDK, `Date`, global `Temporal`, or
the shared six-digit normalizer exists. The fixture does not need a polyfill.

## Exact proof

The fixture contributes its **own illustrative** p7 SQL data type, descriptor and
codec through supported public extension APIs. These are not existing SQL Server
package exports and do not register or change the sibling target.

| Exported package subpath | Public APIs used |
| --- | --- |
| `@prisma/orm-framework/components/codec` | `CodecDescriptorImpl`, `CodecImpl`, `materializeCodec`, `readContractValue`; `dateTimeStoredText` for explicit contrast only |
| `@prisma/orm-family-sql/contract/data-type` | `sqlDataType` |
| `@prisma/orm-family-sql/family/ir` | `SqlContractSerializerBase` |
| `@prisma/orm-family-sql/contract/types` | `SqlNamespaceBase`, `StorageColumn` |
| `@prisma/orm-family-sql/contract/validators` | `validateSqlContractFully` |
| `@prisma/orm-framework/contract/hashing` | `canonicalizeContract`, `computeStorageHash` |

Assertions exercise `toDataTypeValue`, `dataType.toContract`, `readContractValue`,
string `toWire`/`fromWire`, `serializeContract`, `deserializeContract`, SQL-family
canonicalization hooks, and storage hashing. Hydration must produce a public
`StorageColumn` instance, not merely a parsed JSON object.

Nine valid vectors retain exactly seven fractional digits and their original
numeric offsets, including non-hour offsets, leap day, local/UTC range boundaries,
and two spellings of the same instant. Changing only digit seven or only the
offset must change the storage hash. Canonicalization and hydration preserve hashes.
Twenty-five invalid vectors exercise calendar, clock, UTC/local range, offset,
precision and non-string/null rejection through all four scalar/wire entry points.

The **fixture-owned** reader uses Gregorian arithmetic and integer 100ns ticks;
it does not copy a Prisma helper. Its deliberately narrow policy requires exactly
seven digits and signed numeric offsets, uses `+00:00` rather than `Z`, and rejects
`-00:00`. This is a feasibility policy, **not an approved production canonical form**.
Other temporal types and precisions are not implemented.

Null remains a column/envelope concern: a nullable literal null survives hydration,
but the scalar codec rejects null. A malformed envelope fails structural validation.
An explicit counterexample demonstrates that a structurally valid but invalid
temporal default can pass hydration: **the target reader must also be invoked**.
The SQL envelope validator is not a temporal validator.

The framework accepting the custom reader is **not independent SQL Server
validation**: the fixture supplies the calendar/range policy and returns accepted
text unchanged. Its string wire methods never invoke Tedious or a server. Thus the
proof establishes extension-point acceptance and exact text preservation, not
server acceptance, parameter binding, native serialization or result decoding.

The namespace subclass supplies only hydration fields; its mandatory
`qualifyTable` hook fails explicitly if called. SQL naming and SQL rendering are
outside the proof. Empty codec traits advertise no equality, ordering or predicate
semantics; a written-form hash difference is not a claim about SQL instant equality.

## Pins and provenance

The fixture checks root declarations and installed package versions:

| Package | Version | Recorded source |
| --- | --- | --- |
| `@prisma/orm-framework`, `@prisma/orm-family-sql`, `@prisma/orm-toolchain` | `8.0.0-rc.25` | `prisma/orm` `e023771490d318a8586017871db80d4cc9f618d5` |
| `@prisma/cli-engine` | `0.10.4` | `prisma/prisma-cli` `c982e9adb189f9fe04537ca982730b395f4fd50b` |
| `tedious` | `20.3.8` | Installed manifest and sibling lockfile; no dedicated source attestation found |
| Canonical CLI `prisma` | `8.0.0-rc.35` | Historical installed-consumer receipt, **not installed at sibling root** |

ORM/engine source checks read the sibling's
`docs/provenance/{orm-framework,orm-family-sql,orm-toolchain}-8.0.0-rc.25.json`
and `cli-engine-0.10.4.json`. CLI evidence reads
`docs/sdk-history/rc25-public-npm-actions-windows.json#/cliVersion`.
Recorded canary selection evidence associates CLI rc.35 with
`6dc4c983fdcff646e37abec2557befb095c5da92`.
The sibling lockfile records package integrity. This run checks metadata
consistency, **not installed-file integrity, fresh publisher signature verification,
or a reproducible build**. No network request is made by the fixture.
The current Tedious checkout's `0.0.0-dev` version is not substituted for installed
Tedious 20.3.8.

Installed rc.25 declaration evidence:
`node_modules/@prisma/orm-framework/dist/codec-h0kvF5B8.d.mts:109-128`
declares `DateTimeStoredTextOptions.maxFractionDigits?: 3 | 6`, defaults to six
microsecond digits, and declares `dateTimeStoredText`. This is a read-only evidence
anchor, never a deep import.

The executable fixture imports that helper through the public
`components/codec` export **only for an explicit contrast**: with `shape: 'instant'`
and `maxFractionDigits: 6`, `2026-12-03T17:49:41.123456+05:30` becomes
`2026-12-03T12:19:41.123456Z`; adding digit seven throws
`CONTRACT.CAST_REFUSED` with `at most 6`. No unsupported option value of seven is
passed. The custom reader/codec never calls this helper.

The custom fixture instead preserves `2026-12-03T17:49:41.1234567+05:30`.
Here **canonical offset text** means the fixture's proposed offset-preserving
written form, not the helper's UTC-`Z` instant canonical form. These are deliberately
different labels/policies, not interchangeable framework formats or an existing
approved SQL Server canonical contract.
The pinned upstream commit was unavailable in the local reference checkouts;
matching upstream instructions, architecture/patterns, design and PostgreSQL test
conformance therefore remain **unverified**, not inferred from another revision.
No framework implementation source is copied into this artifact.

## Design and prerequisite boundary

The complete sibling `docs/mvp-design.md` and project instructions were read.
Relevant constraints are M12/M14/M58, sections 3.3 (public-extension gate), 5.1–5.2
(target ownership and end-to-end type consistency), and 7.1 (temporal precision
and transport blockers). This artifact demonstrates the public codec/contract
segment only; applications are not asked to construct these envelopes.

Recorded S08 depends on S06 and S07. The sibling implementation plan records only
bounded scalar/raw-runtime evidence; model omission/default semantics and full
scalar/platform coverage remain blocked. S06 lifecycle receipts include dirty,
currently untracked candidate evidence. S07 has bounded CLI/config acceptance,
but managed-feed first-install and further platform/live qualification gaps remain.
`docs/public-sdk-feasibility.json` still says
`blocked-for-full-mvp-approval`, `fullMvpGatePassed: false`; canonical receipts retain
`MIGRATION.TARGET_UNSUPPORTED`. This proof does not promote G0 or S08.

## Qualification matrix and remaining decisions

| Surface/platform | Status | Evidence/boundary |
| --- | --- | --- |
| Public codec + contract segment, Windows x64, Node 24.22.1 | verified | Executable assertions; nine valid/25 invalid vectors |
| Same fixture on Linux / macOS | not started | Portable code is not execution evidence |
| Native Tedious transport / live SQL Server | not started | No connection or native driver operations |
| M12/S08 end-to-end precision and offset support | blocked | Binding/decoding, authoring, defaults, introspection and migrations not proved |
| Matching pinned upstream reference conformance | blocked | Local source revision unavailable |

Production canonical policy, equality/ordering semantics, driver text/native
binding and result metadata, other temporal types/precisions, live SQL Server
qualification and all-platform evidence require separately approved work.
No native serializer, sibling implementation, package manifest, license, or global
runtime changes are authorized by this fixture.

## Recorded verification (2026-12-03)

Native Windows x64, existing Node 24.22.1:

| Command from Tedious root | Result |
| --- | --- |
| `node --check test/temporal-contract/public-codec-proof.js` | Pass |
| `node test/temporal-contract/public-codec-proof.js ../mssql-prisma` | Pass; nine valid, 25 invalid vectors |
| `npm run lint` (Node 24.22.1 first on process-local PATH) | Pass; existing `eslint src test --ext .js,.ts && tsc` |

Final independent review included the CommonJS fixture, README and explicit
shared-helper contrast assertions, reran the Node 24 proof (nine valid/25 invalid
vectors passed), and found no blocking or high-confidence issues. This review
does not certify unexercised transport, platform or upstream-source conformance.
