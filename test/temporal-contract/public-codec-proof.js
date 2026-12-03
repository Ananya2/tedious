// Standalone AB#51030 public-SPI proof, not a shipped codec or driver test.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

assert.equal(process.versions.node, '24.22.1', 'Run with the qualified Node 24.22.1 runtime');
assert.equal(process.argv.length, 3, 'Usage: node public-codec-proof.js <explicit-mssql-prisma-root>');
const root = resolve(process.argv[2]);
const requireFromRoot = createRequire(resolve(root, 'package.json'));
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const ormVersion = '8.0.0-rc.25';
const ormCommit = 'e023771490d318a8586017871db80d4cc9f618d5';
const versions = {
  '@prisma/orm-framework': ormVersion,
  '@prisma/orm-family-sql': ormVersion,
  '@prisma/orm-toolchain': ormVersion,
  '@prisma/cli-engine': '0.10.4',
  'tedious': '20.3.8'
};
const manifest = json(resolve(root, 'package.json'));
for (const [name, version] of Object.entries(versions)) {
  assert.equal(manifest.devDependencies[name], version, `Declared pin: ${name}`);
  assert.equal(json(requireFromRoot.resolve(`${name}/package.json`)).version, version, `Installed pin: ${name}`);
}
for (const name of ['orm-framework', 'orm-family-sql', 'orm-toolchain', 'cli-engine']) {
  const version = name === 'cli-engine' ? '0.10.4' : ormVersion;
  const receipt = json(resolve(root, 'docs', 'provenance', `${name}-${version}.json`));
  assert.equal(receipt.artifact.name, `@prisma/${name}`);
  assert.equal(receipt.artifact.version, version);
  assert.equal(receipt.source.commit, name === 'cli-engine' ?
    'c982e9adb189f9fe04537ca982730b395f4fd50b' : ormCommit);
}
// CLI is not installed at sibling root: check its explicitly historical consumer receipt.
const cliReceipt = json(resolve(root, 'docs', 'sdk-history', 'rc25-public-npm-actions-windows.json'));
assert.equal(cliReceipt.cliVersion, '8.0.0-rc.35', 'Historical canonical CLI pin');

