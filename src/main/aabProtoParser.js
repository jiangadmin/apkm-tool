'use strict';

/**
 * Pure-JS Protobuf parser for Android App Bundle (.aab):
 * - base/manifest/AndroidManifest.xml (aapt.pb.XmlNode)
 * - base/resources.pb (aapt.pb.ResourceTable)
 * Allows instant, zero-dependency AAB analysis on macOS and Windows without bundletool/Java.
 */

function readVarint(buf, pos) {
  let result = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return { value: result, pos };
}

function skipField(buf, pos, wireType) {
  if (wireType === 0) return readVarint(buf, pos).pos;
  if (wireType === 1) return pos + 8;
  if (wireType === 2) {
    const len = readVarint(buf, pos);
    return len.pos + Number(len.value);
  }
  if (wireType === 5) return pos + 4;
  throw new Error(`Unsupported protobuf wireType ${wireType}`);
}

function iterateFields(buf, start, end, onField) {
  let pos = start;
  while (pos < end) {
    const tag = readVarint(buf, pos);
    pos = tag.pos;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (wireType === 0) {
      const v = readVarint(buf, pos);
      pos = v.pos;
      onField(fieldNumber, wireType, v.value, null);
    } else if (wireType === 2) {
      const len = readVarint(buf, pos);
      const dataStart = len.pos;
      const dataEnd = Math.min(dataStart + Number(len.value), end);
      pos = dataEnd;
      onField(fieldNumber, wireType, null, buf.subarray(dataStart, dataEnd));
    } else if (wireType === 5) {
      const v = buf.readUInt32LE(pos);
      pos += 4;
      onField(fieldNumber, wireType, BigInt(v), null);
    } else if (wireType === 1) {
      const v = buf.readBigUInt64LE(pos);
      pos += 8;
      onField(fieldNumber, wireType, v, null);
    } else {
      pos = skipField(buf, pos, wireType);
    }
  }
}

// aapt.pb.Item: ref=1 (Reference), str=2 (String), raw_str=3, styled_str=4, file=5 (FileReference), id=6, prim=7 (Primitive)
function parsePbItem(buf) {
  let result = null;
  iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
    if (field === 1 && bytes) {
      // Reference: id=2 (uint32), name=3 (string)
      let refId = 0;
      let refName = '';
      iterateFields(bytes, 0, bytes.length, (rf, rw, rv, rb) => {
        if (rf === 2 && rv != null) refId = Number(rv);
        if (rf === 3 && rb) refName = rb.toString('utf8');
      });
      result = { kind: 'ref', resId: refId, name: refName };
    } else if ((field === 2 || field === 3) && bytes) {
      // String / RawString: value=1 (string)
      let str = '';
      iterateFields(bytes, 0, bytes.length, (sf, sw, sv, sb) => {
        if (sf === 1 && sb) str = sb.toString('utf8');
      });
      result = { kind: 'str', value: str };
    } else if (field === 4 && bytes) {
      // StyledString: value=1 (string)
      let str = '';
      iterateFields(bytes, 0, bytes.length, (sf, sw, sv, sb) => {
        if (sf === 1 && sb) str = sb.toString('utf8');
      });
      result = { kind: 'str', value: str };
    } else if (field === 5 && bytes) {
      // FileReference: path=1 (string)
      let filePath = '';
      iterateFields(bytes, 0, bytes.length, (ff, fw, fv, fb) => {
        if (ff === 1 && fb) filePath = fb.toString('utf8');
      });
      result = { kind: 'file', path: filePath };
    } else if (field === 7 && bytes) {
      // Primitive: int_decimal_value=6 (int32), int_hexadecimal_value=7 (uint32), boolean_value=8 (bool)
      iterateFields(bytes, 0, bytes.length, (pf, pw, pv) => {
        if (pf === 6 && pv != null) result = { kind: 'int', value: Number(BigInt.asIntN(32, pv)) };
        else if (pf === 7 && pv != null) result = { kind: 'int', value: Number(pv) };
        else if (pf === 8 && pv != null) result = { kind: 'bool', value: pv !== 0n };
      });
    }
  });
  return result;
}

