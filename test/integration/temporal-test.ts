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

describe('AB#51031 live exact temporal transport (TDS 7.4)', function() {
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

  it('keeps scale seven for typed nulls in the SQL declaration and result metadata', async function() {
    for (const type of [TYPES.Date, TYPES.Time, TYPES.DateTime2]) {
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
      [TYPES.DateTime2, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011')]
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
      [TYPES.Time, null],
      [TYPES.DateTime2, null]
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

  it('reads procedure output values and output nulls with full precision', async function() {
    await run(`CREATE PROCEDURE #temporal_output
      @d date OUTPUT, @t time(7) OUTPUT, @dt datetime2(7) OUTPUT, @empty time(7) OUTPUT AS
      SET @d = DATEFROMPARTS(2024,2,29);
      SET @t = TIMEFROMPARTS(12,34,56,7891011,7);
      SET @dt = DATETIME2FROMPARTS(2024,2,29,12,34,56,7891011,7);
      SET @empty = NULL;`);
    const result = await run('#temporal_output', (request) => {
      request.addOutputParameter('d', TYPES.Date, null);
      request.addOutputParameter('t', TYPES.Time, null);
      request.addOutputParameter('dt', TYPES.DateTime2, null);
      request.addOutputParameter('empty', TYPES.Time, null);
    }, true);
    assert.hasAllKeys(result.outputs, ['d', 't', 'dt', 'empty']);
    assert.instanceOf(result.outputs.d.value, Temporal.PlainDate);
    assert.instanceOf(result.outputs.t.value, Temporal.PlainTime);
    assert.instanceOf(result.outputs.dt.value, Temporal.PlainDateTime);
    assert.strictEqual(String(result.outputs.d.value), '2024-02-29');
    assert.strictEqual(String(result.outputs.t.value), '12:34:56.7891011');
    assert.strictEqual(String(result.outputs.dt.value), '2024-02-29T12:34:56.7891011');
    assert.deepEqual(result.outputs.empty, { value: null, scale: 7 });
    assert.strictEqual(result.outputs.t.scale, 7);
    assert.strictEqual(result.outputs.dt.scale, 7);
  });

  it('rejects invalid parameters before dispatch and leaves the connection reusable', async function() {
    const cases: [DataType, unknown, number | undefined][] = [
      [TYPES.Date, undefined, undefined],
      [TYPES.Date, new Date(), undefined],
      [TYPES.Date, new Temporal.PlainDate(0, 1, 1), undefined],
      [TYPES.Time, Temporal.PlainTime.from('12:34:56.0000001'), 6],
      [TYPES.DateTime2, null, 8]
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