const publicImport = async (specifier) => import(pathToFileURL(requireFromRoot.resolve(specifier)).href);
async function main() {
  const { CodecDescriptorImpl, CodecImpl, materializeCodec, readContractValue, dateTimeStoredText } =
    await publicImport('@prisma/orm-framework/components/codec');
  const { sqlDataType } = await publicImport('@prisma/orm-family-sql/contract/data-type');
  const { SqlContractSerializerBase } = await publicImport('@prisma/orm-family-sql/family/ir');
  const { SqlNamespaceBase, StorageColumn } = await publicImport('@prisma/orm-family-sql/contract/types');
  const { validateSqlContractFully } = await publicImport('@prisma/orm-family-sql/contract/validators');
  const { canonicalizeContract, computeStorageHash } = await publicImport('@prisma/orm-framework/contract/hashing');

  // Explicit contrast only: this shared helper is NEVER the custom reader/wire path.
  const sharedOptions = { shape: 'instant', ownerId: 'AB#51030-helper-contrast', maxFractionDigits: 6 };
  assert.equal(
    dateTimeStoredText('2026-12-03T17:49:41.123456+05:30', sharedOptions),
    '2026-12-03T12:19:41.123456Z'
  );
  assert.throws(
    () => dateTimeStoredText('2026-12-03T17:49:41.1234567+05:30', sharedOptions),
    (error) => error.code === 'CONTRACT.CAST_REFUSED' && /at most 6/.test(error.message)
  );

  // Fixture-owned p7 policy, intentionally no Date, Temporal, or shared normalizer.
  // The public reader is the validation extension point; SQL envelope validation alone is not.
  const id = 'mssql/proof-datetimeoffset-p7';
  const ticksPerSecond = 10_000_000n;
  function readP7(value) {
    if (typeof value !== 'string') throw new TypeError('Expected canonical datetimeoffset(7) text');
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{7})([+-])(\d{2}):(\d{2})$/.exec(value);
    if (!m) throw new RangeError('Expected exactly seven fractional digits and a numeric offset');
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
    const [offsetHour, offsetMinute] = m.slice(9, 11).map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const months = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > months[month - 1] ||
        hour > 23 || minute > 59 || second > 59 || offsetMinute > 59 ||
        offsetHour > 14 || (offsetHour === 14 && offsetMinute !== 0) ||
        (m[8] === '-' && offsetHour === 0 && offsetMinute === 0)) {
      throw new RangeError('Invalid calendar, clock, offset, or canonical negative zero');
    }
    const y = year - 1;
    const days = 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) +
      months.slice(0, month - 1).reduce((a, b) => a + b, 0) + day - 1;
    const localTicks = BigInt(((days * 24 + hour) * 60 + minute) * 60 + second) *
      ticksPerSecond + BigInt(m[7]);
    const offsetTicks = BigInt((offsetHour * 60 + offsetMinute) * 60) * ticksPerSecond *
      (m[8] === '-' ? -1n : 1n);
    const utcTicks = localTicks - offsetTicks;
    // 3652059 Gregorian days in years 0001..9999; validate BOTH local and UTC range.
    if (utcTicks < 0n || utcTicks >= 3652059n * 86400n * ticksPerSecond) {
      throw new RangeError('UTC value outside SQL Server datetimeoffset range');
    }
    return value;
  }
  const dataType = sqlDataType(id, {
    texts: [{ text: 'datetimeoffset(7)', written: true, catalog: true }],
    read: readP7
  });
  class ProofCodec extends CodecImpl {
    fromDataTypeValue(value) { return readP7(value.value); }
    toDataTypeValue(value) { return this.storedDataTypeValueOf(value); }
    async fromWire(value) { return this.toDataTypeValue(value).value; }
    async toWire(value) { return this.toDataTypeValue(value).value; }
  }
  class ProofDescriptor extends CodecDescriptorImpl {
    codecId = 'mssql/proof-datetimeoffset-text@1';
    dataType = id;
    traits = [];
    paramsSchema = undefined;
    factory() { return () => new ProofCodec(this, dataType); }
  }
  const descriptor = new ProofDescriptor();
  const codec = materializeCodec(descriptor, { codecId: descriptor.codecId }, { name: 'AB#51030-proof' });
  class ProofNamespace extends SqlNamespaceBase {
    constructor(input) {
      super();
      this.id = input.id;
      this.entries = input.entries;
    }
    // Required target hook, deliberately outside this text/serialization proof.
    qualifyTable() { throw new Error('SQL name qualification is not exercised by this fixture'); }
  }
  class ProofSerializer extends SqlContractSerializerBase {
    hydrateSqlNamespaceEntry(nsId, raw) {
      return new ProofNamespace(super.hydrateSqlNamespaceEntry(nsId, raw));
    }
  }
  const lookup = { get: (name) => (name === id ? dataType : undefined) };
  const serializer = new ProofSerializer(undefined, undefined, lookup);
  function contract(value, nullable = false) {
    return {
      target: 'mssql-proof', targetFamily: 'sql', profileHash: 'proof-only',
      domain: { namespaces: {} }, roots: {},
      storage: {
        storageHash: 'proof-only',
        namespaces: {
          dbo: {
            id: 'dbo',
            entries: {
              table: {
                TemporalProof: {
                  columns: {
                    value: {
                      dataType: id, codecId: descriptor.codecId, nullable, many: false,
                      default: { kind: 'literal', value }
                    }
                  },
                  uniques: [], indexes: [], foreignKeys: []
                }
              }
            }
          }
        }
      }
    };
  }
  const column = (value) => value.storage.namespaces.dbo.entries.table.TemporalProof.columns.value;
  const canonical = (value) => canonicalizeContract(value, {
    serializeContract: (input) => serializer.serializeContract(input),
    ...serializer.hashCanonicalizationHooks
  });
  const hash = (value) => computeStorageHash({
    target: value.target, targetFamily: value.targetFamily, storage: value.storage,
    ...serializer.hashCanonicalizationHooks
  });
  const valid = [
    '2026-12-03T17:49:41.1234567+05:30',
    '2026-12-03T12:19:41.1234567+00:00', // Same instant; distinct written offset.
    '2026-12-03T17:49:41.1234568+05:30',
    '2000-02-29T23:59:59.9999999-03:30',
    '0001-01-01T00:00:00.0000000+00:00',
    '9999-12-31T23:59:59.9999999+00:00',
    '0001-01-01T14:00:00.0000000+14:00',
    '9999-12-31T09:59:59.9999999-14:00',
    '2026-12-03T17:49:41.1234567+05:45'
  ];
  for (const value of valid) {
    assert.equal(dataType.toContract(codec.toDataTypeValue(value)), value);
    assert.equal(readContractValue(codec, value, {}), value);
    assert.equal(await codec.fromWire(await codec.toWire(value, {}), {}), value);
    const original = contract(value);
    validateSqlContractFully(original, { dataTypes: lookup });
    const serialized = JSON.parse(JSON.stringify(serializer.serializeContract(original)));
    assert.equal(column(serialized).default.value, value);
    const hydrated = serializer.deserializeContract(JSON.parse(canonical(original)));
    assert.ok(column(hydrated) instanceof StorageColumn, 'Public class hydration, not just JSON parse');
    assert.equal(column(hydrated).default.value, value);
    assert.equal(readContractValue(codec, column(hydrated).default.value, {}), value);
    assert.equal(canonical(hydrated), canonical(original));
    assert.equal(hash(hydrated), hash(original));
  }
  assert.notEqual(hash(contract(valid[0])), hash(contract(valid[1])), 'Same instant, different spelling affects storage hash');
  assert.notEqual(hash(contract(valid[0])), hash(contract(valid[8])), 'Offset alone affects storage hash');
  assert.notEqual(hash(contract(valid[0])), hash(contract(valid[2])), 'Seventh digit affects storage hash');
  const invalid = [
    null, undefined, 0, {}, new Date(0), '',
    '2026-12-03T17:49:41+05:30',
    '2026-12-03T17:49:41.1+05:30',
    '2026-12-03T17:49:41.123+05:30',
    '2026-12-03T17:49:41.123456+05:30',
    '2026-12-03T17:49:41.12345678+05:30',
    '2026-12-03T17:49:41.1234567Z',
    '2026-12-03T17:49:41.1234567-00:00',
    '1900-02-29T00:00:00.0000000+00:00',
    '0000-01-01T00:00:00.0000000+00:00',
    '2026-13-01T00:00:00.0000000+00:00',
    '2026-04-31T00:00:00.0000000+00:00',
    '2026-12-03T24:00:00.0000000+00:00',
    '2026-12-03T23:60:00.0000000+00:00',
    '2026-12-03T23:59:60.0000000+00:00',
    '2026-12-03T00:00:00.0000000+14:01',
    '2026-12-03T00:00:00.0000000-15:00',
    '2026-12-03T00:00:00.0000000+05:60',
    '0001-01-01T00:00:00.0000000+00:01',
    '9999-12-31T23:59:59.9999999-00:01'
  ];
  for (const value of invalid) {
    assert.throws(() => codec.toDataTypeValue(value), undefined, `Reject ${String(value)}`);
    assert.throws(() => readContractValue(codec, value, {}));
    await assert.rejects(() => codec.toWire(value, {}));
    await assert.rejects(() => codec.fromWire(value, {}));
  }
  // Null is a column/envelope concern, never a silently accepted temporal string.
  const nullable = serializer.deserializeContract(contract(null, true));
  assert.equal(column(nullable).nullable, true);
  assert.equal(column(nullable).default.value, null);
  const malformed = contract(valid[0]);
  column(malformed).nullable = 'yes';
  assert.throws(() => validateSqlContractFully(malformed, { dataTypes: lookup }));
  // Explicit counterexample: envelope validation is NOT target scalar validation.
  const badDefault = serializer.deserializeContract(contract('NOT-A-TEMPORAL-VALUE'));
  assert.throws(() => readContractValue(codec, column(badDefault).default.value, {}));
  console.log(JSON.stringify({
    result: 'PASS', node: process.version, platform: process.platform, arch: process.arch,
    versions, recordedOrmSource: ormCommit, historicalCliVersion: cliReceipt.cliVersion,
    validVectors: valid.length, invalidVectors: invalid.length,
    proof: 'public target-owned p7 text codec; serialize/hydrate/structure-validation/hash',
    liveSql: false, driverTransport: false, provenanceSignaturesReverified: false
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
