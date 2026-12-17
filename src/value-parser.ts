import Parser, { type ParserOptions } from './token/stream-parser';
import { type Metadata, readCollation } from './metadata-parser';
import { TYPE } from './data-type';
import { dateFromDays, dateTimeOffsetFromUTC, isTemporalType, legacyDateTimeFromUnits, timeFromUnits, timeLength, validateTemporalScale, type TemporalType, type LegacyTemporalType } from './data-types/temporal';

import iconv from 'iconv-lite';
import { bufferToLowerCaseGuid, bufferToUpperCaseGuid } from './guid-parser';
import { NotEnoughDataError, Result, readBigInt64LE, readBigUInt64LE, readDoubleLE, readFloatLE, readInt16LE, readInt32LE, readUInt16LE, readUInt32LE, readUInt8, readUNumeric64LE, readUNumeric96LE, readUNumeric128LE } from './token/helpers';

const NULL = (1 << 16) - 1;
const MAX = (1 << 16) - 1;
const MONEY_DIVISOR = 10000;
const PLP_NULL = 0xFFFFFFFFFFFFFFFFn;
const UNKNOWN_PLP_LEN = 0xFFFFFFFFFFFFFFFEn;
const DEFAULT_ENCODING = 'utf8';

interface ValueResult extends Result<unknown> {
  variantMetadata?: Metadata['variantMetadata'];
}

function readTinyInt(buf: Buffer, offset: number): Result<number> {
  return readUInt8(buf, offset);
}

function readSmallInt(buf: Buffer, offset: number): Result<number> {
  return readInt16LE(buf, offset);
}

function readInt(buf: Buffer, offset: number): Result<number> {
  return readInt32LE(buf, offset);
}

function readBigInt(buf: Buffer, offset: number): Result<string> {
  let value;
  ({ offset, value } = readBigInt64LE(buf, offset));

  return new Result(value.toString(), offset);
}

function readReal(buf: Buffer, offset: number): Result<number> {
  return readFloatLE(buf, offset);
}

function readFloat(buf: Buffer, offset: number): Result<number> {
  return readDoubleLE(buf, offset);
}

function readSmallMoney(buf: Buffer, offset: number): Result<number> {
  let value;
  ({ offset, value } = readInt32LE(buf, offset));

  return new Result(value / MONEY_DIVISOR, offset);
}

function readMoney(buf: Buffer, offset: number): Result<number> {
  let high;
  ({ offset, value: high } = readInt32LE(buf, offset));

  let low;
  ({ offset, value: low } = readUInt32LE(buf, offset));

  return new Result((low + (0x100000000 * high)) / MONEY_DIVISOR, offset);
}

function readBit(buf: Buffer, offset: number): Result<boolean> {
  let value;
  ({ offset, value } = readUInt8(buf, offset));

  return new Result(!!value, offset);
}

function validateValueMetadata(metadata: Metadata, options: ParserOptions): void {

  const type = metadata.type;
  if (metadata.cryptoMetadata && (isTemporalType(type.name) || isTemporalType(metadata.cryptoMetadata.baseTypeInfo?.type.name ?? ''))) {
    throw new TypeError('Encrypted temporal results are not supported.');
  }
  if (type.name === 'Time' || type.name === 'DateTime2' || type.name === 'DateTimeOffset') {
    validateTemporalScale(metadata.scale);
  } else if (type.name === 'DateTimeN' && metadata.dataLength !== 4 && metadata.dataLength !== 8) {
    throw new RangeError('Invalid DateTimeN metadata length.');
  }
}

