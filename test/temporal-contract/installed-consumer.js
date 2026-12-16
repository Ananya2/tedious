const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

assert.equal(process.argv.length, 3, 'Usage: node installed-consumer.js <installed-consumer-directory>');
const consumer = createRequire(resolve(process.argv[2], 'package.json'));
const { Connection, Request, Temporal, TYPES, RequestError } = consumer('tedious');
const installedPackage = consumer('tedious/package.json');
const port = Number(process.env.TEDIOUS_TEMPORAL_SQL_PORT);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Set TEDIOUS_TEMPORAL_SQL_PORT');
assert(process.env.TEDIOUS_TEMPORAL_SQL_PASSWORD, 'Set TEDIOUS_TEMPORAL_SQL_PASSWORD');
const config = {
  server: process.env.TEDIOUS_TEMPORAL_SQL_SERVER || '127.0.0.1',
  authentication: { type: 'default', options: { userName: 'sa', password: process.env.TEDIOUS_TEMPORAL_SQL_PASSWORD } },
  options: { port, database: 'master', encrypt: true, trustServerCertificate: true, requestTimeout: 15000 }
};
let checks = 0;
const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56.1234567');
const fixtures = [
  { type: TYPES.Date, value: dateTime.toPlainDate(), sql: 'DATEFROMPARTS(2024,2,29)' },
  { type: TYPES.Time, value: dateTime.toPlainTime(), sql: 'TIMEFROMPARTS(12,34,56,1234567,7)', scale: 7 },
  { type: TYPES.DateTime2, value: dateTime, sql: 'DATETIME2FROMPARTS(2024,2,29,12,34,56,1234567,7)', scale: 7 },
  { type: TYPES.DateTimeOffset, value: dateTime.toZonedDateTime('+05:45'), sql: 'DATETIMEOFFSETFROMPARTS(2024,2,29,12,34,56,1234567,5,45,7)', scale: 7 },
  { type: TYPES.DateTime, value: Temporal.PlainDateTime.from('2024-02-29T12:34:56.997'), sql: 'DATETIMEFROMPARTS(2024,2,29,12,34,56,997)' },
  { type: TYPES.SmallDateTime, value: Temporal.PlainDateTime.from('2024-02-29T12:35'), sql: 'SMALLDATETIMEFROMPARTS(2024,2,29,12,35)' }
];

async function open(options) {
  const connection = new Connection({ ...config, options: { ...config.options, ...options } });
  connection.on('error', (error) => { throw error; });
  await new Promise((resolve, reject) => connection.connect((error) => (error ? reject(error) : resolve())));
  return connection;
}
async function close(connection) {
  if (!connection.closed) {
    await new Promise((resolve) => {
      connection.once('end', resolve);
      connection.close();
    });
  }
}
function query(connection, sql, bind, prepared = false) {
  return new Promise((resolve, reject) => {
    const rows = [];
    const outputs = {};
    let completions = 0;
    const request = new Request(sql, (error) => {
      assert.equal(++completions, 1, 'Completion must be delivered once');
      if (error) reject(error);
      else resolve({ rows, outputs });
    });
    request.once('error', reject);
    request.on('row', (columns) => rows.push(columns));
    request.on('returnValue', (name, value, metadata) => {
      assert(!Object.hasOwn(outputs, name), 'Output must be delivered once');
      outputs[name] = { value, metadata };
    });
    bind?.(request);
    if (prepared) {
      request.once('prepared', () => connection.execute(request, { p: bind.value }));
      connection.prepare(request);
    } else {
      connection.execSql(request);
    }
  });
}
function exact(actual, expected) {
  assert.equal(actual.constructor, expected.constructor);
  if (actual instanceof Temporal.ZonedDateTime) {
    assert.equal(actual.epochNanoseconds, expected.epochNanoseconds);
    assert.equal(actual.offsetNanoseconds, expected.offsetNanoseconds);
  } else {
    assert(actual.equals(expected));
  }
  checks++;
}

