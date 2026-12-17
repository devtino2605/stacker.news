import { describe, test } from 'node:test'
import { expect } from 'expect'

import { cachedFetcher } from './fetch.js'

function createDeferred () {
  let res
  let rej
  const promise = new Promise((resolve, reject) => {
    res = resolve
    rej = reject
  })
  return { promise, resolve: res, reject: rej }
}

function withFakeNow (initialNow, fn) {
  const realNow = Date.now
  let current = initialNow
  Date.now = () => current
  const setNow = (next) => { current = next }
  return Promise.resolve().then(() => fn(setNow)).finally(() => {
    Date.now = realNow
  })
}

describe('cachedFetcher', () => {
  test('deduplicates concurrent cold requests for the same key', async () => {
    let calls = 0
    const deferred = createDeferred()
    const wrapped = cachedFetcher(async () => {
      calls++
      return await deferred.promise
    }, {
      cacheExpiry: 100,
      forceRefreshThreshold: 200,
      keyGenerator: key => key,
      debug: false
    })

    const pending = Array.from({ length: 10 }, () => wrapped('btc'))
    expect(calls).toBe(1)

    deferred.resolve(100000)
    const results = await Promise.all(pending)
    expect(results).toEqual(Array(10).fill(100000))
    expect(calls).toBe(1)
  })

  test('caches resolved undefined values as hits', async () => {
    await withFakeNow(1000, async () => {
      let calls = 0
      const deferred = createDeferred()
      const wrapped = cachedFetcher(async () => {
        calls++
        return await deferred.promise
      }, {
        cacheExpiry: 100,
        forceRefreshThreshold: 200,
        keyGenerator: key => key,
        debug: false
      })

      const p1 = wrapped('empty')
      const p2 = wrapped('empty')
      expect(calls).toBe(1)

      deferred.resolve(undefined)
      expect(await Promise.all([p1, p2])).toEqual([undefined, undefined])

      expect(await wrapped('empty')).toBeUndefined()
      expect(calls).toBe(1)
    })
  })

  test('keeps distinct keys independent', async () => {
    const deferreds = { a: createDeferred(), b: createDeferred() }
    let calls = 0
    const wrapped = cachedFetcher(async (key) => {
      calls++
      return await deferreds[key].promise
    }, {
      cacheExpiry: 100,
      forceRefreshThreshold: 200,
      keyGenerator: key => key,
      debug: false
    })

    const pa = wrapped('a')
    const pb = wrapped('b')
    expect(calls).toBe(2)

    deferreds.b.resolve('B')
    expect(await pb).toBe('B')
    deferreds.a.resolve('A')
    expect(await pa).toBe('A')
  })

  test('shares rejection among concurrent callers and allows retry afterward', async () => {
    let calls = 0
    const first = createDeferred()
    const wrapped = cachedFetcher(async () => {
      calls++
      if (calls === 1) return await first.promise
      return 'recovered'
    }, {
      cacheExpiry: 100,
      forceRefreshThreshold: 200,
      keyGenerator: key => key,
      debug: false
    })

    const p1 = wrapped('k')
    const p2 = wrapped('k')
    expect(calls).toBe(1)

    first.reject(new Error('upstream down'))
    await expect(p1).rejects.toThrow('upstream down')
    await expect(p2).rejects.toThrow('upstream down')

    expect(await wrapped('k')).toBe('recovered')
    expect(calls).toBe(2)
  })

  test('deduplicates concurrent foreground force refreshes after forceRefreshThreshold', async () => {
    await withFakeNow(1000, async (setNow) => {
      let calls = 0
      const refreshDeferred = createDeferred()
      const wrapped = cachedFetcher(async () => {
        calls++
        if (calls === 1) return 'initial'
        return await refreshDeferred.promise
      }, {
        cacheExpiry: 100,
        forceRefreshThreshold: 200,
        keyGenerator: key => key,
        debug: false
      })

      expect(await wrapped('price')).toBe('initial')
      expect(calls).toBe(1)

      setNow(1250)
      const pending = Array.from({ length: 5 }, () => wrapped('price'))
      expect(calls).toBe(2)

      refreshDeferred.resolve('fresh')
      expect(await Promise.all(pending)).toEqual(Array(5).fill('fresh'))
      expect(calls).toBe(2)
    })
  })

  test('returns stale data during background refresh and deduplicates background calls', async () => {
    await withFakeNow(1000, async (setNow) => {
      let calls = 0
      const bgDeferred = createDeferred()
      const wrapped = cachedFetcher(async () => {
        calls++
        if (calls === 1) return 'stale-val'
        return await bgDeferred.promise
      }, {
        cacheExpiry: 100,
        forceRefreshThreshold: 200,
        keyGenerator: key => key,
        debug: false
      })

      expect(await wrapped('height')).toBe('stale-val')

      setNow(1150)
      expect(await wrapped('height')).toBe('stale-val')
      expect(await wrapped('height')).toBe('stale-val')
      expect(calls).toBe(2)

      bgDeferred.resolve('new-val')
      await bgDeferred.promise
      await new Promise(resolve => setImmediate(resolve))

      expect(await wrapped('height')).toBe('new-val')
      expect(calls).toBe(2)
    })
  })
})
