import { assert } from 'chai';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import sinon from 'sinon';

import { Connection, Request, Temporal, TYPES, InputError, RequestError } from '../../src/tedious';
import { type DataType, resolveParameter } from '../../src/data-type';
import { type InternalConnectionOptions } from '../../src/connection';
import Parser, { type ParserOptions } from '../../src/token/stream-parser';
import { RowToken, NBCRowToken, ReturnValueToken } from '../../src/token/token';
import { type ColumnMetadata } from '../../src/token/colmetadata-token-parser';
import { readValue } from '../../src/value-parser';
import WritableTrackingBuffer from '../../src/tracking-buffer/writable-tracking-buffer';
import RpcRequestPayload from '../../src/rpcrequest-payload';

const options = { useNewTypes: true, useUTC: true, tdsVersion: '7_4' } as InternalConnectionOptions;
const parserOptions = options as ParserOptions;

function metadata(type: DataType, scale?: number): ColumnMetadata {
  return {
    type, scale, colName: 'value', userType: 0, flags: 0,
    precision: undefined, dataLength: undefined, collation: undefined, schema: undefined, udtInfo: undefined
  };
}

function encode(type: DataType, value: unknown, scale?: number, config = options): Buffer {
  const resolved = resolveParameter({ name: 'p', type, value, scale, output: false }, undefined, config);
  const buffer = new WritableTrackingBuffer();
  type.writeValue(buffer, resolved.data, config);
  return buffer.data;
}

function variant(type: DataType, wire: Buffer, scale?: number): Buffer {
  const properties = scale === undefined ? Buffer.alloc(0) : Buffer.from([scale]);
  const body = Buffer.concat([Buffer.from([type.id, properties.length]), properties, wire.subarray(1)]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length);
  return Buffer.concat([length, body]);
}

