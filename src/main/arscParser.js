'use strict';

const { parseStringPool } = require('./axmlParser');

/**
 * Pure-JS Android resources.arsc parser.
 * Resolves localized strings (preferring zh-CN / zh -> default) and density-aware
 * file resource paths (e.g. mipmap/drawable icons) without needing aapt2.
 */

const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_TYPE = 0x0002;
const RES_TABLE_PACKAGE_TYPE = 0x0200;
const RES_TABLE_TYPE_TYPE = 0x0201;

const FLAG_COMPLEX = 0x0001;
const FLAG_COMPACT = 0x0008;

const TYPE_FLAG_SPARSE = 0x01;
const TYPE_FLAG_OFFSET16 = 0x02;

const VAL_REFERENCE = 0x01;
const VAL_STRING = 0x03;

function decodeLangOrCountry(b0, b1, isRegion) {
  if (b0 === 0 && b1 === 0) return '';
  if ((b0 & 0x80) === 0) {
    return String.fromCharCode(b0, b1).replace(/\0/g, '');
  }
  // 3-letter ISO-639-2 packed format
  const base = isRegion ? 0x30 : 0x61; // '0' or 'a'
  const c0 = base + (b1 & 0x1f);
  const c1 = base + (((b1 & 0xe0) >> 5) | ((b0 & 0x03) << 3));
  const c2 = base + ((b0 & 0x7c) >> 2);
  return String.fromCharCode(c0, c1, c2);
}

function parseConfig(buf, offset) {
  const size = buf.readUInt32LE(offset);
  const language = size >= 12 ? decodeLangOrCountry(buf[offset + 8], buf[offset + 9], false) : '';
  const country = size >= 12 ? decodeLangOrCountry(buf[offset + 10], buf[offset + 11], true) : '';
  const density = size >= 18 ? buf.readUInt16LE(offset + 16) : 0;
  const sdkVersion = size >= 32 ? buf.readUInt16LE(offset + 30) : 0;
  return { size, language, country, density, sdkVersion };
}

class ResourceTable {
  constructor(buf) {
    this.strings = [];
    this.entries = new Map(); // resId -> Array<{ config, type, data, strValue }>
    if (Buffer.isBuffer(buf) && buf.length >= 12) {
      this._parse(buf);
    }
  }

  _parse(buf) {
    const chunkType = buf.readUInt16LE(0);
    if (chunkType !== RES_TABLE_TYPE) return;
    const headerSize = buf.readUInt16LE(2);
    const totalSize = Math.min(buf.readUInt32LE(4), buf.length);
    let pos = headerSize;

    while (pos + 8 <= totalSize) {
      const cType = buf.readUInt16LE(pos);
      const cHeader = buf.readUInt16LE(pos + 2);
      const cSize = buf.readUInt32LE(pos + 4);
      if (cSize < 8 || pos + cSize > totalSize) break;

      if (cType === RES_STRING_POOL_TYPE) {
        this.strings = parseStringPool(buf, pos, cSize);
      } else if (cType === RES_TABLE_PACKAGE_TYPE) {
        this._parsePackage(buf, pos, cHeader, cSize);
      }
      pos += cSize;
    }
  }

  _parsePackage(buf, pkgStart, pkgHeaderSize, pkgSize) {
    const pkgId = buf.readUInt32LE(pkgStart + 8);
    const pkgEnd = pkgStart + pkgSize;
    let pos = pkgStart + pkgHeaderSize;

    while (pos + 8 <= pkgEnd) {
      const cType = buf.readUInt16LE(pos);
      const cHeader = buf.readUInt16LE(pos + 2);
      const cSize = buf.readUInt32LE(pos + 4);
      if (cSize < 8 || pos + cSize > pkgEnd) break;

      if (cType === RES_TABLE_TYPE_TYPE) {
        this._parseTypeChunk(buf, pkgId, pos, cHeader, cSize);
      }
      pos += cSize;
    }
  }

