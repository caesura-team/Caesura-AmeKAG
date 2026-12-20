const { randomUUID, createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { studioError } = require('./workspace.cjs')

const phases = ['building', 'verifying', 'publishing']
const terminal = new Set(['succeeded', 'failed', 'cancelled'])
const maxJobs = 16
const maxLog = 64 * 1024

function canCancel(job) {
  return !terminal.has(job.phase) && job.phase !== 'publishing' && !job.cancelRequested
}

function summary(job) {
  const { jobId, target, phase, output, log, error, artifacts } = job
  return { jobId, target, phase, output, log, error, artifacts, cancellable: canCancel(job) }
}

function validArtifact(item) {
  return item && typeof item.name === 'string' && /^[^/\\:\x00-\x1f\x7f]+\.zip$/iu.test(item.name) &&
    typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(item.sha256) &&
    Number.isSafeInteger(item.size) && item.size > 0
}

async function verifyArtifact(job,expectedName) {
  if (job?.phase !== 'succeeded') throw studioError('EXPORT_PENDING','请等待本次导出完成。')
  const invalid = () => studioError('ARTIFACT_CHANGED','导出文件已移动或内容已变化，请重新导出并核对摘要。')
  const item = job.artifacts?.[0]
  const verifiedName = expectedName && typeof item?.name === 'string' && item.name === expectedName &&
    /^[^/\\:\x00-\x1f\x7f]+\.(?:exe|dmg|AppImage)$/.test(expectedName) &&
    /^[a-f0-9]{64}$/.test(item.sha256) && Number.isSafeInteger(item.size) && item.size > 0
  if (job.artifacts?.length !== 1 || !(expectedName ? verifiedName : validArtifact(item)) || !path.isAbsolute(job.output)) throw invalid()
  const filename = path.join(job.output,item.name)
  try {
    if (path.relative(filename,await fs.realpath(filename))) throw invalid()
    const before = await fs.lstat(filename,{bigint:true})
    if (!before.isFile() || before.nlink !== 1n || before.size !== BigInt(item.size)) throw invalid()
    const same = other => other.ino === before.ino && other.dev === before.dev && other.size === before.size &&
      other.mtimeNs === before.mtimeNs && other.nlink === 1n && other.isFile()
    const handle = await fs.open(filename,'r')
    try {
      if (!same(await handle.stat({bigint:true}))) throw invalid()
      const hash = createHash('sha256')
      for await (const bytes of handle.createReadStream({autoClose:false})) hash.update(bytes)
      if (hash.digest('hex') !== item.sha256 || !same(await fs.lstat(filename,{bigint:true}))) throw invalid()
      return filename
    } finally { await handle.close() }
  } catch { throw invalid() }
}

class StudioExportJobs {
  constructor(launch) {
    this.launch = launch
    this.recent = new Map()
    this.active = null
    this.disposing = false
  }

  start(session, project, target, output) {
    if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
    if (this.active) throw studioError('EXPORT_BUSY', 'Wait for the current export to finish.')
    if (target !== 'native' && target !== 'windows' && target !== 'web') {
      throw studioError('INVALID_TARGET', 'Choose a supported export target.')
    }
    if (typeof output !== 'string' || !path.isAbsolute(output)) {
      throw studioError('INVALID_OUTPUT', 'Choose an absolute export folder.')
    }
    const job = {
      jobId: randomUUID(), session, target, output, phase: 'checking', log: '', gate: 0,
      cancelRequested: false,
    }
    const child = this.launch(project, target, output)
    this.active = job
    this.recent.set(job.jobId, job)
    if (this.recent.size > maxJobs) this.recent.delete(this.recent.keys().next().value)
    job.finished = this.observe(job, child)
    return summary(job)
  }

  find(session, id) {
    const job = this.recent.get(id)
    if (!job || job.session !== session) {
      throw studioError('EXPORT_NOT_FOUND', 'That export does not belong to this project session.')
    }
    return job
  }

  status(session, id) {
    return summary(this.find(session, id))
  }

  cancel(session, id) {
    const job = this.find(session, id)
    if (job.phase === 'publishing') {
      throw studioError('EXPORT_COMMITTING', 'The completed package is being published.')
    }
    if (canCancel(job)) {
      // The author CLI may still own its staging tree. It will finish its
      // current phase and receive cancellation at its next safe checkpoint.
      job.cancelRequested = true
      job.phase = 'cancelling'
    }
    return summary(job)
  }

  async wait(session, id) {
    const job = this.find(session, id)
    await job.finished
    return summary(job)
  }

  async dispose() {
    this.disposing = true
    if (!this.active) return
    const job = this.active
    if (canCancel(job)) this.cancel(job.session, job.jobId)
    await job.finished
  }

  observe(job, child) {
    return new Promise(resolve => {
      let reply
      let transportError
      const invalidate = () => {
        transportError ??= { code: 'EXPORT_PROTOCOL', message: 'The export tool sent an invalid response.' }
        child.stdin.end()
      }
      child.stdin.on('error', error => {
        transportError ??= { code: 'EXPORT_FAILED', message: error.message }
      })
      child.on('error', error => {
        transportError ??= { code: 'EXPORT_FAILED', message: error.message }
      })
      child.stderr.setEncoding('utf8').on('data', chunk => {
        job.log = (job.log + chunk).slice(-maxLog)
      })
      createInterface({ input: child.stdout }).on('line', line => {
        if (transportError) return
        let message
        try { message = JSON.parse(line) } catch { return invalidate() }
        if (message?.event === 'gate' && phases[job.gate] === message.phase && !reply) {
          job.gate++
          if (job.cancelRequested) child.stdin.end('cancel\n')
          else {
            job.phase = message.phase
            child.stdin.write('continue\n')
          }
          return
        }
        if (!reply && message?.event === 'error' &&
            typeof message.code === 'string' && typeof message.message === 'string') {
          reply = { error: { code: message.code, message: message.message } }
        } else if (!reply && message?.event === 'complete' && job.phase === 'publishing' &&
            typeof message.output === 'string' && path.isAbsolute(message.output) &&
            !path.relative(job.output,message.output) &&
            Array.isArray(message.artifacts) && message.artifacts.length === 1 &&
            message.artifacts.every(validArtifact)) {
          reply = { output: message.output, artifacts: message.artifacts }
        } else invalidate()
      })
      child.once('close', code => {
        if (job.cancelRequested) job.phase = 'cancelled'
        else if (code === 0 && reply?.artifacts && !transportError) {
          job.phase = 'succeeded'
          job.output = reply.output
          job.artifacts = reply.artifacts
        } else {
          job.phase = 'failed'
          job.error = transportError || reply?.error || {
            code: 'EXPORT_FAILED', message: 'The export tool exited before completing.',
          }
        }
        if (this.active === job) this.active = null
        resolve()
      })
    })
  }
}

module.exports = { StudioExportJobs, verifyArtifact }
