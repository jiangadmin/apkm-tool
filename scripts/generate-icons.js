'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');
const assetsDir = path.join(projectRoot, 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

const masterPng = path.join(assetsDir, 'icon.png');
const icnsPath = path.join(assetsDir, 'icon.icns');
const icoPath = path.join(assetsDir, 'icon.ico');

// 1. Render crisp 1024x1024 PNG via Swift/AppKit (macOS)
const swiftScript = `
import AppKit

let outPath = CommandLine.arguments[1]
let size = 1024
let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

let cardRect = NSRect(x: 72, y: 72, width: 880, height: 880)
let cardPath = NSBezierPath(roundedRect: cardRect, xRadius: 210, yRadius: 210)
let gradient = NSGradient(
    starting: NSColor(red: 0.10, green: 0.70, blue: 0.48, alpha: 1.0),
    ending: NSColor(red: 0.05, green: 0.40, blue: 0.56, alpha: 1.0)
)!
gradient.draw(in: cardPath, angle: -55)

NSColor.white.withAlphaComponent(0.24).setStroke()
cardPath.lineWidth = 14
cardPath.stroke()

let boxPath = NSBezierPath(roundedRect: NSRect(x: 292, y: 370, width: 440, height: 340), xRadius: 56, yRadius: 56)
NSColor.white.withAlphaComponent(0.95).setFill()
boxPath.fill()

let lidPath = NSBezierPath(roundedRect: NSRect(x: 268, y: 630, width: 488, height: 112), xRadius: 42, yRadius: 42)
NSColor.white.setFill()
lidPath.fill()

let arrowColor = NSColor(red: 0.06, green: 0.48, blue: 0.52, alpha: 1.0)
arrowColor.setFill()
NSBezierPath(roundedRect: NSRect(x: 472, y: 478, width: 80, height: 132), xRadius: 22, yRadius: 22).fill()

let arrowHead = NSBezierPath()
arrowHead.move(to: NSPoint(x: 512, y: 406))
arrowHead.line(to: NSPoint(x: 408, y: 512))
arrowHead.line(to: NSPoint(x: 616, y: 512))
arrowHead.close()
arrowHead.fill()

let pillPath = NSBezierPath(roundedRect: NSRect(x: 296, y: 170, width: 432, height: 124), xRadius: 44, yRadius: 44)
NSColor.black.withAlphaComponent(0.20).setFill()
pillPath.fill()

let attrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 80, weight: .heavy),
    .foregroundColor: NSColor.white
]
let label = "APK+" as NSString
let textSize = label.size(withAttributes: attrs)
label.draw(at: NSPoint(x: (1024 - textSize.width) / 2, y: 184), withAttributes: attrs)

NSGraphicsContext.restoreGraphicsState()
try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: outPath))
`;

const cacheDir = '/tmp/apkmtool-swift-cache';
fs.mkdirSync(cacheDir, { recursive: true });
const sdkPath = execFileSync('xcrun', ['--show-sdk-path'], { encoding: 'utf8' }).trim();
execFileSync('swift', ['-sdk', sdkPath, '-module-cache-path', cacheDir, '-', masterPng], {
  input: swiftScript,
  env: { ...process.env, CLANG_MODULE_CACHE_PATH: cacheDir },
  stdio: ['pipe', 'inherit', 'inherit'],
});

// 2. Resize variants via sips and build .icns + .ico
const tmpDir = '/tmp/apkmtool-icons-build';
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

const sizes = [16, 32, 48, 64, 128, 256, 512];
const pngBySize = { 1024: fs.readFileSync(masterPng) };
for (const px of sizes) {
  const out = path.join(tmpDir, `icon_${px}.png`);
  execFileSync('sips', ['-z', String(px), String(px), masterPng, '--out', out], { stdio: 'ignore' });
  pngBySize[px] = fs.readFileSync(out);
}

// Write macOS .icns
const icnsMap = [
  ['icp4', 16],
  ['ic11', 32],
  ['icp5', 32],
  ['ic12', 64],
  ['ic07', 128],
  ['ic13', 256],
  ['ic08', 256],
  ['ic14', 512],
  ['ic09', 512],
  ['ic10', 1024],
];
const icnsChunks = icnsMap.map(([type, px]) => {
  const data = pngBySize[px];
  const hdr = Buffer.alloc(8);
  hdr.write(type, 0, 4, 'ascii');
  hdr.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([hdr, data]);
});
const icnsBody = Buffer.concat(icnsChunks);
const icnsHeader = Buffer.alloc(8);
icnsHeader.write('icns', 0, 4, 'ascii');
icnsHeader.writeUInt32BE(icnsBody.length + 8, 4);
fs.writeFileSync(icnsPath, Buffer.concat([icnsHeader, icnsBody]));

// Write Windows .ico (PNG-encoded images for 16, 32, 48, 64, 128, 256)
const icoSizes = [16, 32, 48, 64, 128, 256];
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type=icon
icoHeader.writeUInt16LE(icoSizes.length, 4);

const dirEntries = [];
const imageBuffers = [];
let dataOffset = 6 + icoSizes.length * 16;

for (const px of icoSizes) {
  const data = pngBySize[px];
  const entry = Buffer.alloc(16);
  entry[0] = px >= 256 ? 0 : px;
  entry[1] = px >= 256 ? 0 : px;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(data.length, 8);
  entry.writeUInt32LE(dataOffset, 12);
  dirEntries.push(entry);
  imageBuffers.push(data);
  dataOffset += data.length;
}
fs.writeFileSync(icoPath, Buffer.concat([icoHeader, ...dirEntries, ...imageBuffers]));
fs.rmSync(tmpDir, { recursive: true, force: true });

console.log('Generated icons:', masterPng, icnsPath, icoPath);