  _parseTypeChunk(buf, pkgId, start, headerSize, chunkSize) {
    const typeId = buf[start + 8];
    const flags = buf[start + 9];
    const entryCount = buf.readUInt32LE(start + 12);
    const entriesStart = buf.readUInt32LE(start + 16);
    const config = parseConfig(buf, start + 20);

    const offsetsBase = start + headerSize;
    const dataBase = start + entriesStart;
    const chunkEnd = start + chunkSize;

    const isSparse = (flags & TYPE_FLAG_SPARSE) !== 0;
    const isOffset16 = (flags & TYPE_FLAG_OFFSET16) !== 0;

    for (let i = 0; i < entryCount; i++) {
      let entryId = i;
      let relOffset = 0xffffffff;

      if (isSparse) {
        const sp = offsetsBase + i * 4;
        if (sp + 4 > chunkEnd) break;
        entryId = buf.readUInt16LE(sp);
        const off16 = buf.readUInt16LE(sp + 2);
        relOffset = off16 === 0xffff ? 0xffffffff : off16 * 4;
      } else if (isOffset16) {
        const sp = offsetsBase + i * 2;
        if (sp + 2 > chunkEnd) break;
        const off16 = buf.readUInt16LE(sp);
        relOffset = off16 === 0xffff ? 0xffffffff : off16 * 4;
      } else {
        const sp = offsetsBase + i * 4;
        if (sp + 4 > chunkEnd) break;
        relOffset = buf.readUInt32LE(sp);
      }

      if (relOffset === 0xffffffff) continue;
      const ep = dataBase + relOffset;
      if (ep + 8 > chunkEnd) continue;

      const entrySizeOrKey = buf.readUInt16LE(ep);
      const entryFlags = buf.readUInt16LE(ep + 2);

      let valType = 0;
      let valData = 0;

      if (entryFlags & FLAG_COMPACT) {
        // Compact ResTable_entry: 8 bytes total -> [key:u16, flags:u16 (high byte = dataType), data:u32]
        valType = (entryFlags >> 8) & 0xff;
        valData = buf.readUInt32LE(ep + 4);
      } else {
        if (entryFlags & FLAG_COMPLEX) continue; // Map/bag entry (styles/arrays), skip
        const vp = ep + entrySizeOrKey;
        if (vp + 8 > chunkEnd) continue;
        valType = buf[vp + 3];
        valData = buf.readUInt32LE(vp + 4);
      }

      if (valType !== VAL_STRING && valType !== VAL_REFERENCE) continue;

      const resId = ((pkgId & 0xff) << 24) | ((typeId & 0xff) << 16) | (entryId & 0xffff);
      const strValue = (valType === VAL_STRING && valData < this.strings.length)
        ? this.strings[valData]
        : null;

      let list = this.entries.get(resId);
      if (!list) {
        list = [];
        this.entries.set(resId, list);
      }
      list.push({ config, type: valType, data: valData, strValue });
    }
  }

  /**
   * Resolve a localized string resource ID, preferring zh-CN -> zh -> default -> any.
   */
  resolveString(resId, depth = 0) {
    if (depth > 6) return null;
    const list = this.entries.get(resId);
    if (!list || list.length === 0) return null;

    const scored = list.map((item) => {
      const lang = (item.config.language || '').toLowerCase();
      const country = (item.config.country || '').toUpperCase();
      let score = 10;
      if (lang === 'zh' && country === 'CN') score = 100;
      else if (lang === 'zh' && (!country || country === 'SG')) score = 90;
      else if (lang === 'zh') score = 80;
      else if (!lang && !country) score = 70; // default
      else if (lang === 'en') score = 50;
      return { score, item };
    }).sort((a, b) => b.score - a.score);

    for (const { item } of scored) {
      if (item.type === VAL_STRING && item.strValue) {
        return item.strValue;
      }
      if (item.type === VAL_REFERENCE && item.data && item.data !== resId) {
        const resolved = this.resolveString(item.data, depth + 1);
        if (resolved) return resolved;
      }
    }
    return null;
  }

  /**
   * Return all file paths associated with a resource ID (following references),
   * sorted with raster images (highest DPI first) before XML files.
   */
  resolveFilePaths(resId, depth = 0) {
    if (depth > 6) return [];
    const list = this.entries.get(resId);
    if (!list || list.length === 0) return [];

    const results = [];
    for (const item of list) {
      if (item.type === VAL_STRING && item.strValue) {
        results.push({
          path: item.strValue,
          density: item.config.density || 0,
          sdkVersion: item.config.sdkVersion || 0,
        });
      } else if (item.type === VAL_REFERENCE && item.data && item.data !== resId) {
        results.push(...this.resolveFilePaths(item.data, depth + 1));
      }
    }

    // Sort: raster images (higher density first; ignore 65534=anydpi) before XML
    const isRaster = (p) => /\.(png|webp|jpe?g)$/i.test(p);
    return results.sort((a, b) => {
      const ra = isRaster(a.path) ? 1 : 0;
      const rb = isRaster(b.path) ? 1 : 0;
      if (ra !== rb) return rb - ra;
      const da = a.density === 65534 || a.density === 65535 ? 0 : a.density;
      const db = b.density === 65534 || b.density === 65535 ? 0 : b.density;
      return db - da;
    });
  }
}

module.exports = { ResourceTable };
