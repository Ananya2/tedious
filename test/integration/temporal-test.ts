import { assert } from 'chai';
import { Connection, Request, Temporal, TYPES, RequestError } from '../../src/tedious';
import { type ConnectionConfiguration } from '../../src/connection';
import { type DataType } from '../../src/data-type';
import { type Metadata } from '../../src/metadata-parser';
import defaultConfig from '../config';

const portText = process.env.TEDIOUS_TEMPORAL_SQL_PORT;
const password = process.env.TEDIOUS_TEMPORAL_SQL_PASSWORD;
if ((portText === undefined) !== (password === undefined)) {
  throw new Error('Set both TEDIOUS_TEMPORAL_SQL_PORT and TEDIOUS_TEMPORAL_SQL_PASSWORD, or neither.');
}
if (portText !== undefined && (!Number.isInteger(Number(portText)) || Number(portText) < 1 || Number(portText) > 65535)) {
  throw new Error('TEDIOUS_TEMPORAL_SQL_PORT must be a TCP port.');
}

const baseConfig: ConnectionConfiguration = portText === undefined ? defaultConfig : {
  server: '127.0.0.1',
  authentication: { type: 'default', options: { userName: 'sa', password } },
  options: { port: Number(portText), database: 'master', encrypt: true, trustServerCertificate: true }
};

interface QueryResult {
  rows: unknown[][];
  scales: (number | undefined)[][];
  outputs: Record<string, { value: unknown, scale: number | undefined }>;
}