function readValue(buf: Buffer, offset: number, metadata: Metadata, options: ParserOptions): ValueResult {
  validateValueMetadata(metadata, options);
  const type = metadata.type;

  switch (type.name) {
    case 'Null':
      return new Result(null, offset);

    case 'TinyInt': {
      return readTinyInt(buf, offset);
    }

    case 'SmallInt': {
      return readSmallInt(buf, offset);
    }

    case 'Int': {
      return readInt(buf, offset);
    }

    case 'BigInt': {
      return readBigInt(buf, offset);
    }

    case 'IntN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 1:
          return readTinyInt(buf, offset);
        case 2:
          return readSmallInt(buf, offset);
        case 4:
          return readInt(buf, offset);
        case 8:
          return readBigInt(buf, offset);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for IntN');
      }
    }

    case 'Real': {
      return readReal(buf, offset);
    }

    case 'Float': {
      return readFloat(buf, offset);
    }

    case 'FloatN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 4:
          return readReal(buf, offset);
        case 8:
          return readFloat(buf, offset);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for FloatN');
      }
    }

    case 'SmallMoney': {
      return readSmallMoney(buf, offset);
    }

    case 'Money':
      return readMoney(buf, offset);

    case 'MoneyN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 4:
          return readSmallMoney(buf, offset);
        case 8:
          return readMoney(buf, offset);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for MoneyN');
      }
    }

    case 'Bit': {
      return readBit(buf, offset);
    }

    case 'BitN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 1:
          return readBit(buf, offset);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for BitN');
      }
    }

    case 'VarChar':
    case 'Char': {
      const codepage = metadata.collation!.codepage!;

      let dataLength;
      ({ offset, value: dataLength } = readUInt16LE(buf, offset));

      if (dataLength === NULL) {
        return new Result(null, offset);
      }

      return readChars(buf, offset, dataLength, codepage);
    }

    case 'NVarChar':
    case 'NChar': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt16LE(buf, offset));

      if (dataLength === NULL) {
        return new Result(null, offset);
      }

      return readNChars(buf, offset, dataLength);
    }

    case 'VarBinary':
    case 'Binary': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt16LE(buf, offset));

      if (dataLength === NULL) {
        return new Result(null, offset);
      }

      return readBinary(buf, offset, dataLength);
    }

    case 'Text': {
      let textPointerLength;
      ({ offset, value: textPointerLength } = readUInt8(buf, offset));

      if (textPointerLength === 0) {
        return new Result(null, offset);
      }

      // Textpointer
      ({ offset } = readBinary(buf, offset, textPointerLength));

      // Timestamp
      ({ offset } = readBinary(buf, offset, 8));

      let dataLength;
      ({ offset, value: dataLength } = readUInt32LE(buf, offset));

      return readChars(buf, offset, dataLength, metadata.collation!.codepage!);
    }

    case 'NText': {
      let textPointerLength;
      ({ offset, value: textPointerLength } = readUInt8(buf, offset));

      if (textPointerLength === 0) {
        return new Result(null, offset);
      }

      // Textpointer
      ({ offset } = readBinary(buf, offset, textPointerLength));

      // Timestamp
      ({ offset } = readBinary(buf, offset, 8));

      let dataLength;
      ({ offset, value: dataLength } = readUInt32LE(buf, offset));

      return readNChars(buf, offset, dataLength);
    }

    case 'Image': {
      let textPointerLength;
      ({ offset, value: textPointerLength } = readUInt8(buf, offset));

      if (textPointerLength === 0) {
        return new Result(null, offset);
      }

      // Textpointer
      ({ offset } = readBinary(buf, offset, textPointerLength));

      // Timestamp
      ({ offset } = readBinary(buf, offset, 8));

      let dataLength;
      ({ offset, value: dataLength } = readUInt32LE(buf, offset));

      return readBinary(buf, offset, dataLength);
    }

    case 'SmallDateTime': {
      return readLegacyTemporal(buf, offset, 'SmallDateTime');
    }


    case 'DateTime': {
      return readLegacyTemporal(buf, offset, 'DateTime');
    }


    case 'DateTimeN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));
      if (dataLength === 0) return new Result(null, offset);
      if (dataLength !== metadata.dataLength) {
        throw new RangeError('DateTimeN value length does not match its metadata.');
      }
      return readLegacyTemporal(buf, offset, dataLength === 4 ? 'SmallDateTime' : 'DateTime');
    }


    case 'Time': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));
      return readTemporal(buf, offset, dataLength, 'Time', metadata.scale);
    }


    case 'Date': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));
      return readTemporal(buf, offset, dataLength, 'Date');
    }


    case 'DateTime2': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));
      return readTemporal(buf, offset, dataLength, 'DateTime2', metadata.scale);
    }


    case 'DateTimeOffset': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));
      return readTemporal(buf, offset, dataLength, 'DateTimeOffset', metadata.scale);
    }


    case 'NumericN':
    case 'DecimalN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      if (dataLength === 0) {
        return new Result(null, offset);
      }

      return readNumeric(buf, offset, dataLength, metadata.precision!, metadata.scale!);
    }

    case 'UniqueIdentifier': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 0x10:
          return readUniqueIdentifier(buf, offset, options);

        default:
          throw new Error(`Unsupported guid size ${dataLength! - 1}`);
      }
    }

    case 'Variant': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt32LE(buf, offset));

      if (dataLength === 0) {
        return new Result(null, offset);
      }

      return readVariant(buf, offset, options, dataLength);
    }

    default: {
      throw new Error('Invalid type!');
    }
  }
}

function isPLPStream(metadata: Metadata) {
  switch (metadata.type.name) {
    case 'VarChar':
    case 'NVarChar':
    case 'VarBinary': {
      return metadata.dataLength === MAX;
    }

    case 'Xml': {
      return true;
    }

    case 'UDT': {
      return true;
    }
  }
}

function readUniqueIdentifier(buf: Buffer, offset: number, options: ParserOptions): Result<string> {
  let data;
  ({ value: data, offset } = readBinary(buf, offset, 0x10));

  return new Result(options.lowerCaseGuids ? bufferToLowerCaseGuid(data) : bufferToUpperCaseGuid(data), offset);
}