describe('AB#51031 exact temporal transport', function() {
  for (const [text, days] of [['0001-01-01', 0], ['2024-02-29', 738944], ['9999-12-31', 3652058]] as const) {
    it(`date encodes independent day-count fixture ${text}`, function() {
      const wire = encode(TYPES.Date, Temporal.PlainDate.from(text));
      assert.strictEqual(wire[0], 3);
      assert.strictEqual(wire.readUIntLE(1, 3), days);
      const result = readValue(wire, 0, metadata(TYPES.Date), parserOptions);
      assert.instanceOf(result.value, Temporal.PlainDate);
      assert.strictEqual(String(result.value), text);
      assert.strictEqual(result.offset, wire.length);
      assert.deepEqual(encode(TYPES.Date, result.value), wire);
      assert.strictEqual(String(readValue(variant(TYPES.Date, wire), 0, metadata(TYPES.Variant), parserOptions).value), text);
    });
  }

  for (let scale = 0; scale <= 7; scale++) {
    for (const type of [TYPES.Time, TYPES.DateTime2]) {
      it(`${type.name}(${scale}) preserves fractions and boundary wire identity`, function() {
        const fraction = scale ? '.' + '1234567'.slice(0, scale) : '';
        const lastFraction = scale ? '.' + '9'.repeat(scale) : '';
        const timeTexts = ['00:00:00', `12:34:56${fraction}`, `23:59:59${lastFraction}`];
        const units = [0, 45296 * (10 ** scale) + Number('1234567'.slice(0, scale)), 86400 * (10 ** scale) - 1];
        const dates = ['0001-01-01', '2024-02-29', '9999-12-31'];
        const days = [0, 738944, 3652058];
        const timeBytes = scale <= 2 ? 3 : scale <= 4 ? 4 : 5;

        for (let i = 0; i < timeTexts.length; i++) {
          const value = type === TYPES.Time ? Temporal.PlainTime.from(timeTexts[i]) : Temporal.PlainDateTime.from(`${dates[i]}T${timeTexts[i]}`);
          const wire = encode(type, value, scale);
          assert.strictEqual(wire[0], timeBytes + (type === TYPES.Time ? 0 : 3));
          assert.strictEqual(wire.readUIntLE(1, timeBytes), units[i]);
          if (type === TYPES.DateTime2) {
            assert.strictEqual(wire.readUIntLE(1 + timeBytes, 3), days[i]);
          }
          const result = readValue(wire, 0, metadata(type, scale), parserOptions);
          assert.strictEqual(String(result.value), value.toString());
          assert.strictEqual(result.offset, wire.length);
          assert.deepEqual(encode(type, result.value, scale), wire);
          assert.strictEqual(String(readValue(variant(type, wire, scale), 0, metadata(TYPES.Variant), parserOptions).value), value.toString());
        }
      });
    }
  }

  it('defaults modern precision to seven, including nulls, and preserves explicit zero', function() {
    for (const type of [TYPES.Time, TYPES.DateTime2]) {
      for (const scale of [undefined, 0, 7]) {
        const request = new Request('SELECT @p', () => {});
        request.addParameter('p', type, null, scale === undefined ? undefined : { scale });
        request.validateParameters(undefined, options);
        assert.strictEqual(request.resolvedParameters[0].data.scale, scale ?? 7);
        for (const useNewTypes of [true, false]) {
          const connection = new Connection({ server: 'unused', options: { useNewTypes } });
          const send = sinon.stub(connection, 'makeRequest');
          try {
            connection.execSql(request);
            assert.isTrue(send.calledOnce);
            const payload = send.firstCall.args[2];
            if (!(payload instanceof RpcRequestPayload)) {
              assert.fail('Expected RPC payload');
            }
            const expectedScale = scale ?? (useNewTypes ? 7 : 0);
            assert.strictEqual(payload.parameters.find((parameter) => parameter.name === 'params')!.data.value, `@p ${type === TYPES.Time ? 'time' : 'datetime2'}(${expectedScale})`);
            assert.strictEqual(request.parameters[0].scale, scale, 'resolution must not change caller metadata when a Request is reused across modes');
          } finally {
            connection.close();
          }
        }
        assert.deepEqual(encode(type, null, scale), Buffer.from([0]));
        assert.isNull(readValue(Buffer.from([0]), 0, metadata(type, scale ?? 7), parserOptions).value);
      }
    }
    assert.deepEqual(encode(TYPES.Date, null), Buffer.from([0]));
    assert.isNull(readValue(Buffer.from([0]), 0, metadata(TYPES.Date), parserOptions).value);
  });

  it('rejects incorrect classes, implicit parsing, undefined, range and precision loss', function() {
    for (const type of [TYPES.Date, TYPES.Time, TYPES.DateTime2]) {
      for (const value of [undefined, new Date(), '2023-02-29', { year: 2023, month: 2, day: 29 }, Temporal.Instant.fromEpochMilliseconds(0)]) {
        assert.throws(() => encode(type, value), TypeError);
      }
    }
    assert.throws(() => encode(TYPES.Date, new Temporal.PlainDate(0, 1, 1)), RangeError);
    assert.throws(() => encode(TYPES.Date, new Temporal.PlainDate(10000, 1, 1)), RangeError);
    assert.throws(() => encode(TYPES.DateTime2, new Temporal.PlainDateTime(0, 1, 1)), RangeError);
    assert.throws(() => encode(TYPES.DateTime2, new Temporal.PlainDateTime(10000, 1, 1)), RangeError);
    assert.throws(() => encode(TYPES.Time, Temporal.PlainDate.from('2024-01-01')), TypeError);
    assert.throws(() => encode(TYPES.DateTime2, Temporal.PlainTime.from('12:00')), TypeError);
    for (let scale = 0; scale <= 7; scale++) {
      const fraction = '0'.repeat(scale) + '1';
      assert.throws(() => encode(TYPES.Time, Temporal.PlainTime.from(`12:00:00.${fraction}`), scale), RangeError, 'precision');
      assert.throws(() => encode(TYPES.DateTime2, Temporal.PlainDateTime.from(`2024-01-01T12:00:00.${fraction}`), scale), RangeError, 'precision');
    }
    for (const scale of [-1, 8, 1.5, NaN, Infinity]) {
      assert.throws(() => encode(TYPES.Time, null, scale), RangeError, 'scale');
      assert.throws(() => encode(TYPES.DateTime2, null, scale), RangeError, 'scale');
    }
  });

  it('uses the ISO calendar day rather than non-ISO calendar labels', function() {
    const iso = Temporal.PlainDate.from('2024-02-29');
    const nonIso = iso.withCalendar('hebrew');
    assert.deepEqual(encode(TYPES.Date, nonIso), encode(TYPES.Date, iso));
  });

  it('rejects impossible wire lengths, scales, calendar ranges and times rather than constraining them', function() {
    for (const scale of [-1, 8, 1.5, NaN, undefined]) {
      assert.throws(() => readValue(Buffer.from([0]), 0, metadata(TYPES.Time, scale), parserOptions), RangeError);
    }
    for (const [type, wire, scale] of [
      [TYPES.Date, Buffer.from([2, 0, 0]), undefined],
      [TYPES.Time, Buffer.from([4, 0, 0, 0, 0]), 0],
      [TYPES.DateTime2, Buffer.from([7, 0, 0, 0, 0, 0, 0, 0]), 7]
    ] as const) {
      assert.throws(() => readValue(wire, 0, metadata(type, scale), parserOptions), RangeError, 'length');
    }
    const date = Buffer.alloc(4);
    date[0] = 3;
    date.writeUIntLE(3652059, 1, 3);
    assert.throws(() => readValue(date, 0, metadata(TYPES.Date), parserOptions), RangeError, 'day');
    const time = Buffer.alloc(6);
    time[0] = 5;
    time.writeUIntLE(864000000000, 1, 5);
    assert.throws(() => readValue(time, 0, metadata(TYPES.Time, 7), parserOptions), RangeError, 'time');
    const badVariant = variant(TYPES.Date, encode(TYPES.Date, Temporal.PlainDate.from('2024-01-01')));
    badVariant[5] = 1;
    assert.throws(() => readValue(badVariant, 0, metadata(TYPES.Variant), parserOptions), RangeError, 'variant');
  });

  it('decodes row, NBC row and output tokens split at every byte', async function() {
    const value = Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011');
    const wire = encode(TYPES.DateTime2, value, 7);
    for (const tokenType of [0xd1, 0xd2]) {
      const data = Buffer.concat([Buffer.from(tokenType === 0xd1 ? [tokenType] : [tokenType, 0]), wire]);
      const tokens = [];
      for await (const token of Parser.parseTokens(Array.from(data, (byte) => Buffer.from([byte])), parserOptions, [metadata(TYPES.DateTime2, 7)])) {
        tokens.push(token);
      }
      assert.lengthOf(tokens, 1);
      const token = tokens[0];
      if (!(token instanceof RowToken) && !(token instanceof NBCRowToken)) {
        assert.fail('Expected a row token');
      }
      assert.strictEqual(String(token.columns[0].value), value.toString());
    }

    const output = new WritableTrackingBuffer();
    output.writeUInt8(0xac);
    output.writeUInt16LE(0);
    output.writeBVarchar('@p', 'ucs2');
    output.writeUInt8(1);
    output.writeUInt32LE(0);
    output.writeUInt16LE(0);
    TYPES.DateTime2.writeTypeInfo(output, { value, scale: 7 }, options);
    output.writeBuffer(wire);
    const tokens = [];
    for await (const token of Parser.parseTokens(Array.from(output.data, (byte) => Buffer.from([byte])), parserOptions)) {
      tokens.push(token);
    }
    assert.lengthOf(tokens, 1);
    const token = tokens[0];
    if (!(token instanceof ReturnValueToken)) {
      assert.fail('Expected an output token');
    }
    assert.strictEqual(token.paramName, 'p');
    assert.strictEqual(String(token.value), value.toString());
    assert.strictEqual(token.metadata.scale, 7);
  });

  it('rejects an invalid parameter before starting the request or consuming an earlier streamed value', async function() {
    const connection = new Connection({ server: 'unused', options: { useNewTypes: true } });
    const makeRequest = sinon.spy(connection, 'makeRequest');
    let pulled = false;
    const source = { async *[Symbol.asyncIterator]() { pulled = true; yield 'unused'; } };
    try {
      await new Promise<void>((resolve, reject) => {
        const request = new Request('SELECT @bad', (error) => {
          try {
            assert.instanceOf(error, RequestError);
            assert.strictEqual(error?.code, 'EPARAM');
            assert.instanceOf(error?.cause, RangeError);
            assert.include(error!.message, 'bad');
            assert.isFalse(pulled);
            assert.isFalse(makeRequest.called);
            resolve();
          } catch (error) {
            reject(error);
          }
        });
        request.addParameter('large', TYPES.NVarChar, source);
        request.addParameter('bad', TYPES.Time, Temporal.PlainTime.from('12:00:00.0000001'), { scale: 6 });
        connection.execSql(request);
      });
    } finally {
      connection.close();
    }
  });

  it('prepares metadata without a value and uses scale seven for a null placeholder', function() {
    const connection = new Connection({ server: 'unused', options: { useNewTypes: true } });
    const makeRequest = sinon.stub(connection, 'makeRequest');
    try {
      const request = new Request('SELECT @p', () => {});
      request.addParameter('p', TYPES.DateTime2);
      connection.prepare(request);
      assert.isTrue(makeRequest.calledOnce);
      const payload = makeRequest.firstCall.args[2];
      if (!(payload instanceof RpcRequestPayload)) {
        assert.fail('Expected RPC payload');
      }
      assert.strictEqual(payload.parameters.find((parameter) => parameter.name === 'params')!.data.value, '@p datetime2(7)');
      assert.isUndefined(request.parameters[0].value);
    } finally {
      connection.close();
    }
  });

  it('refuses invalid prepare metadata and missing execution values before sending either RPC', async function() {
    for (const prepare of [true, false]) {
      const connection = new Connection({ server: 'unused', options: { useNewTypes: true } });
      const makeRequest = sinon.spy(connection, 'makeRequest');
      try {
        await new Promise<void>((resolve, reject) => {
          const onFailure = (error?: Error | null) => {
            try {
              assert.instanceOf(error, InputError);
              assert.include(error!.message, "'bad'");
              assert.instanceOf(error!.cause, prepare ? RangeError : TypeError);
              assert.isFalse(makeRequest.called);
              resolve();
            } catch (error) {
              reject(error);
            }
          };
          const request = new Request('SELECT @bad', onFailure);
          request.once('error', onFailure);
          request.addParameter('bad', TYPES.Time, undefined, prepare ? { scale: 8 } : undefined);
          if (prepare) {
            connection.prepare(request);
          } else {
            request.handle = 1;
            connection.execute(request);
          }
        });
      } finally {
        connection.close();
      }
    }
  });

  it('refuses unqualified temporal types, encryption, bulk and streamed TVPs before effects', function() {
    for (const type of [TYPES.DateTimeOffset, TYPES.DateTime, TYPES.SmallDateTime]) {
      assert.throws(() => encode(type, null), TypeError, 'not supported');
      assert.throws(() => readValue(Buffer.from([0]), 0, metadata(type), parserOptions), TypeError, 'not supported');
    }
    assert.throws(() => resolveParameter({
      name: 'encrypted', type: TYPES.Date, value: null, output: false, forceEncrypt: true
    }, undefined, options), TypeError, 'Encrypted');
    assert.throws(() => encode(TYPES.Date, null, undefined, { ...options, tdsVersion: '7_2' }), TypeError, 'TDS');
    let pulled = false;
    const rows = { async *[Symbol.asyncIterator]() { pulled = true; yield [null]; } };
    assert.throws(() => resolveParameter({
      name: 'table', type: TYPES.TVP, output: false,
      value: { name: 'T', columns: [{ name: 'd', type: TYPES.Date }], rows }
    }, undefined, options), TypeError, 'TVP');
    assert.isFalse(pulled);
    const connection = new Connection({ server: 'unused', options: { useNewTypes: true } });
    try {
      const bulk = connection.newBulkLoad('#unused', () => {});
      assert.throws(() => bulk.addColumn('d', TYPES.Date, {}), TypeError, 'bulk');
      assert.isEmpty(bulk.columns);
    } finally {
      connection.close();
    }
  });

  it('preserves omitted/false Date coercion, null scale and decoded Date results', function() {
    for (const useNewTypes of [undefined, false]) {
      const config = { ...options, useNewTypes } as InternalConnectionOptions;
      for (const type of [TYPES.Date, TYPES.Time, TYPES.DateTime2]) {
        const wire = encode(type, '2024-01-15T12:34:56.7891011Z', 7, config);
        assert.instanceOf(readValue(wire, 0, metadata(type, 7), config).value, Date);
        const resolved = resolveParameter({ type, name: 'p', value: undefined, output: false }, undefined, config);
        assert.isNull(resolved.data.value);
        if (type !== TYPES.Date) {
          assert.strictEqual(resolved.data.scale, 0);
        }
      }
      assert.strictEqual(resolveParameter({ type: TYPES.Decimal, name: 'p', value: '1.25', output: false }, undefined, config).data.value, 1.25);
    }
  });

  for (const tz of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles']) {
    it(`is timezone independent in a separate ${tz} process, including DST gaps and overlaps`, function() {
      this.timeout(65000);
      const script = `
        const assert = require('node:assert/strict');
        const before = globalThis.Temporal;
        const { Temporal, TYPES } = require('./src/tedious');
        assert.strictEqual(globalThis.Temporal, before);
        assert.strictEqual(Temporal, require('@js-temporal/polyfill').Temporal);
        const { resolveParameter } = require('./src/data-type');
        const { readValue } = require('./src/value-parser');
        const Writer = require('./src/tracking-buffer/writable-tracking-buffer');
        const values = ['2024-03-10T02:30:00.1234567', '2024-11-03T01:30:00.7654321'];
        const result = [];
        for (const useUTC of [true, false]) {
          for (const text of values) {
            const options = { useNewTypes: true, useUTC, tdsVersion: '7_4' };
            const parameter = resolveParameter({ name: 'p', type: TYPES.DateTime2, value: Temporal.PlainDateTime.from(text), scale: 7, output: false }, undefined, options);
            const writer = new Writer();
            TYPES.DateTime2.writeValue(writer, parameter.data, options);
            const decoded = readValue(writer.data, 0, { type: TYPES.DateTime2, scale: 7 }, options).value;
            result.push([decoded.toString(), writer.data.toString('hex')]);
          }
        }
        process.stdout.write(JSON.stringify(result));
      `;
      const result = spawnSync(process.execPath, ['-r', './test/setup.js', '-e', script], {
        cwd: path.resolve(__dirname, '..', '..'), env: { ...process.env, TZ: tz }, encoding: 'utf8', timeout: 60000
      });
      assert.isUndefined(result.error, result.error?.message);
      assert.isNull(result.signal);
      assert.strictEqual(result.status, 0, result.stderr);
      const actual: string[][] = JSON.parse(result.stdout);
      assert.deepEqual(actual[0], actual[2]);
      assert.deepEqual(actual[1], actual[3]);
      assert.strictEqual(actual[0][0], '2024-03-10T02:30:00.1234567');
      assert.strictEqual(actual[1][0], '2024-11-03T01:30:00.7654321');
      assert.strictEqual(actual[0][1], '0887da7df4148a460b');
      assert.strictEqual(actual[1][1], '08b1671b930c78470b');
    });
  }
});
