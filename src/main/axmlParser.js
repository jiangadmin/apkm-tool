'use strict';

/**
 * Pure-JS Android Binary XML (AXML) parser.
 * Parses AndroidManifest.xml and compiled resource XMLs (e.g. adaptive-icon) without aapt2.
 */

const CHUNK_AXML_FILE = 0x0003;
const CHUNK_STRING_POOL = 0x0001;
const CHUNK_RESOURCE_IDS = 0x0180;
const CHUNK_START_ELEMENT = 0x0102;
const CHUNK_END_ELEMENT = 0x0103;

const TYPE_NULL = 0x00;
const TYPE_REFERENCE = 0x01;
const TYPE_ATTRIBUTE = 0x02;
const TYPE_STRING = 0x03;
const TYPE_FLOAT = 0x04;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;

function readUtf8Length(buf, offset) {
  let len = buf[offset];
  offset += 1;
  if (len & 0x80) {
    len = ((len & 0x7f) << 8) | buf[offset];
    offset += 1;
  }
  return { len, offset };
}

function readUtf16Length(buf, offset) {
  let len = buf.readUInt16LE(offset);
  offset += 2;
  if (len & 0x8000) {
    len = ((len & 0x7fff) << 16) | buf.readUInt16LE(offset);
    offset += 2;
  }
  return { len, offset };
}

function parseStringPool(buf, chunkStart, chunkSize) {
  const stringCount = buf.readUInt32LE(chunkStart + 8);
  const flags = buf.readUInt32LE(chunkStart + 16);
  const stringsStart = buf.readUInt32LE(chunkStart + 20);
  const isUtf8 = (flags & (1 << 8)) !== 0;

  const offsetsBase = chunkStart + 28;
  const dataBase = chunkStart + stringsStart;
  const strings = new Array(stringCount);

  for (let i = 0; i < stringCount; i++) {
    const strOffset = buf.readUInt32LE(offsetsBase + i * 4);
    let p = dataBase + strOffset;
    if (p >= chunkStart + chunkSize) {
      strings[i] = '';
      continue;
    }

    if (isUtf8) {
      const charLenInfo = readUtf8Length(buf, p);
      const byteLenInfo = readUtf8Length(buf, charLenInfo.offset);
      p = byteLenInfo.offset;
      const end = Math.min(p + byteLenInfo.len, chunkStart + chunkSize);
      strings[i] = buf.subarray(p, end).toString('utf8');
    } else {
      const charLenInfo = readUtf16Length(buf, p);
      p = charLenInfo.offset;
      const byteLen = charLenInfo.len * 2;
      const end = Math.min(p + byteLen, chunkStart + chunkSize);
      strings[i] = buf.subarray(p, end).toString('utf16le');
    }
  }
  return strings;
}

function parseAxml(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    throw new Error('无效的二进制 XML 数据');
  }
  const fileType = buf.readUInt16LE(0);
  if (fileType !== CHUNK_AXML_FILE) {
    throw new Error(`不是有效的 Android AXML 文件 (magic=0x${fileType.toString(16)})`);
  }
  const headerSize = buf.readUInt16LE(2);
  let pos = headerSize;

  let strings = [];
  let resourceIds = [];
  let root = null;
  const stack = [];

  while (pos + 8 <= buf.length) {
    const chunkType = buf.readUInt16LE(pos);
    const chunkHeaderSize = buf.readUInt16LE(pos + 2);
    const chunkSize = buf.readUInt32LE(pos + 4);
    if (chunkSize < 8 || pos + chunkSize > buf.length) break;

    if (chunkType === CHUNK_STRING_POOL) {
      strings = parseStringPool(buf, pos, chunkSize);
    } else if (chunkType === CHUNK_RESOURCE_IDS) {
      const count = Math.floor((chunkSize - chunkHeaderSize) / 4);
      resourceIds = new Array(count);
      for (let i = 0; i < count; i++) {
        resourceIds[i] = buf.readUInt32LE(pos + chunkHeaderSize + i * 4);
      }
    } else if (chunkType === CHUNK_START_ELEMENT) {
      const nameIdx = buf.readInt32LE(pos + 20);
      const attrStart = buf.readUInt16LE(pos + 24);
      const attrSize = buf.readUInt16LE(pos + 26);
      const attrCount = buf.readUInt16LE(pos + 28);

      const tagName = (nameIdx >= 0 && nameIdx < strings.length) ? strings[nameIdx] : '';
      const node = {
        tag: tagName,
        attrs: {},
        rawAttrs: [],
        children: [],
      };

      const attrBase = pos + chunkHeaderSize + attrStart;
      for (let i = 0; i < attrCount; i++) {
        const ap = attrBase + i * attrSize;
        if (ap + 20 > pos + chunkSize) break;
        const attrNameIdx = buf.readInt32LE(ap + 4);
        const rawValueIdx = buf.readInt32LE(ap + 8);
        const valueType = buf[ap + 15];
        const valueData = buf.readUInt32LE(ap + 16);

        let attrName = (attrNameIdx >= 0 && attrNameIdx < strings.length) ? strings[attrNameIdx] : '';
        const attrResId = (attrNameIdx >= 0 && attrNameIdx < resourceIds.length) ? resourceIds[attrNameIdx] : 0;

        // Fallback names for well-known Android manifest resource IDs if obfuscated/empty
        if (!attrName && attrResId) {
          const KNOWN_ATTR_IDS = {
            0x01010001: 'label',
            0x01010002: 'icon',
            0x01010003: 'name',
            0x0101020c: 'minSdkVersion',
            0x0101021b: 'versionCode',
            0x0101021c: 'versionName',
            0x01010270: 'targetSdkVersion',
            0x01010271: 'maxSdkVersion',
            0x0101052c: 'roundIcon',
            0x01010572: 'compileSdkVersion',
            0x01010199: 'drawable',
          };
          attrName = KNOWN_ATTR_IDS[attrResId] || `attr_0x${attrResId.toString(16)}`;
        }

        let value = null;
        let typed = { type: valueType, data: valueData };

        if (valueType === TYPE_STRING) {
          value = (valueData < strings.length) ? strings[valueData] : '';
        } else if (valueType === TYPE_REFERENCE) {
          value = { resId: valueData };
        } else if (valueType === TYPE_ATTRIBUTE) {
          value = { attrRef: valueData };
        } else if (valueType === TYPE_INT_DEC) {
          value = buf.readInt32LE(ap + 16);
        } else if (valueType === TYPE_INT_HEX) {
          value = valueData;
        } else if (valueType === TYPE_INT_BOOLEAN) {
          value = valueData !== 0;
        } else if (valueType === TYPE_FLOAT) {
          value = buf.readFloatLE(ap + 16);
        } else if (valueType === TYPE_NULL) {
          value = null;
        } else if (rawValueIdx >= 0 && rawValueIdx < strings.length) {
          value = strings[rawValueIdx];
        } else {
          value = valueData;
        }

        if (attrName) {
          node.attrs[attrName] = value;
        }
        node.rawAttrs.push({ name: attrName, resId: attrResId, value, typed });
      }

      if (stack.length > 0) {
        stack[stack.length - 1].children.push(node);
      } else {
        root = node;
      }
      stack.push(node);
    } else if (chunkType === CHUNK_END_ELEMENT) {
      stack.pop();
    }

    pos += chunkSize;
  }

  return root;
}

module.exports = { parseAxml, parseStringPool };
