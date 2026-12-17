'use strict';

const API_MAP = {
  1: 'Android 1.0',
  2: 'Android 1.1',
  3: 'Android 1.5',
  4: 'Android 1.6',
  5: 'Android 2.0',
  6: 'Android 2.0.1',
  7: 'Android 2.1',
  8: 'Android 2.2',
  9: 'Android 2.3',
  10: 'Android 2.3.3',
  11: 'Android 3.0',
  12: 'Android 3.1',
  13: 'Android 3.2',
  14: 'Android 4.0',
  15: 'Android 4.0.3',
  16: 'Android 4.1',
  17: 'Android 4.2',
  18: 'Android 4.3',
  19: 'Android 4.4',
  20: 'Android 4.4W',
  21: 'Android 5.0',
  22: 'Android 5.1',
  23: 'Android 6.0',
  24: 'Android 7.0',
  25: 'Android 7.1',
  26: 'Android 8.0',
  27: 'Android 8.1',
  28: 'Android 9',
  29: 'Android 10',
  30: 'Android 11',
  31: 'Android 12',
  32: 'Android 12L',
  33: 'Android 13',
  34: 'Android 14',
  35: 'Android 15',
  36: 'Android 16',
  37: 'Android 17',
};

function versionName(apiLevel) {
  if (apiLevel == null || Number.isNaN(Number(apiLevel))) return '未知';
  const n = Number(apiLevel);
  return API_MAP[n] || `Android (API ${n})`;
}

function describe(apiLevel) {
  if (apiLevel == null || Number.isNaN(Number(apiLevel))) return '未知';
  const n = Number(apiLevel);
  return API_MAP[n] ? `${API_MAP[n]} (API ${n})` : `API ${n}`;
}

module.exports = { versionName, describe };