// aapt.pb.XmlAttribute: namespace_uri=1, name=2, value=3, resource_id=5, compiled_item=6
function parsePbXmlAttribute(buf) {
  let name = '';
  let strValue = '';
  let hasStrValue = false;
  let resourceId = 0;
  let compiledItem = null;

  iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
    if (field === 2 && bytes) name = bytes.toString('utf8');
    else if (field === 3 && bytes) { strValue = bytes.toString('utf8'); hasStrValue = true; }
    else if (field === 5 && val != null) resourceId = Number(val);
    else if (field === 6 && bytes) compiledItem = parsePbItem(bytes);
  });

  let value = hasStrValue ? strValue : null;
  if (compiledItem) {
    if (compiledItem.kind === 'ref') {
      value = { resId: compiledItem.resId, refName: compiledItem.name };
    } else if (compiledItem.kind === 'int' || compiledItem.kind === 'bool' || compiledItem.kind === 'str') {
      value = compiledItem.value;
    } else if (compiledItem.kind === 'file') {
      value = compiledItem.path;
    }
  }
  return { name, resourceId, value, compiledItem };
}

// aapt.pb.XmlElement: namespace_declaration=1, namespace_uri=2, name=3, attribute=4, child=5 (XmlNode)
function parsePbXmlElement(buf) {
  const node = { tag: '', attrs: {}, children: [] };
  iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
    if (field === 3 && bytes) {
      node.tag = bytes.toString('utf8');
    } else if (field === 4 && bytes) {
      const attr = parsePbXmlAttribute(bytes);
      if (attr.name) {
        node.attrs[attr.name] = attr.value;
      }
    } else if (field === 5 && bytes) {
      const child = parsePbXmlNode(bytes);
      if (child) node.children.push(child);
    }
  });
  return node;
}

// aapt.pb.XmlNode: element=1 (XmlElement), text=2 (string)
function parsePbXmlNode(buf) {
  let elem = null;
  iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
    if (field === 1 && bytes) {
      elem = parsePbXmlElement(bytes);
    }
  });
  return elem;
}

// aapt.pb.Configuration: locale=3 (string), density=18 (uint32), sdk_version=19 (uint32)
function parsePbConfig(buf) {
  let locale = '';
  let density = 0;
  let sdkVersion = 0;
  iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
    if (field === 3 && bytes) locale = bytes.toString('utf8');
    else if (field === 18 && val != null) density = Number(val);
    else if (field === 19 && val != null) sdkVersion = Number(val);
  });
  return { locale, density, sdkVersion };
}

/**
 * Parses base/resources.pb (aapt.pb.ResourceTable) into lookup maps by resource ID AND "type/name".
 */
class AabResourceTable {
  constructor(buf) {
    this.byId = new Map();
    this.byName = new Map();
    if (Buffer.isBuffer(buf) && buf.length > 0) {
      this._parse(buf);
    }
  }

