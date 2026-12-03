import { assert } from 'chai';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { typeByName as TYPES, type DataType, resolveParameter } from '../../src/data-type';
import { type InternalConnectionOptions } from '../../src/connection';
import { type Metadata } from '../../src/metadata-parser';
import { type ParserOptions } from '../../src/token/stream-parser';
import { readValue } from '../../src/value-parser';
import WritableTrackingBuffer from '../../src/tracking-buffer/writable-tracking-buffer';

// AB#51030, baseline 61fb18413ed1a06799ae79a11f0466693ad20e86.
// Run: npm exec --no -- mocha --forbid-only test\unit\temporal-baseline-test.ts
// PowerShell deliberate red: $env:TEDIOUS_TEMPORAL_CONTRACT='1'; run the same command.
// The opt-in changes expectations, not execution; it specifies wire fidelity, not a new public API.
const contract = process.env.TEDIOUS_TEMPORAL_CONTRACT === '1';
const options = { tdsVersion: '7_4', useUTC: true } as InternalConnectionOptions;
const parserOptions = { useUTC: true } as ParserOptions;
const ticks = 452967891011; // 12:34:56.7891011 at scale 7.
const truncatedTicks = 452967890000;
const days = (Date.parse('2024-01-15T00:00:00Z') - Date.parse('2000-01-01T00:00:00Z')) / 86400000 + 730119;

function metadata(type: DataType, scale?: number): Metadata {
  return {
    userType: 0,
    flags: 0,
    type,
    collation: undefined,
    precision: undefined,
    scale,
    dataLength: undefined,
    schema: undefined,
    udtInfo: undefined
  };
}

function timeWire(type: DataType, timeTicks: number, offsetMinutes = 0): Buffer {
  const length = type === TYPES.Time ? 5 : type === TYPES.DateTime2 ? 8 : 10;
  const wire = Buffer.alloc(length + 1);
  wire[0] = length;
  wire.writeUIntLE(timeTicks, 1, 5);
  if (length >= 8) {
    wire.writeUIntLE(days, 6, 3);
  }
  if (length === 10) {
    wire.writeInt16LE(offsetMinutes, 9);
  }
  return wire;
}

function resolvedWire(type: DataType, value: unknown): Buffer {
  const resolved = resolveParameter({ type, name: 'p', value, scale: 7, output: false }, undefined, options);
  const buffer = new WritableTrackingBuffer();
  type.writeValue(buffer, resolved.data, options);
  return buffer.data;
}

