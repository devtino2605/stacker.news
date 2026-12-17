import { describe, test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { expect } from 'expect'

import { raceAbort } from './time.js'

function runStrict (script) {
  return spawnSync(process.execPath, [
    '--import', './scripts/register-alias.mjs',
    '--unhandled-rejections=strict',
    '--input-type=module',
    '-e', script
  ], {
    cwd: process.cwd(),
    encoding: 'utf8'
  })
}

describe('raceAbort', () => {
  test('resolves when signal is omitted or not aborted', async () => {
    expect(await raceAbort(Promise.resolve('ok'))).toBe('ok')
    const controller = new AbortController()
    expect(await raceAbort(Promise.resolve(42), controller.signal)).toBe(42)
  })

  test('rejects with the operation error when not aborted', async () => {
    const controller = new AbortController()
    await expect(raceAbort(Promise.reject(new Error('boom')), controller.signal))
      .rejects.toThrow('boom')
  })

  test('rejects with abort reason when signal is already aborted', async () => {
    const controller = new AbortController()
    const reason = new Error('caller cancelled')
    controller.abort(reason)

    await expect(raceAbort(Promise.reject(new Error('operation failed')), controller.signal))
      .rejects.toBe(reason)
  })

  test('rejects with default AbortError when signal is aborted without custom reason', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(raceAbort(Promise.resolve('ok'), controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
  })

  test('rejects with abort reason on late abort and observes later rejection', async () => {
    const controller = new AbortController()
    const reason = new Error('late cancel')
    let rejectOp
    const op = new Promise((_resolve, reject) => { rejectOp = reject })

    const raced = raceAbort(op, controller.signal)
    controller.abort(reason)
    await expect(raced).rejects.toBe(reason)
    rejectOp(new Error('late failure'))
    await new Promise(resolve => setImmediate(resolve))
  })

  test('does not trigger unhandledRejection in strict mode for already-rejected promise', () => {
    const res = runStrict(`
      import { raceAbort } from './lib/time.js'
      const controller = new AbortController()
      const reason = new Error('caller cancelled')
      controller.abort(reason)
      await raceAbort(Promise.reject(new Error('operation failed')), controller.signal)
        .catch(err => { if (err !== reason) throw err })
      await new Promise(resolve => setImmediate(resolve))
    `)
    expect(res.status).toBe(0)
  })

  test('does not trigger unhandledRejection in strict mode for late-rejecting promise', () => {
    const res = runStrict(`
      import { raceAbort } from './lib/time.js'
      const controller = new AbortController()
      const reason = new Error('caller cancelled')
      controller.abort(reason)
      const lateReject = new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('delayed failure')), 10)
      })
      await raceAbort(lateReject, controller.signal)
        .catch(err => { if (err !== reason) throw err })
      await new Promise(resolve => setTimeout(resolve, 30))
    `)
    expect(res.status).toBe(0)
  })
})