  _parse(buf) {
    // ResourceTable: package=2 (Package)
    iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
      if (field === 2 && bytes) {
        this._parsePackage(bytes);
      }
    });
  }

  _parsePackage(buf) {
    // Package: package_id=1 (PackageId { id=1 }), package_name=2, type=3 (Type)
    let pkgId = 0x7f;
    const typeChunks = [];
    iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
      if (field === 1 && bytes) {
        iterateFields(bytes, 0, bytes.length, (pf, pw, pv) => {
          if (pf === 1 && pv != null) pkgId = Number(pv);
        });
      } else if (field === 3 && bytes) {
        typeChunks.push(bytes);
      }
    });

    for (const tb of typeChunks) {
      this._parseType(pkgId, tb);
    }
  }

  _parseType(pkgId, buf) {
    // Type: type_id=1 (TypeId { id=1 }), name=2 (string), entry=3 (Entry)
    let typeId = 0;
    let typeName = '';
    const entryChunks = [];
    iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
      if (field === 1 && bytes) {
        iterateFields(bytes, 0, bytes.length, (tf, tw, tv) => {
          if (tf === 1 && tv != null) typeId = Number(tv);
        });
      } else if (field === 2 && bytes) {
        typeName = bytes.toString('utf8');
      } else if (field === 3 && bytes) {
        entryChunks.push(bytes);
      }
    });

    // Only keep resource types we actually need (string, mipmap, drawable) for maximum speed!
    if (typeName !== 'string' && typeName !== 'mipmap' && typeName !== 'drawable') {
      return;
    }

    for (const eb of entryChunks) {
      this._parseEntry(pkgId, typeId, typeName, eb);
    }
  }

  _parseEntry(pkgId, typeId, typeName, buf) {
    // Entry: entry_id=1 (EntryId { id=1 }), name=2 (string), config_value=6 (ConfigValue)
    let entryId = 0;
    let entryName = '';
    const configValues = [];

    iterateFields(buf, 0, buf.length, (field, wire, val, bytes) => {
      if (field === 1 && bytes) {
        iterateFields(bytes, 0, bytes.length, (ef, ew, ev) => {
          if (ef === 1 && ev != null) entryId = Number(ev);
        });
      } else if (field === 2 && bytes) {
        entryName = bytes.toString('utf8');
      } else if (field === 6 && bytes) {
        // ConfigValue: config=1 (Configuration), value=2 (Value { item=4 })
        let config = { locale: '', density: 0, sdkVersion: 0 };
        let item = null;
        iterateFields(bytes, 0, bytes.length, (cf, cw, cv, cb) => {
          if (cf === 1 && cb) config = parsePbConfig(cb);
          else if (cf === 2 && cb) {
            iterateFields(cb, 0, cb.length, (vf, vw, vv, vb) => {
              if (vf === 4 && vb) item = parsePbItem(vb);
            });
          }
        });
        if (item) {
          configValues.push({ config, item });
        }
      }
    });

    if (configValues.length === 0) return;

    const resId = ((pkgId & 0xff) << 24) | ((typeId & 0xff) << 16) | (entryId & 0xffff);
    const fullName = `${typeName}/${entryName}`;
    this.byId.set(resId, configValues);
    this.byName.set(fullName, configValues);
  }

  _lookup(ref) {
    if (!ref) return null;
    if (typeof ref === 'number') return this.byId.get(ref) || null;
    if (typeof ref === 'object') {
      if (ref.resId && this.byId.has(ref.resId)) return this.byId.get(ref.resId);
      if (ref.refName) {
        const clean = ref.refName.replace(/^@/, '');
        if (this.byName.has(clean)) return this.byName.get(clean);
      }
    }
    if (typeof ref === 'string') {
      const clean = ref.replace(/^@/, '');
      if (this.byName.has(clean)) return this.byName.get(clean);
    }
    return null;
  }

  resolveString(ref, depth = 0) {
    if (depth > 6) return null;
    const list = this._lookup(ref);
    if (!list || list.length === 0) return null;

    const scored = list.map((entry) => {
      const loc = (entry.config.locale || '').toLowerCase();
      let score = 10;
      if (loc === 'zh-cn' || loc === 'zh-hans-cn' || loc === 'b+zh+hans+cn') score = 100;
      else if (loc === 'zh' || loc === 'zh-hans') score = 90;
      else if (loc.startsWith('zh')) score = 80;
      else if (!loc) score = 70;
      else if (loc.startsWith('en')) score = 50;
      return { score, entry };
    }).sort((a, b) => b.score - a.score);

    for (const { entry } of scored) {
      if (entry.item.kind === 'str' && entry.item.value) {
        return entry.item.value;
      }
      if (entry.item.kind === 'ref') {
        const resolved = this.resolveString({ resId: entry.item.resId, refName: entry.item.name }, depth + 1);
        if (resolved) return resolved;
      }
    }
    return null;
  }

  resolveFilePaths(ref, depth = 0) {
    if (depth > 6) return [];
    const list = this._lookup(ref);
    if (!list || list.length === 0) return [];

    const results = [];
    for (const entry of list) {
      if (entry.item.kind === 'file' && entry.item.path) {
        results.push({
          path: entry.item.path,
          density: entry.config.density || 0,
          sdkVersion: entry.config.sdkVersion || 0,
        });
      } else if (entry.item.kind === 'ref') {
        results.push(...this.resolveFilePaths({ resId: entry.item.resId, refName: entry.item.name }, depth + 1));
      }
    }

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

module.exports = { parsePbXmlNode, AabResourceTable };
