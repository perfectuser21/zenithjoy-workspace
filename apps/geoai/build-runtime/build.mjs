import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

// Node 22.24.0，来自 https://nodejs.org/dist/v22.24.0/ 官方发行包内的可执行文件。
// npm ci 校验锁文件中的包，运行前再单独核对实际二进制，避免改变其他工作区的 Node。
const hashes = {
  'darwin-arm64': '4f84c06153e97c218e58201e9730761b0b7490aabc7eb176b3c358eca045ea92',
  'darwin-x64': '87ba859040228b40d4c9ed4d909a7eab498480c1eb731b4f2eb8f1576221469e',
  'linux-arm64': '1c6d564647e74cc38562d7d7b163a7bd81261a67a2adbe2b535129f0b560a7a4',
  'linux-x64': '72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e',
  'win32-arm64': '9f698fb1ce34f5441dda74f36bc1cc3a8ccc0b602117db17fc6c96544d6ed0ac',
  'win32-x64': 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825',
}
const platform = process.platform + '-' + process.arch
if (!Object.hasOwn(hashes, platform)) throw new Error('GeoAI 构建不支持 ' + platform)
const pkg = platform === 'darwin-arm64' ? 'node-bin-darwin-arm64' : 'node-' + platform.replace('win32', 'win')
const binary = join(import.meta.dirname, 'node_modules', pkg, 'bin', process.platform === 'win32' ? 'node.exe' : 'node')
const digest = createHash('sha256')
for await (const buf of createReadStream(binary)) digest.update(buf)
if (digest.digest('hex') !== hashes[platform]) throw new Error('GeoAI 构建 Node 摘要不匹配')

const manifest = fileURLToPath(import.meta.resolve('astro/package.json'))
const astro = JSON.parse(readFileSync(manifest, 'utf8'))
console.log('GeoAI 构建使用 Node 22.24.0 (' + platform + ') 和 Astro ' + astro.version)
const child = spawnSync(binary, [join(dirname(manifest), astro.bin.astro), 'build', ...process.argv.slice(2)], { stdio: 'inherit' })
if (child.error) throw child.error
if (child.signal) throw new Error('Astro 构建中断 ' + child.signal)
process.exitCode = child.status ?? 1
