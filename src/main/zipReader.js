'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/**
 * Lightweight, zero-dependency ZIP reader supporting random-access entry reads
 * (from file path OR in-memory Buffer), Deflate/Stored methods, and ZIP64.
 */
class ZipArchive {
  constructor(source) {
    if (Buffer.isBuffer(source)) {
      this.buffer = source;
      this.fd = null;
      this.size = source.length;
    } else if (typeof source === 'string') {
      this.buffer = null;
      this.fd = fs.openSync(source, 'r');
      this.size = fs.fstatSync(this.fd).size;
    } else {
      throw new Error('ZipArchive requires a file path or Buffer');
    }

    this.entries = new Map();
    this.entryList = [];
    this._parseCentralDirectory();
  }

  _readSlice(offset, length) {
    if (length <= 0) return Buffer.alloc(0);
    if (this.buffer) {
      return this.buffer.subarray(offset, offset + length);
    }
    const buf = Buffer.allocUnsafe(length);
    let total = 0;
    while (total < length) {
      const n = fs.readSync(this.fd, buf, total, length - total, offset + total);
      if (n <= 0) break;
      total += n;
    }
    return total === length ? buf : buf.subarray(0, total);
  }

  _parseCentralDirectory() {
    const searchLen = Math.min(this.size, 65557);
    const tailOffset = this.size - searchLen;
    const tail = this._readSlice(tailOffset, searchLen);

    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        const commentLen = tail.readUInt16LE(i + 20);
        if (i + 22 + commentLen <= tail.length) {
          eocdPos = i;
          break;
        }
      }
    }
    if (eocdPos < 0) {
      throw new Error('无效的压缩包格式（未找到 ZIP 目录尾）');
    }

    let cdSize = tail.readUInt32LE(eocdPos + 12);
    let cdOffset = tail.readUInt32LE(eocdPos + 16);

    // Handle ZIP64 EOCD locator if needed
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      const locatorPos = eocdPos - 20;
      if (locatorPos >= 0 && tail.readUInt32LE(locatorPos) === 0x07064b50) {
        const zip64EocdOffset = Number(tail.readBigUInt64LE(locatorPos + 8));
        const zip64Eocd = this._readSlice(zip64EocdOffset, 56);
        if (zip64Eocd.length >= 56 && zip64Eocd.readUInt32LE(0) === 0x06064b50) {
          cdSize = Number(zip64Eocd.readBigUInt64LE(40));
          cdOffset = Number(zip64Eocd.readBigUInt64LE(48));
        }
      }
    }

    const cdBuf = this._readSlice(cdOffset, cdSize);
    let pos = 0;
    while (pos + 46 <= cdBuf.length) {
      if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break;
      const flags = cdBuf.readUInt16LE(pos + 8);
      const method = cdBuf.readUInt16LE(pos + 10);
      let compressedSize = cdBuf.readUInt32LE(pos + 20);
      let uncompressedSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

      const nameBuf = cdBuf.subarray(pos + 46, pos + 46 + nameLen);
      const name = (flags & 0x800) ? nameBuf.toString('utf8') : nameBuf.toString('utf8');

      // Parse ZIP64 extra field if any size/offset is 0xFFFFFFFF
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
        const extra = cdBuf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
        let ep = 0;
        while (ep + 4 <= extra.length) {
          const headerId = extra.readUInt16LE(ep);
          const dataSize = extra.readUInt16LE(ep + 2);
          if (headerId === 0x0001) {
            let fp = ep + 4;
            if (uncompressedSize === 0xffffffff && fp + 8 <= ep + 4 + dataSize) {
              uncompressedSize = Number(extra.readBigUInt64LE(fp));
              fp += 8;
            }
            if (compressedSize === 0xffffffff && fp + 8 <= ep + 4 + dataSize) {
              compressedSize = Number(extra.readBigUInt64LE(fp));
              fp += 8;
            }
            if (localHeaderOffset === 0xffffffff && fp + 8 <= ep + 4 + dataSize) {
              localHeaderOffset = Number(extra.readBigUInt64LE(fp));
            }
            break;
          }
          ep += 4 + dataSize;
        }
      }

      const entry = {
        name,
        method,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
        isDirectory: name.endsWith('/'),
      };
      this.entries.set(name, entry);
      this.entryList.push(entry);

      pos += 46 + nameLen + extraLen + commentLen;
    }
  }

  has(name) {
    return this.entries.has(name);
  }

  getEntry(name) {
    return this.entries.get(name) || null;
  }

  listEntries() {
    return this.entryList;
  }

  readEntry(nameOrEntry) {
    const entry = typeof nameOrEntry === 'string' ? this.entries.get(nameOrEntry) : nameOrEntry;
    if (!entry) return null;

    const lfh = this._readSlice(entry.localHeaderOffset, 30);
    if (lfh.length < 30 || lfh.readUInt32LE(0) !== 0x04034b50) {
      throw new Error(`无法读取 ZIP 条目头：${entry.name}`);
    }
    const nameLen = lfh.readUInt16LE(26);
    const extraLen = lfh.readUInt16LE(28);
    const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;
    const raw = this._readSlice(dataOffset, entry.compressedSize);

    if (entry.method === 0) {
      return Buffer.from(raw);
    }
    if (entry.method === 8) {
      return zlib.inflateRawSync(raw);
    }
    throw new Error(`不支持的 ZIP 压缩方式 (${entry.method})：${entry.name}`);
  }

  extractEntryTo(nameOrEntry, destPath) {
    const entry = typeof nameOrEntry === 'string' ? this.entries.get(nameOrEntry) : nameOrEntry;
    if (!entry || entry.isDirectory) return false;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const data = this.readEntry(entry);
    fs.writeFileSync(destPath, data);
    return true;
  }

  close() {
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch (_) {}
      this.fd = null;
    }
  }
}

module.exports = { ZipArchive };