async function main() {
  const imported = await import(pathToFileURL(consumer.resolve('tedious')).href);
  assert.equal(imported.Temporal, Temporal, 'ESM and CommonJS must share Temporal constructors');
  const versionConnection = await open({ useNewTypes: true });
  let serverVersion;
  try {
    serverVersion = (await query(versionConnection, "SELECT CONVERT(varchar(40),SERVERPROPERTY('ProductVersion'))")).rows[0][0].value;
  } finally {
    await close(versionConnection);
  }
  for (const useUTC of [true, false]) {
    let omitted;
    for (const enabled of [undefined, false, true]) {
      const options = { useUTC };
      if (enabled !== undefined) options.useNewTypes = enabled;
      const connection = await open(options);
      try {
        const selected = await query(connection, `SELECT ${fixtures.map(({ sql }) => sql).join(',')}`);
        const snapshots = [];
        for (let i = 0; i < fixtures.length; i++) {
          const value = selected.rows[0][i].value;
          if (enabled) {
            exact(value, fixtures[i].value);
          } else {
            assert(value instanceof Date);
            assert(!Object.hasOwn(selected.rows[0][i].metadata, 'variantMetadata'));
            snapshots.push({ time: value.getTime(), properties: Object.getOwnPropertyDescriptors(value) });
            checks++;
          }
        }
        if (enabled === undefined) omitted = snapshots;
        if (enabled === false) assert.deepEqual(snapshots, omitted, 'Omitted and false must retain identical legacy values/shape');
        if (!enabled) {
          const native = new Date(Date.UTC(2024, 1, 29, 12, 34, 56, 120));
          for (const { type, scale } of fixtures) {
            const result = await query(connection, 'SELECT @p, @n', (request) => {
              request.addParameter('p', type, native, { scale });
              request.addParameter('n', type, null, { scale });
            });
            assert(result.rows[0][0].value instanceof Date);
            assert.equal(result.rows[0][1].value, null);
            checks++;
          }
          continue;
        }
        for (const { type, value, scale } of fixtures) {
          const result = await query(connection, 'SET @out = @p; SELECT @p, @empty', (request) => {
            request.addParameter('p', type, value, { scale });
            request.addParameter('empty', type, null, { scale });
            request.addOutputParameter('out', type, null, { scale });
          });
          exact(result.rows[0][0].value, value);
          exact(result.outputs.out.value, value);
          assert.equal(result.rows[0][1].value, null);
          const bind = (request) => request.addParameter('p', type, undefined, { scale });
          bind.value = value;
          exact((await query(connection, 'SELECT @p', bind, true)).rows[0][0].value, value);
        }
        for (const [type, input, label] of [
          [TYPES.DateTime, '2024-01-01T12:00:00.1234567', '2024-01-01T12:00:00.123'],
          [TYPES.DateTime, '2024-01-01T00:00:00.001666666', '2024-01-01T00:00:00'],
          [TYPES.DateTime, '2024-01-01T00:00:00.001666667', '2024-01-01T00:00:00.003'],
          [TYPES.DateTime, '2024-01-01T00:00:00.004999999', '2024-01-01T00:00:00.003'],
          [TYPES.DateTime, '2024-01-01T00:00:00.005', '2024-01-01T00:00:00.007'],
          [TYPES.DateTime, '2024-01-01T00:00:00.005000001', '2024-01-01T00:00:00.007'],
          [TYPES.DateTime, '2024-02-29T23:59:59.998333334', '2024-03-01T00:00:00'],
          [TYPES.DateTime, '1752-12-31T23:59:59.998333334', '1753-01-01T00:00:00'],
          [TYPES.DateTime, '9999-12-31T23:59:59.998333333', '9999-12-31T23:59:59.997'],
          [TYPES.SmallDateTime, '2024-01-01T12:00:29.998', '2024-01-01T12:00:00'],
          [TYPES.SmallDateTime, '2024-01-01T12:00:29.999', '2024-01-01T12:01:00'],
          [TYPES.SmallDateTime, '2024-01-01T12:00:29.998333333', '2024-01-01T12:00:00'],
          [TYPES.SmallDateTime, '2024-01-01T12:00:29.998333334', '2024-01-01T12:01:00'],
          [TYPES.SmallDateTime, '2024-01-01T12:00:45.1234567', '2024-01-01T12:01:00'],
          [TYPES.SmallDateTime, '2024-02-29T23:59:29.998333334', '2024-03-01T00:00:00'],
          [TYPES.SmallDateTime, '1899-12-31T23:59:29.998333334', '1900-01-01T00:00:00'],
          [TYPES.SmallDateTime, '2079-06-06T23:59:29.998333333', '2079-06-06T23:59:00']
        ]) {
          const value = Temporal.PlainDateTime.from(label);
          const parts = [value.year, value.month, value.day, value.hour, value.minute];
          if (type === TYPES.DateTime) parts.push(value.second, value.millisecond);
          const constructor = `${type === TYPES.DateTime ? 'DATETIMEFROMPARTS' : 'SMALLDATETIMEFROMPARTS'}(${parts.join(',')})`;
          const length = type === TYPES.DateTime ? 8 : 4;
          const inputValue = Temporal.PlainDateTime.from(input);
          const result = await query(connection,
                                     `SET @out=@p; SELECT @p,CONVERT(binary(${length}),@p),CONVERT(binary(${length}),${constructor})`,
                                     (request) => {
                                       request.addParameter('p', type, inputValue);
                                       request.addOutputParameter('out', type, null);
                                     });
          exact(result.rows[0][0].value, value);
          exact(result.outputs.out.value, value);
          assert(Buffer.isBuffer(result.rows[0][1].value));
          assert(Buffer.isBuffer(result.rows[0][2].value));
          assert.equal(result.rows[0][1].value.length, length);
          assert.equal(result.rows[0][2].value.length, length);
          assert.deepEqual(result.rows[0][1].value, result.rows[0][2].value);
          checks++;
          const bind = (request) => request.addParameter('p', type, undefined);
          bind.value = inputValue;
          exact((await query(connection, 'SELECT @p', bind, true)).rows[0][0].value, value);
        }
        for (const [type, input] of [
          [TYPES.DateTime, '1752-12-31T23:59:59.998333333'],
          [TYPES.DateTime, '9999-12-31T23:59:59.998333334'],
          [TYPES.SmallDateTime, '1899-12-31T23:59:29.998333333'],
          [TYPES.SmallDateTime, '2079-06-06T23:59:29.998333334']
        ]) {
          await assert.rejects(query(connection, 'SELECT @p', (request) =>
            request.addParameter('p', type, Temporal.PlainDateTime.from(input))),
                               (error) => error instanceof RequestError && error.code === 'EPARAM' && error.cause instanceof RangeError);
          const reused = await query(connection, 'SELECT @dt,@sm', (request) => {
            request.addParameter('dt', TYPES.DateTime, Temporal.PlainDateTime.from('2024-01-01T12:00:00.1234567'));
            request.addParameter('sm', TYPES.SmallDateTime, Temporal.PlainDateTime.from('2024-01-01T12:00:29.998333334'));
          });
          exact(reused.rows[0][0].value, Temporal.PlainDateTime.from('2024-01-01T12:00:00.123'));
          exact(reused.rows[0][1].value, Temporal.PlainDateTime.from('2024-01-01T12:01:00'));
          checks++;
        }
        for (const type of [TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
          const value = type === TYPES.Time ? Temporal.PlainTime.from('12:34:56.12') :
            type === TYPES.DateTime2 ? Temporal.PlainDateTime.from('2024-02-29T12:34:56.12') :
              Temporal.PlainDateTime.from('2024-02-29T12:34:56.12').toZonedDateTime('-00:01');
          const variants = await query(connection, `DECLARE @v TABLE(i int,v sql_variant);
            INSERT @v VALUES(2,@p2); INSERT @v VALUES(7,@p7); INSERT @v VALUES(8,NULL);
            SELECT v FROM @v ORDER BY i`, (request) => {
            request.addParameter('p2', type, value, { scale: 2 });
            request.addParameter('p7', type, value, { scale: 7 });
          });
          for (const [i, scale] of [2, 7].entries()) {
            exact(variants.rows[i][0].value, value);
            assert.equal(variants.rows[i][0].metadata.variantMetadata.type, type);
            assert.equal(variants.rows[i][0].metadata.variantMetadata.scale, scale);
          }
          assert(!Object.hasOwn(variants.rows[2][0].metadata, 'variantMetadata'));
        }
        await assert.rejects(query(connection, 'SELECT @p', (request) =>
          request.addParameter('p', TYPES.Time, Temporal.PlainTime.from('12:34:56.1234567'), { scale: 6 })), /Validation failed/);
        assert.equal((await query(connection, 'SELECT 1')).rows[0][0].value, 1);
        await new Promise((resolve, reject) => {
          const ready = (message) => {
            if (message.message === 'package-cancel-ready') request.cancel();
          };
          const request = new Request("RAISERROR('package-cancel-ready',0,1) WITH NOWAIT; WAITFOR DELAY '00:00:10'", (error) => {
            connection.removeListener('infoMessage', ready);
            if (!(error instanceof RequestError) || error.code !== 'ECANCEL') reject(error || new Error('Expected cancellation'));
            else resolve();
          });
          connection.on('infoMessage', ready);
          connection.execSql(request);
        });
        assert.equal((await query(connection, 'SELECT 1')).rows[0][0].value, 1);
        assert.throws(() => connection.newBulkLoad('#unused', () => {}).addColumn('d', TYPES.Date, { nullable: true }), /bulk-load/);
        checks += 3;
      } finally {
        await close(connection);
      }
    }
  }
  const sql = consumer('mssql');
  for (const useNewTypes of [false, true]) {
    const pool = await new sql.ConnectionPool({
      server: config.server, user: 'sa', password: config.authentication.options.password,
      port, database: 'master',
      options: { encrypt: true, trustServerCertificate: true, useNewTypes },
      pool: { min: 0, max: 1 }
    }).connect();
    try {
      if (!useNewTypes) {
        const row = (await pool.request().query(`SELECT ${fixtures.map(({ sql }, i) => `${sql} AS v${i}`).join(',')}`)).recordset[0];
        for (const value of Object.values(row)) assert(value instanceof Date);
        checks += fixtures.length;
        continue;
      }
      for (const { type, value, scale, sql: expression } of fixtures) {
        const wrapperType = scale === undefined ? sql[type.name] : sql[type.name](scale);
        assert.throws(() => pool.request().input('p', wrapperType, value), /Temporal/);
        const result = await pool.request().output('out', wrapperType)
          .query(`SET @out = ${expression}; SELECT ${expression} AS v`);
        exact(result.recordset[0].v, value);
        exact(result.output.out, value);
        const statement = new sql.PreparedStatement(pool);
        statement.input('p', wrapperType);
        await statement.prepare('SELECT @p AS v');
        try {
          exact((await statement.execute({ p: value })).recordset[0].v, value);
        } finally {
          await statement.unprepare();
        }
      }
      const variant = await pool.request().query('SELECT CONVERT(sql_variant,TIMEFROMPARTS(12,34,56,1234567,7)) AS v');
      exact(variant.recordset[0].v, dateTime.toPlainTime());
      assert(!Object.hasOwn(variant.recordset.columns.v, 'variantMetadata'), 'Wrapper exposes shared column metadata only');
      assert.equal((await pool.request().query('SELECT 1 AS v')).recordset[0].v, 1);
    } finally {
      await pool.close();
    }
  }
  // Use the diagnostic config until Tedious exposes a public negotiated-TDS accessor.
  console.log(JSON.stringify({
    platform: process.platform, arch: process.arch, node: process.version, timezone: process.env.TZ,
    effectiveTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    timezoneOffsets: { january: new Date(2024, 0, 1).getTimezoneOffset(), july: new Date(2024, 6, 1).getTimezoneOffset() },
    tdsVersion: versionConnection.config.options.tdsVersion, serverVersion, checks,
    installedVersion: installedPackage.version, installedGitHead: installedPackage.gitHead,
    harnessSha256: createHash('sha256').update(readFileSync(__filename)).digest('hex'),
    installed: consumer.resolve('tedious'), mssql: consumer('mssql/package.json').version,
    wrapperLimits: ['Request.input calls Temporal.valueOf before reaching the driver', 'Per-row variantMetadata not exposed by wrapper recordsets']
  }));
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
