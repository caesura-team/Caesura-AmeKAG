// Fixed purpose, fixed input. No path, publisher policy or private key is
// accepted by this process. The host authenticates this file and Node itself.
import { createPublicKey, verify } from 'node:crypto'

const input = Buffer.alloc(128)
let size = 0
for await (const chunk of process.stdin) {
  if (size + chunk.length > input.length) {
    size = -1
    break
  }
  chunk.copy(input, size)
  size += chunk.length
}
let accepted = false
if (size === input.length) {
  try {
    const key = createPublicKey({
      format: 'der',
      type: 'spki',
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), input.subarray(0, 32)]),
    })
    const message = Buffer.concat([Buffer.from('Caesura.Player.Update/1\0'), input.subarray(96)])
    accepted = verify(null, message, key, input.subarray(32, 96))
  } catch {
    accepted = false
  }
}
process.stdout.write(accepted ? 'verified\n' : 'rejected\n')
process.exitCode = accepted ? 0 : 1
