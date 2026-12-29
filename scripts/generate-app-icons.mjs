import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const renderedIcon = resolve(root, 'ios icons/music.icon/icon/Default/icon-1024.png')
const output = resolve(root, 'src-tauri/icons')
const webOutput = resolve(root, 'static/icons')

// Use Apple's already-rendered icon export as the source of truth. Inset the
// complete artwork on a transparent canvas so the macOS dock icon has breathing
// room instead of filling the entire icon well.
const sourcePng = await readFile(renderedIcon)
const sourceData = `data:image/png;base64,${sourcePng.toString('base64')}`
const inset = 150
const artworkSize = 1024 - inset * 2
const artwork = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><image href="${sourceData}" x="${inset}" y="${inset}" width="${artworkSize}" height="${artworkSize}"/></svg>`

await mkdir(webOutput, { recursive: true })
await mkdir(output, { recursive: true })

const sizes = [16, 32, 48, 64, 128, 180, 192, 256, 512, 1024]
const pngs = new Map()

for (const size of sizes) {
	const png = new Resvg(artwork, {
		fitTo: { mode: 'width', value: size },
	})
		.render()
		.asPng()
	pngs.set(size, png)

	if ([32, 128, 256, 512, 1024].includes(size)) {
		await writeFile(resolve(output, `icon-${size}.png`), png)
	}
}

await writeFile(resolve(webOutput, 'adi-music.svg'), artwork)
await writeFile(resolve(webOutput, 'adi-music-180.png'), pngs.get(180))
await writeFile(resolve(webOutput, 'adi-music-192.png'), pngs.get(192))
await writeFile(resolve(webOutput, 'adi-music-512.png'), pngs.get(512))

const icnsTypes = new Map([
	[16, 'icp4'],
	[32, 'icp5'],
	[64, 'icp6'],
	[128, 'ic07'],
	[256, 'ic08'],
	[512, 'ic09'],
	[1024, 'ic10'],
])
const chunks = []
for (const [size, type] of icnsTypes) {
	const png = pngs.get(size)
	const header = Buffer.alloc(8)
	header.write(type, 0, 4, 'ascii')
	header.writeUInt32BE(png.length + 8, 4)
	chunks.push(header, png)
}
const icnsBody = Buffer.concat(chunks)
const icnsHeader = Buffer.alloc(8)
icnsHeader.write('icns', 0, 4, 'ascii')
icnsHeader.writeUInt32BE(icnsBody.length + 8, 4)
await writeFile(resolve(output, 'icon.icns'), Buffer.concat([icnsHeader, icnsBody]))

const icoSizes = [256, 128, 64, 48, 32, 16]
const icoHeader = Buffer.alloc(6 + icoSizes.length * 16)
icoHeader.writeUInt16LE(0, 0)
icoHeader.writeUInt16LE(1, 2)
icoHeader.writeUInt16LE(icoSizes.length, 4)
let offset = icoHeader.length
const icoFrames = []
for (const [index, size] of icoSizes.entries()) {
	const png = pngs.get(size)
	const entry = 6 + index * 16
	icoHeader.writeUInt8(size === 256 ? 0 : size, entry)
	icoHeader.writeUInt8(size === 256 ? 0 : size, entry + 1)
	icoHeader.writeUInt8(0, entry + 2)
	icoHeader.writeUInt8(0, entry + 3)
	icoHeader.writeUInt16LE(1, entry + 4)
	icoHeader.writeUInt16LE(32, entry + 6)
	icoHeader.writeUInt32LE(png.length, entry + 8)
	icoHeader.writeUInt32LE(offset, entry + 12)
	offset += png.length
	icoFrames.push(png)
}
await writeFile(resolve(output, 'icon.ico'), Buffer.concat([icoHeader, ...icoFrames]))

console.log('Generated inset Adi Music icons from the rendered Default/icon-1024.png export.')