function readNumeric(buf: Buffer, offset: number, dataLength: number, _precision: number, scale: number): Result<number> {
  let sign;
  ({ offset, value: sign } = readUInt8(buf, offset));

  sign = sign === 1 ? 1 : -1;

  let value;
  if (dataLength === 5) {
    ({ offset, value } = readUInt32LE(buf, offset));
  } else if (dataLength === 9) {
    ({ offset, value } = readUNumeric64LE(buf, offset));
  } else if (dataLength === 13) {
    ({ offset, value } = readUNumeric96LE(buf, offset));
  } else if (dataLength === 17) {
    ({ offset, value } = readUNumeric128LE(buf, offset));
  } else {
    throw new Error(`Unsupported numeric dataLength ${dataLength}`);
  }

  return new Result((value * sign) / Math.pow(10, scale), offset);
}

function readVariant(buf: Buffer, offset: number, options: ParserOptions, dataLength: number): ValueResult {
  if (dataLength < 2) {
    throw new RangeError('Invalid sql_variant data length.');
  }
  let baseType;
  ({ value: baseType, offset } = readUInt8(buf, offset));

  const type = TYPE[baseType];
  if (!type) {
    throw new RangeError('Invalid sql_variant base type.');
  }

  let propBytes;
  ({ value: propBytes, offset } = readUInt8(buf, offset));

  dataLength = dataLength - propBytes - 2;


  if (type.name === 'DateTime' || type.name === 'SmallDateTime') {
    if (propBytes !== 0 || dataLength !== (type.name === 'DateTime' ? 8 : 4)) {
      throw new RangeError('Invalid legacy temporal sql_variant metadata.');
    }
    return Object.assign(readLegacyTemporal(buf, offset, type.name), { variantMetadata: { type, scale: undefined } });
  }
  if (type.name === 'DateTimeN') {
    throw new RangeError('DateTimeN is not a valid sql_variant base type.');
  }
  if (type.name === 'Date' || type.name === 'Time' || type.name === 'DateTime2' || type.name === 'DateTimeOffset') {
    if (propBytes !== (type.name === 'Date' ? 0 : 1) || dataLength <= 0) {
      throw new RangeError('Invalid temporal sql_variant metadata.');
    }
    let scale;
    if (propBytes === 1) {
      ({ value: scale, offset } = readUInt8(buf, offset));
    }
    return Object.assign(readTemporal(buf, offset, dataLength, type.name, scale), { variantMetadata: { type, scale } });
  }


  switch (type.name) {
    case 'UniqueIdentifier':
      return readUniqueIdentifier(buf, offset, options);

    case 'Bit':
      return readBit(buf, offset);

    case 'TinyInt':
      return readTinyInt(buf, offset);

    case 'SmallInt':
      return readSmallInt(buf, offset);

    case 'Int':
      return readInt(buf, offset);

    case 'BigInt':
      return readBigInt(buf, offset);


    case 'Real':
      return readReal(buf, offset);

    case 'Float':
      return readFloat(buf, offset);

    case 'SmallMoney':
      return readSmallMoney(buf, offset);

    case 'Money':
      return readMoney(buf, offset);


    case 'VarBinary':
    case 'Binary': {
      // maxLength (unused?)
      ({ offset } = readUInt16LE(buf, offset));

      return readBinary(buf, offset, dataLength);
    }

    case 'NumericN':
    case 'DecimalN': {
      let precision;
      ({ value: precision, offset } = readUInt8(buf, offset));

      let scale;
      ({ value: scale, offset } = readUInt8(buf, offset));

      return readNumeric(buf, offset, dataLength, precision, scale);
    }

    case 'VarChar':
    case 'Char': {
      // maxLength (unused?)
      ({ offset } = readUInt16LE(buf, offset));

      let collation;
      ({ value: collation, offset } = readCollation(buf, offset));

      return readChars(buf, offset, dataLength, collation.codepage!);
    }

    case 'NVarChar':
    case 'NChar': {
      // maxLength (unused?)
      ({ offset } = readUInt16LE(buf, offset));

      // collation (unused?)
      ({ offset } = readCollation(buf, offset));

      return readNChars(buf, offset, dataLength);
    }

    default:
      throw new Error('Invalid type!');
  }
}

function readBinary(buf: Buffer, offset: number, dataLength: number): Result<Buffer> {
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }

  return new Result(buf.slice(offset, offset + dataLength), offset + dataLength);
}

function readChars(buf: Buffer, offset: number, dataLength: number, codepage: string): Result<string> {
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }

  return new Result(iconv.decode(buf.slice(offset, offset + dataLength), codepage ?? DEFAULT_ENCODING), offset + dataLength);
}