describe('AB#51031/51032 live exact temporal transport (TDS 7.4)', function() {
  let connection: Connection;

  beforeEach(async function() {
    connection = new Connection({
      ...baseConfig,
      options: { ...baseConfig.options, useNewTypes: true, tdsVersion: '7_4' }
    });
    await new Promise<void>((resolve, reject) => connection.connect((error) => (error ? reject(error) : resolve())));
  });

  afterEach(async function() {
    if (connection && !connection.closed) {
      await new Promise<void>((resolve) => {
        connection.once('end', resolve);
        connection.close();
      });
    }
  });

  function run(sql: string, bind?: (request: Request) => void, procedure = false) {
    return new Promise<QueryResult>((resolve, reject) => {
      const rows: unknown[][] = [];
      const scales: (number | undefined)[][] = [];
      const outputs: Record<string, { value: unknown, scale: number | undefined }> = {};
      const request = new Request(sql, (error) => (error ? reject(error) : resolve({ rows, scales, outputs })));
      request.on('row', (columns: { value: unknown, metadata: Metadata }[]) => {
        rows.push(columns.map((column) => column.value));
        scales.push(columns.map((column) => column.metadata.scale));
      });
      request.on('returnValue', (name, value, metadata) => {
        assert.notProperty(outputs, name, 'each output must arrive exactly once');
        outputs[name] = { value, scale: metadata.scale };
      });
      bind?.(request);
      if (procedure) {
        connection.callProcedure(request);
      } else {
        connection.execSql(request);
      }
    });
  }

  function assertOffsetValue(actual: unknown, expected: Temporal.ZonedDateTime) {
    if (!(actual instanceof Temporal.ZonedDateTime)) {
      assert.fail('Expected a Temporal.ZonedDateTime');
    }
    assert.strictEqual(actual.epochNanoseconds, expected.epochNanoseconds);
    assert.strictEqual(actual.offsetNanoseconds, expected.offsetNanoseconds);
    assert.strictEqual(actual.timeZoneId, expected.offset);
  }

  it('stores the first day, leap day and last day as native date parameters', async function() {
    for (const text of ['0001-01-01', '2024-02-29', '9999-12-31']) {
      const value = Temporal.PlainDate.from(text);
      const result = await run(
        'DECLARE @stored TABLE (v date); INSERT @stored VALUES (@p); SELECT v, DATEPART(year,v), DATEPART(month,v), DATEPART(day,v) FROM @stored;',
        (request) => request.addParameter('p', TYPES.Date, value)
      );
      assert.lengthOf(result.rows, 1);
      assert.instanceOf(result.rows[0][0], Temporal.PlainDate);
      assert.strictEqual(String(result.rows[0][0]), text);
      assert.deepEqual(result.rows[0].slice(1), [value.year, value.month, value.day]);
    }
  });

  for (let scale = 0; scale <= 7; scale++) {
    for (const type of [TYPES.Time, TYPES.DateTime2]) {
      it(`stores ${type.name}(${scale}) without changing native units`, async function() {
        const sqlType = `${type === TYPES.Time ? 'time' : 'datetime2'}(${scale})`;
        const fractions = ['', scale ? '.' + '1234567'.slice(0, scale) : '', scale ? '.' + '9'.repeat(scale) : ''];
        const dates = ['0001-01-01', '2024-02-29', '9999-12-31'];
        const times = ['00:00:00', '12:34:56', '23:59:59'];
        for (let i = 0; i < times.length; i++) {
          const text = times[i] + fractions[i];
          const value = type === TYPES.Time ? Temporal.PlainTime.from(text) : Temporal.PlainDateTime.from(`${dates[i]}T${text}`);
          const result = await run(
            `DECLARE @stored TABLE (v ${sqlType}); INSERT @stored VALUES (@p); SELECT v, DATEPART(nanosecond,v) FROM @stored;`,
            (request) => request.addParameter('p', type, value, { scale })
          );
          assert.lengthOf(result.rows, 1);
          assert.strictEqual(String(result.rows[0][0]), value.toString());
          assert.strictEqual(result.scales[0][0], scale);
          assert.strictEqual(result.rows[0][1], value.millisecond * 1e6 + value.microsecond * 1e3 + value.nanosecond);
        }
      });
    }
  }

  for (let scale = 0; scale <= 7; scale++) {
    it(`stores datetimeoffset(${scale}) with exact fractions, signed offsets and UTC/local day crossings`, async function() {
      const fraction = scale ? '.' + '1234567'.slice(0, scale) : '';
      for (const zone of ['UTC', '+05:30', '-07:00', '+14:00', '-14:00', '+05:45', '-05:45', '-00:01', '+00:01']) {
        for (const text of ['2024-01-01T00:15:00', '2024-12-31T23:45:00']) {
          const value = Temporal.PlainDateTime.from(text + fraction).toZonedDateTime(zone);
          const result = await run(
            `DECLARE @stored TABLE (v datetimeoffset(${scale})); INSERT @stored VALUES (@p);
             SELECT v, DATEPART(tz,v), DATEPART(nanosecond,v), DATEPART(year,v), DATEPART(month,v), DATEPART(day,v),
                    DATEPART(hour,v), DATEPART(minute,v), DATEPART(second,v) FROM @stored;`,
            (request) => request.addParameter('p', TYPES.DateTimeOffset, value, { scale })
          );
          assert.lengthOf(result.rows, 1);
          assertOffsetValue(result.rows[0][0], value);
          assert.strictEqual(result.scales[0][0], scale);
          assert.deepEqual(result.rows[0].slice(1), [
            value.offsetNanoseconds / 6e10, value.millisecond * 1e6 + value.microsecond * 1e3 + value.nanosecond,
            value.year, value.month, value.day, value.hour, value.minute, value.second
          ]);
        }
      }
    });

    it(`reads server-created datetimeoffset(${scale}) values and variants with signed minute offsets`, async function() {
      for (const [zone, minutes] of [['-05:45', -345], ['-00:01', -1], ['+00:01', 1], ['+05:45', 345]] as const) {
        for (const [hour, minute, second, baseEpoch, fraction] of [
          [0, 0, 0, 1709164800000000000n, scale === 0 ? 0 : 1],
          [23, 59, 59, 1709251199000000000n, 10 ** scale - 1]
        ] as const) {
          const epoch = baseEpoch + BigInt(fraction) * (10n ** BigInt(9 - scale)) - BigInt(minutes) * 60000000000n;
          const expected = new Temporal.ZonedDateTime(epoch, zone);
          const result = await run(
            `DECLARE @v datetimeoffset(${scale}) = DATETIMEOFFSETFROMPARTS(
               2024,2,29,${hour},${minute},${second},${fraction},${Math.trunc(minutes / 60)},${minutes % 60},${scale});
             DECLARE @variant sql_variant = @v;
             SELECT @v,@variant,DATEPART(tz,@v),DATEPART(nanosecond,@v),SQL_VARIANT_PROPERTY(@variant,'Scale');`
          );
          assert.lengthOf(result.rows, 1);
          assertOffsetValue(result.rows[0][0], expected);
          assertOffsetValue(result.rows[0][1], expected);
          assert.strictEqual(result.scales[0][0], scale);
          assert.deepEqual(result.rows[0].slice(2), [minutes, fraction * (10 ** (9 - scale)), scale]);
        }
      }
    });

    it(`reads signed datetimeoffset(${scale}) procedure/prepared outputs and typed nulls exactly once`, async function() {
      const fraction = 10 ** scale - 1;
      await run(`CREATE PROCEDURE #signed_offset_output
        @oh int, @om int, @value datetimeoffset(${scale}) OUTPUT, @empty datetimeoffset(${scale}) OUTPUT AS
        SET @value = DATETIMEOFFSETFROMPARTS(2024,2,29,23,59,59,${fraction},@oh,@om,${scale});
        SET @empty = NULL;`);
      for (const [zone, minutes] of [['-05:45', -345], ['-00:01', -1], ['+00:01', 1], ['+05:45', 345]] as const) {
        const epoch = 1709251199000000000n + BigInt(fraction) * (10n ** BigInt(9 - scale)) - BigInt(minutes) * 60000000000n;
        const expected = new Temporal.ZonedDateTime(epoch, zone);
        const procedure = await run('#signed_offset_output', (request) => {
          request.addParameter('oh', TYPES.Int, Math.trunc(minutes / 60));
          request.addParameter('om', TYPES.Int, minutes % 60);
          request.addOutputParameter('value', TYPES.DateTimeOffset, null, { scale });
          request.addOutputParameter('empty', TYPES.DateTimeOffset, null, { scale });
        }, true);
        assert.hasAllKeys(procedure.outputs, ['value', 'empty']);
        assertOffsetValue(procedure.outputs.value.value, expected);
        assert.strictEqual(procedure.outputs.value.scale, scale);
        assert.deepEqual(procedure.outputs.empty, { value: null, scale });

        const outputs = await new Promise<QueryResult['outputs']>((resolve, reject) => {
          const values: QueryResult['outputs'] = {};
          const request = new Request(
            `SET @value = DATETIMEOFFSETFROMPARTS(2024,2,29,23,59,59,${fraction},${Math.trunc(minutes / 60)},${minutes % 60},${scale}); SET @empty = NULL;`,
            (error) => (error ? reject(error) : resolve(values))
          );
          request.addOutputParameter('value', TYPES.DateTimeOffset, undefined, { scale });
          request.addOutputParameter('empty', TYPES.DateTimeOffset, undefined, { scale });
          request.once('error', reject);
          request.once('prepared', () => {
            request.on('returnValue', (name, value, metadata) => {
              assert.notProperty(values, name, 'each prepared output must arrive exactly once');
              values[name] = { value, scale: metadata.scale };
            });
            connection.execute(request, { value: null, empty: null });
          });
          connection.prepare(request);
        });
        assert.hasAllKeys(outputs, ['value', 'empty']);
        assertOffsetValue(outputs.value.value, expected);
        assert.strictEqual(outputs.value.scale, scale);
        assert.deepEqual(outputs.empty, { value: null, scale });
      }
    });
  }

  it('stores datetimeoffset local and UTC range edges without overflow or rounding', async function() {
    for (const [text, zone] of [
      ['0001-01-01T00:00:00', 'UTC'],
      ['0001-01-01T14:00:00', '+14:00'],
      ['0001-01-01T00:00:00', '-14:00'],
      ['9999-12-31T23:59:59.9999999', '+14:00'],
      ['9999-12-31T09:59:59.9999999', '-14:00'],
      ['9999-12-31T23:59:59.9999999', 'UTC']
    ]) {
      const value = Temporal.PlainDateTime.from(text).toZonedDateTime(zone);
      const result = await run(
        'DECLARE @stored TABLE (v datetimeoffset(7)); INSERT @stored VALUES (@p); SELECT v, DATEPART(tz,v) FROM @stored;',
        (request) => request.addParameter('p', TYPES.DateTimeOffset, value)
      );
      assert.lengthOf(result.rows, 1);
      assertOffsetValue(result.rows[0][0], value);
      assert.strictEqual(result.rows[0][1], value.offsetNanoseconds / 6e10);
    }
  });

  it('keeps equal datetimeoffset instants with different offsets distinguishable in SQL storage', async function() {
    const utc = Temporal.PlainDateTime.from('2024-02-29T00:00:00.1234567').toZonedDateTime('UTC');
    const east = utc.withTimeZone('+05:30');
    const result = await run(
      'DECLARE @stored TABLE (a datetimeoffset(7), b datetimeoffset(7)); INSERT @stored VALUES (@a,@b); SELECT a,b,CASE WHEN a=b THEN 1 ELSE 0 END,DATEPART(tz,a),DATEPART(tz,b) FROM @stored;',
      (request) => {
        request.addParameter('a', TYPES.DateTimeOffset, utc);
        request.addParameter('b', TYPES.DateTimeOffset, east);
      }
    );
    assert.lengthOf(result.rows, 1);
    assertOffsetValue(result.rows[0][0], utc);
    assertOffsetValue(result.rows[0][1], east);
    assert.deepEqual(result.rows[0].slice(2), [1, 0, 330]);
  });

  it('keeps scale seven for typed nulls in the SQL declaration and result metadata', async function() {
    for (const type of [TYPES.Date, TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
      const result = await run('SELECT @p', (request) => request.addParameter('p', type, null));
      assert.deepEqual(result.rows, [[null]]);
      if (type !== TYPES.Date) {
        assert.strictEqual(result.scales[0][0], 7);
      }
    }
  });

  it('returns exact Temporal values through sql_variant', async function() {
    for (const [type, value] of [
      [TYPES.Date, Temporal.PlainDate.from('2024-02-29')],
      [TYPES.Time, Temporal.PlainTime.from('12:34:56.7891011')],
      [TYPES.DateTime2, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011')],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011').toZonedDateTime('+05:30')]
    ] as const) {
      const result = await run('DECLARE @v sql_variant = @p; SELECT @v;', (request) => request.addParameter('p', type, value, { scale: 7 }));
      assert.lengthOf(result.rows, 1);
      assert.strictEqual(String(result.rows[0][0]), value.toString());
      assert.strictEqual(result.rows[0][0]!.constructor, value.constructor);
    }
  });

  it('executes prepared parameters, including nulls, without requiring a value at prepare time', async function() {
    for (const [type, value] of [
      [TYPES.Date, Temporal.PlainDate.from('0001-01-01')],
      [TYPES.Time, Temporal.PlainTime.from('23:59:59.9999999')],
      [TYPES.DateTime2, Temporal.PlainDateTime.from('9999-12-31T23:59:59.9999999')],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011').toZonedDateTime('-07:00')],
      [TYPES.Time, null],
      [TYPES.DateTime2, null],
      [TYPES.DateTimeOffset, null]
    ] as const) {
      const rows = await new Promise<unknown[]>((resolve, reject) => {
        const values: unknown[] = [];
        const request = new Request('SELECT @p', (error) => (error ? reject(error) : resolve(values)));
        request.addParameter('p', type);
        request.once('error', reject);
        request.once('prepared', () => connection.execute(request, { p: value }));
        request.on('row', (columns) => values.push(columns[0].value));
        connection.prepare(request);
      });
      assert.lengthOf(rows, 1);
      assert.strictEqual(rows[0] === null ? null : String(rows[0]), value?.toString() ?? null);
    }
  });

  it('executes a prepared datetimeoffset output with an explicit null placeholder', async function() {
    const outputs = await new Promise<{ name: string, value: unknown }[]>((resolve, reject) => {
      const values: { name: string, value: unknown }[] = [];
      const request = new Request('SET @p = DATETIMEOFFSETFROMPARTS(2024,2,29,12,34,56,7891011,5,30,7);', (error) => (error ? reject(error) : resolve(values)));
      request.addOutputParameter('p', TYPES.DateTimeOffset);
      request.once('error', reject);
      request.once('prepared', () => {
        request.on('returnValue', (name, value) => values.push({ name, value }));
        connection.execute(request, { p: null });
      });
      connection.prepare(request);
    });
    assert.lengthOf(outputs, 1);
    assert.strictEqual(outputs[0].name, 'p');
    assertOffsetValue(outputs[0].value, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011').toZonedDateTime('+05:30'));
  });

  it('reads procedure output values and output nulls with full precision', async function() {
    await run(`CREATE PROCEDURE #temporal_output
      @d date OUTPUT, @t time(7) OUTPUT, @dt datetime2(7) OUTPUT, @empty time(7) OUTPUT,
      @dto datetimeoffset(7) OUTPUT, @dtoNull datetimeoffset(7) OUTPUT AS
      SET @d = DATEFROMPARTS(2024,2,29);
      SET @t = TIMEFROMPARTS(12,34,56,7891011,7);
      SET @dt = DATETIME2FROMPARTS(2024,2,29,12,34,56,7891011,7);
      SET @empty = NULL;
      SET @dto = DATETIMEOFFSETFROMPARTS(2024,2,29,12,34,56,7891011,5,30,7);
      SET @dtoNull = NULL;`);
    const result = await run('#temporal_output', (request) => {
      request.addOutputParameter('d', TYPES.Date, null);
      request.addOutputParameter('t', TYPES.Time, null);
      request.addOutputParameter('dt', TYPES.DateTime2, null);
      request.addOutputParameter('empty', TYPES.Time, null);
      request.addOutputParameter('dto', TYPES.DateTimeOffset, null);
      request.addOutputParameter('dtoNull', TYPES.DateTimeOffset, null);
    }, true);
    assert.hasAllKeys(result.outputs, ['d', 't', 'dt', 'empty', 'dto', 'dtoNull']);
    assert.instanceOf(result.outputs.d.value, Temporal.PlainDate);
    assert.instanceOf(result.outputs.t.value, Temporal.PlainTime);
    assert.instanceOf(result.outputs.dt.value, Temporal.PlainDateTime);
    assert.strictEqual(String(result.outputs.d.value), '2024-02-29');
    assert.strictEqual(String(result.outputs.t.value), '12:34:56.7891011');
    assert.strictEqual(String(result.outputs.dt.value), '2024-02-29T12:34:56.7891011');
    assert.deepEqual(result.outputs.empty, { value: null, scale: 7 });
    assert.strictEqual(result.outputs.t.scale, 7);
    assert.strictEqual(result.outputs.dt.scale, 7);
    assertOffsetValue(result.outputs.dto.value, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011').toZonedDateTime('+05:30'));
    assert.strictEqual(result.outputs.dto.scale, 7);
    assert.deepEqual(result.outputs.dtoNull, { value: null, scale: 7 });
  });

  it('rejects invalid parameters before dispatch and leaves the connection reusable', async function() {
    const cases: [DataType, unknown, number | undefined][] = [
      [TYPES.Date, undefined, undefined],
      [TYPES.Date, new Date(), undefined],
      [TYPES.Date, new Temporal.PlainDate(0, 1, 1), undefined],
      [TYPES.Time, Temporal.PlainTime.from('12:34:56.0000001'), 6],
      [TYPES.DateTime2, null, 8],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-01-01T00:00').toZonedDateTime('Asia/Kolkata'), 7],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-01-01T00:00').toZonedDateTime('+14:01'), 7],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('0001-01-01T00:00').toZonedDateTime('+14:00'), 7],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('9999-12-31T23:59:59').toZonedDateTime('-14:00'), 7],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-01-01T00:00:00.0000001').toZonedDateTime('+05:30'), 6]
    ];
    for (const [type, value, scale] of cases) {
      let failure: unknown;
      try {
        await run('SELECT @p', (request) => request.addParameter('p', type, value, scale === undefined ? undefined : { scale }));
      } catch (error) {
        failure = error;
      }
      assert.instanceOf(failure, RequestError);
      if (!(failure instanceof RequestError)) {
        assert.fail('Expected parameter validation failure');
      }
      assert.strictEqual(failure.code, 'EPARAM');
      assert.instanceOf(failure.cause, Error);
      assert.deepEqual((await run('SELECT 1')).rows, [[1]]);
    }
  });
});