function runInTimezone(tz: string, script: string): unknown {
  const child = spawnSync(process.execPath, ['-r', './test/setup.js', '-e', script], {
    cwd: path.resolve(__dirname, '..', '..'),
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
    timeout: 25000
  });
  assert.isUndefined(child.error, child.error?.message);
  assert.isNull(child.signal, 'child must finish, not time out');
  assert.strictEqual(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

describe(`AB#51030 native temporal ${contract ? 'CONTRACT (deliberate red)' : 'BASELINE'}`, function() {
  for (const type of [TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
    it(`${type.name}: resolved ISO string loses four fractional digits through Date.parse`, function() {
      const input = '2024-01-15T12:34:56.7891011Z';
      const wire = resolvedWire(type, input);
      assert.strictEqual(Date.parse(input), Date.parse('2024-01-15T12:34:56.789Z'));
      assert.strictEqual(wire.readUIntLE(1, 5), contract ? ticks : truncatedTicks,
                         'scale-7 wire ticks after resolveParameter(string)');
    });

    it(`${type.name}: parser nanosecondsDelta is not the writer nanosecondDelta`, function() {
      const source = timeWire(type, ticks);
      const result = readValue(source, 0, metadata(type, 7), parserOptions);
      const value = result.value as Date & { nanosecondsDelta: number, nanosecondDelta?: number };
      assert.strictEqual(result.offset, source.length);
      assert.strictEqual(value.nanosecondsDelta, 1011 / 1e7);
      assert.isUndefined(value.nanosecondDelta);
      assert.isFalse(Object.getOwnPropertyDescriptor(value, 'nanosecondsDelta')!.enumerable);
      assert.strictEqual(resolvedWire(type, value).readUIntLE(1, 5), contract ? ticks : truncatedTicks,
                         'scale-7 read -> resolveParameter -> write ticks (no property-name repair)');
    });
  }

  it('DateTimeOffset: distinct signed wire offsets collapse to the same Date', function() {
    // TDS datetimeoffset carries UTC date/time fields and a separate signed offset.
    const observations = [330, -480].map((offset) => {
      const source = timeWire(TYPES.DateTimeOffset, 452960000000, offset);
      const result = readValue(source, 0, metadata(TYPES.DateTimeOffset, 7), parserOptions);
      assert.strictEqual(result.offset, source.length);
      return result.value as Date;
    });
    assert.strictEqual(observations[0].toISOString(), '2024-01-15T12:34:56.000Z');
    assert.strictEqual(observations[1].toISOString(), observations[0].toISOString());
    const rewrittenOffsets = observations.map((value) => resolvedWire(TYPES.DateTimeOffset, value).readInt16LE(9));
    const hostOffset = -observations[0].getTimezoneOffset() || 0;
    assert.deepEqual(rewrittenOffsets, contract ? [330, -480] : [hostOffset, hostOffset],
                     'original offsets cannot be recovered from the parsed Dates');
  });

  for (const [tz, timezoneOffset] of [['UTC', 0], ['Asia/Kolkata', -330], ['America/Los_Angeles', 480]] as const) {
    it(`DateTimeOffset: separate-process TZ=${tz}, both useUTC modes`, function() {
      this.timeout(30000);
      const source = timeWire(TYPES.DateTimeOffset, 452960000000, 330);
      const script = `
        const { typeByName: TYPES, resolveParameter } = require('./src/data-type');
        const { readValue } = require('./src/value-parser');
        const BufferWriter = require('./src/tracking-buffer/writable-tracking-buffer');
        const source = Buffer.from('${source.toString('hex')}', 'hex');
        const results = [true, false].map((useUTC) => {
          const options = { useUTC, tdsVersion: '7_4' };
          const value = readValue(source, 0, { type: TYPES.DateTimeOffset, scale: 7 }, options).value;
          const resolved = resolveParameter({ type: TYPES.DateTimeOffset, name: 'p', value, scale: 7, output: false }, undefined, options);
          const writer = new BufferWriter();
          TYPES.DateTimeOffset.writeValue(writer, resolved.data, options);
          return { useUTC, iso: value.toISOString(), timezoneOffset: value.getTimezoneOffset(), wire: writer.data.toString('hex') };
        });
        process.stdout.write(JSON.stringify(results));
      `;
      const actual = runInTimezone(tz, script) as Array<{ useUTC: boolean, iso: string, timezoneOffset: number, wire: string }>;
      const expected = Buffer.from(source);
      expected.writeInt16LE(contract ? 330 : -timezoneOffset, 9);
      assert.deepEqual(actual, [true, false].map((useUTC) => ({
        useUTC,
        iso: '2024-01-15T12:34:56.000Z',
        timezoneOffset,
        wire: expected.toString('hex')
      })), 'same UTC fields, but baseline writes the host offset instead of the original +05:30');
    });
  }

  for (const [seconds, expectedMinute] of [['29.998', 754], ['29.999', 755], ['45.000', 755]] as const) {
    it(`SmallDateTime: 12:34:${seconds} ${expectedMinute === 754 ? 'stays at 12:34' : 'should round to 12:35'}`, function() {
      const wire = resolvedWire(TYPES.SmallDateTime, `2024-01-15T12:34:${seconds}Z`);
      assert.strictEqual(wire[0], 4);
      assert.strictEqual(wire.readUInt16LE(1), days - 693595);
      assert.strictEqual(wire.readUInt16LE(3), contract ? expectedMinute : 754,
                         'wire minutes since midnight (SQL Server rounds at 29.999 seconds)');
    });
  }

  it('DateTime: native 1/300-second ticks retain wire identity despite millisecond projection', function() {
    for (const second of [0, 45296, 86399]) {
      for (let tick = 0; tick < 300; tick++) {
        const source = Buffer.alloc(9);
        source[0] = 8;
        source.writeInt32LE(days - 693595, 1);
        source.writeUInt32LE(second * 300 + tick, 5);
        const result = readValue(source, 1, metadata(TYPES.DateTime), parserOptions);
        assert.strictEqual(result.offset, source.length);
        assert.strictEqual((result.value as Date).getUTCMilliseconds(), Math.round(tick * (10 / 3)));
        assert.deepEqual(resolvedWire(TYPES.DateTime, result.value), source, `native tick ${second * 300 + tick}`);
      }
    }
  });

  it('DateTime: UTC resolved upper boundary rounds .999 beyond SQL Server year 9999 (evidence only)', function() {
    this.timeout(30000);
    // UTC isolates writer overflow from the resolver's legacy host-local year validation.
    // Rejection versus rounding policy is deliberately not selected by this evidence case.
    const actual = runInTimezone('UTC', `
      const { typeByName: TYPES, resolveParameter } = require('./src/data-type');
      const { readValue } = require('./src/value-parser');
      const BufferWriter = require('./src/tracking-buffer/writable-tracking-buffer');
      const options = { useUTC: true, tdsVersion: '7_4' };
      const results = ['997', '998', '999'].map((fraction) => {
        const input = '9999-12-31T23:59:59.' + fraction + 'Z';
        const resolved = resolveParameter({ type: TYPES.DateTime, name: 'p', value: input, output: false }, undefined, options);
        const writer = new BufferWriter();
        TYPES.DateTime.writeValue(writer, resolved.data, options);
        const wire = writer.data;
        const decoded = readValue(wire, 1, { type: TYPES.DateTime }, options).value;
        return { input, days: wire.readInt32LE(1), ticks: wire.readUInt32LE(5), decoded: decoded.toISOString() };
      });
      process.stdout.write(JSON.stringify(results));
    `);
    assert.deepEqual(actual, [
      { input: '9999-12-31T23:59:59.997Z', days: 2958463, ticks: 25919999, decoded: '9999-12-31T23:59:59.997Z' },
      { input: '9999-12-31T23:59:59.998Z', days: 2958463, ticks: 25919999, decoded: '9999-12-31T23:59:59.997Z' },
      { input: '9999-12-31T23:59:59.999Z', days: 2958464, ticks: 0, decoded: '+010000-01-01T00:00:00.000Z' }
    ]);
  });
});