function readNChars(buf: Buffer, offset: number, dataLength: number): Result<string> {
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }

  return new Result(buf.toString('ucs2', offset, offset + dataLength), offset + dataLength);
}

/**
 * Reads a PLP (partially length-prefixed) value.
 *
 * PLP values can be arbitrarily large and span many chunks of incoming data,
 * so they are read incrementally: whatever part of the value is available is
 * consumed right away, and the reader's progress is kept across calls. If the
 * available data runs out, `NotEnoughDataError` is thrown and `read` can be
 * called again once more data has arrived.
 */
class PLPReader {
  declare metadata: Metadata;

  // The value's total length as announced by the server, or `undefined`
  // while it has not been read yet.
  declare expectedLength: bigint | undefined;

  declare chunks: Buffer[];
  declare length: number;

  // Number of bytes of the current PLP chunk that have not been read yet.
  declare chunkRemaining: number;

  constructor(metadata: Metadata) {
    this.metadata = metadata;
    this.expectedLength = undefined;
    this.chunks = [];
    this.length = 0;
    this.chunkRemaining = 0;
  }

  read(parser: Parser): unknown {
    if (this.expectedLength === undefined) {
      const { value, offset } = readBigUInt64LE(parser.buffer, parser.position);
      parser.position = offset;
      this.expectedLength = value;
    }

    if (this.expectedLength === PLP_NULL) {
      return null;
    }

    while (true) {
      if (this.chunkRemaining === 0) {
        const { value: chunkLength, offset } = readUInt32LE(parser.buffer, parser.position);
        parser.position = offset;

        if (chunkLength === 0) {
          break;
        }

        this.chunkRemaining = chunkLength;
      }

      const buf = parser.buffer;
      const start = parser.position;
      const end = Math.min(start + this.chunkRemaining, buf.length);
      if (start === end) {
        throw new NotEnoughDataError(start + 1);
      }

      this.chunks.push(buf.subarray(start, end));
      this.length += end - start;
      this.chunkRemaining -= end - start;
      parser.position = end;
    }

    if (this.expectedLength !== UNKNOWN_PLP_LEN && this.length !== Number(this.expectedLength)) {
      throw new Error('Partially Length-prefixed Bytes unmatched lengths : expected ' + this.expectedLength + ', but got ' + this.length + ' bytes');
    }

    // `Buffer.concat` always copies, so the value never keeps the (possibly
    // much larger) incoming data buffers alive.
    const data = Buffer.concat(this.chunks, this.length);

    switch (this.metadata.type.name) {
      case 'NVarChar':
      case 'Xml':
        return data.toString('ucs2');

      case 'VarChar':
        return iconv.decode(data, this.metadata.collation?.codepage ?? DEFAULT_ENCODING);

      default:
        return data;
    }
  }
}

function readLegacyTemporal(buf: Buffer, offset: number, name: LegacyTemporalType): Result<unknown> {
  const dataLength = name === 'DateTime' ? 8 : 4;
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }
  const days = name === 'DateTime' ? buf.readInt32LE(offset) : buf.readUInt16LE(offset);
  const units = name === 'DateTime' ? buf.readUInt32LE(offset + 4) : buf.readUInt16LE(offset + 2);
  return new Result(legacyDateTimeFromUnits(name, days, units), offset + dataLength);
}

function readTemporal(buf: Buffer, offset: number, dataLength: number, name: TemporalType, scale?: number): Result<unknown> {
  const resolvedScale = name === 'Date' ? 0 : validateTemporalScale(scale);
  const timeBytes = name === 'Date' ? 0 : timeLength(resolvedScale);
  const expectedLength = timeBytes + (name === 'Time' ? 0 : 3) + (name === 'DateTimeOffset' ? 2 : 0);
  if (dataLength !== 0 && dataLength !== expectedLength) {
    throw new RangeError(`Invalid ${name} data length ${dataLength}.`);
  }
  if (dataLength === 0) {
    return new Result(null, offset);
  }
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }

  if (name === 'Date') {
    return new Result(dateFromDays(buf.readUIntLE(offset, 3)), offset + dataLength);
  }

  const time = timeFromUnits(buf.readUIntLE(offset, timeBytes), resolvedScale);
  if (name === 'Time') {
    return new Result(time, offset + dataLength);
  }
  const dateTime = dateFromDays(buf.readUIntLE(offset + timeBytes, 3)).toPlainDateTime(time);
  const value = name === 'DateTimeOffset' ?
    dateTimeOffsetFromUTC(dateTime, buf.readInt16LE(offset + timeBytes + 3), resolvedScale) : dateTime;
  return new Result(value, offset + dataLength);
}

module.exports.readValue = readValue;
module.exports.isPLPStream = isPLPStream;
module.exports.PLPReader = PLPReader;

export { readValue, validateValueMetadata, isPLPStream, PLPReader };
