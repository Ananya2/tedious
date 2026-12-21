import { type DataType } from '../data-type';
import DateTimeN from './datetimen';
import { daysSinceYearOne, epochDay, rejectTemporalDateCoercion, writeLegacyTemporal } from './temporal';

const EPOCH_DAY = epochDay(1900, 1, 1) - epochDay(1, 1, 1);

const TYPE_INFO = Buffer.from([DateTimeN.id, 0x04]);

const SmallDateTime: DataType = {
  id: 0x3A,
  type: 'DATETIM4',
  name: 'SmallDateTime',

  declaration: function() {
    return 'smalldatetime';
  },

  writeTypeInfo(buffer) {
    buffer.writeBuffer(TYPE_INFO);
  },

  writeValue(buffer, parameter, options) {
    if (options.useTemporal) {
      writeLegacyTemporal(buffer, parameter, 'SmallDateTime');
      return;
    }

    const value = parameter.value as Date | null;
    if (value == null) {
      buffer.writeUInt8(0x00);
      return;
    }

    const days = daysSinceYearOne(value, options.useUTC) - EPOCH_DAY;
    const minutes = options.useUTC ?
      value.getUTCHours() * 60 + value.getUTCMinutes() :
      value.getHours() * 60 + value.getMinutes();

    buffer.writeUInt8(0x04);
    buffer.writeUInt16LE(days);
    buffer.writeUInt16LE(minutes);
  },

  validate: function(value, collation, options): null | Date {
    if (value == null) {
      return null;
    }

    if (!(value instanceof Date)) {
      rejectTemporalDateCoercion(value);
      value = new Date(Date.parse(value));
    }

    value = value as Date;

    let year, month, date;
    if (options && options.useUTC) {
      year = value.getUTCFullYear();
      month = value.getUTCMonth();
      date = value.getUTCDate();
    } else {
      year = value.getFullYear();
      month = value.getMonth();
      date = value.getDate();
    }

    if (year < 1900 || year > 2079) {
      throw new TypeError('Out of range.');
    }

    if (year === 2079) {
      // Month is 0-indexed, i.e. Jan = 0, Dec = 11
      // See: https://learn.microsoft.com/en-us/sql/t-sql/data-types/smalldatetime-transact-sql?view=sql-server-ver16
      if (month > 5 || (month === 5 && date > 6)) {
        throw new TypeError('Out of range.');
      }
    }

    if (isNaN(value)) {
      throw new TypeError('Invalid date.');
    }

    return value;
  }
};

export default SmallDateTime;
module.exports = SmallDateTime;
