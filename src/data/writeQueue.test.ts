import { describe, expect, it } from 'vitest'
import { enqueue, onPendingWritesChange, pendingWrites, queuedWrites, trackSync, whenIdle } from './writeQueue'

const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

describe('file des enregistrements (lot D)', () => {
  it('enregistre un à la fois, dans l’ordre des saisies', async () => {
    const log: string[] = []
    const job = (name: string, ms: number) => async () => {
      log.push(`début ${name}`)
      await later(ms)
      log.push(`fin ${name}`)
    }
    void enqueue(job('a', 20))
    void enqueue(job('b', 1))
    expect(pendingWrites()).toBe(2)
    await whenIdle()
    expect(log).toEqual(['début a', 'fin a', 'début b', 'fin b'])
    expect(pendingWrites()).toBe(0)
  })

  it('un échec est rendu à son appelant sans bloquer les suivants', async () => {
    const done: string[] = []
    const failed = enqueue(async () => {
      throw new Error('refusé')
    })
    const next = enqueue(async () => {
      done.push('suivant')
    })
    await expect(failed).rejects.toThrow('refusé')
    await next
    expect(done).toEqual(['suivant'])
    expect(pendingWrites()).toBe(0)
  })

  it('whenIdle attend aussi les enregistrements ajoutés entre-temps', async () => {
    const log: string[] = []
    void enqueue(async () => {
      await later(5)
      void enqueue(async () => {
        await later(5)
        log.push('ajouté')
      })
      log.push('premier')
    })
    await whenIdle()
    expect(log).toEqual(['premier', 'ajouté'])
  })

  it('signale les changements de la file (état « Enregistrement… »)', async () => {
    const seen: number[] = []
    const off = onPendingWritesChange(() => seen.push(pendingWrites()))
    await enqueue(async () => undefined)
    off()
    expect(seen).toEqual([1, 0])
  })
})

describe('recopie sur disque suivie hors de la file', () => {
  it('compte dans « Enregistrement… » sans retenir la file ni les lectures', async () => {
    let done!: () => void
    const disk = new Promise<void>((r) => (done = r))
    trackSync(disk)
    expect(pendingWrites()).toBe(1)
    expect(queuedWrites()).toBe(0)
    await whenIdle() // les lectures n'attendent pas la recopie
    await enqueue(async () => undefined) // ni les enregistrements suivants
    expect(pendingWrites()).toBe(1)
    done()
    await disk
    await Promise.resolve()
    expect(pendingWrites()).toBe(0)
  })
})
