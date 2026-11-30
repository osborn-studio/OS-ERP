/**
 * ============================================================================
 * 文件标识：server/cloud/checkpoint-worker.mjs ｜ 在同一 Node 进程内等候远程提交回执
 * ============================================================================
 */
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import { createCheckpointStore } from './checkpoint-store.mjs'

const commitTimeoutMs = 32000

function unavailable() {
  return Object.assign(new Error('云端数据库未确认此事务，请重新载入后核对结果'), {
    code: 'CLOUD_CHECKPOINT_COMMIT_UNCONFIRMED', status: 503
  })
}

if (!isMainThread) {
  const store = createCheckpointStore()
  parentPort.on('message', async ({ signal, accountSet, generation, bytes }) => {
    const reply = new Int32Array(signal)
    try {
      await store.compareAndSwap(accountSet, generation, Buffer.from(bytes))
      Atomics.store(reply, 0, 1)
    } catch {
      Atomics.store(reply, 0, -1)
    } finally {
      Atomics.notify(reply, 0)
    }
  })
}

export function createCheckpointCommitter() {
  const worker = new Worker(new URL(import.meta.url))
  let failed = false
  worker.on('error', () => { failed = true })
  worker.on('exit', () => { failed = true })
  worker.unref()
  return {
    commit(accountSet, generation, bytes) {
      if (failed) throw unavailable()
      // SQLite 已有同步事务 API。网络 I/O 使用工作线程，业务调用在收到确认前不返回。
      const signal = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
      const reply = new Int32Array(signal)
      worker.postMessage({ signal, accountSet, generation, bytes })
      Atomics.wait(reply, 0, 0, commitTimeoutMs)
      if (Atomics.load(reply, 0) !== 1) throw unavailable()
    },
    close() { return worker.terminate() }
  }
}
