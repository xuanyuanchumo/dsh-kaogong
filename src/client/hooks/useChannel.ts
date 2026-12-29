/**
 * client/hooks/useChannel.ts — 通道探测 hook（同源优先，独立端口兜底）。
 *
 * 每次探测都显式取消自己的 timeout；宿主卸载/重挂会中止 fetch、清退避计时器，
 * 迟到响应也不得再继续扫端口或更新已卸载组件。3 秒退避只等待下一次尝试。
 */
import { React, MOUNT_PATH, APP_NAME, PORTS } from '../ui-kit.js'

/** 用 fetch 自带的 signal 同时表达请求取消和本次超时，不用两套互不相关的 signal。 */
async function fetchStatus(url: string, timeoutMs: number, parent: AbortSignal): Promise<any> {
    const local = new AbortController()
    let timedOut = false
    const abortParent = () => local.abort(parent.reason)
    if (parent.aborted) abortParent(); else parent.addEventListener('abort', abortParent, { once: true })
    const timer = setTimeout(() => {
        timedOut = true
        local.abort(new DOMException('channel probe timed out', 'TimeoutError'))
    }, timeoutMs)
    let response: any = null
    try {
        // fetch 会消费 signal；即使实现忽略 abort，generation 仍保护生命周期。
        response = await fetch(url, { signal: local.signal })
        if (local.signal.aborted) throw local.signal.reason || new Error('channel probe aborted')
        return await response.json()
    } catch (error) {
        if (timedOut) throw new DOMException('channel probe timed out', 'TimeoutError')
        throw error
    } finally {
        clearTimeout(timer)
        parent.removeEventListener('abort', abortParent)
        // 完成后的 Response body（若存在）不再需要，释放潜在连接/缓冲；不把清理失败当探测失败。
        if (response && typeof response.body?.cancel === 'function') {
            try { await response.body.cancel() } catch { /* body 已消费或已完成 */ }
        }
    }
}

export function useChannel() {
    const [channel, setChannel] = React.useState(null)
    React.useEffect(() => {
        if (channel) return
        const controller = new AbortController()
        let generation = 0
        const cancelled = () => controller.signal.aborted
        // 返回可取消的 Promise：退避期间的 timeout 由 cleanup 显式撤销并 resolve，
        // 使等待者 discover() 正常收敛，不在后台残留闭包。
        const wait = (ms: number) => new Promise<void>(resolve => {
            const timer = setTimeout(() => { controller.signal.removeEventListener('abort', onAbort); resolve() }, ms)
            const onAbort = () => { clearTimeout(timer); resolve() }
            controller.signal.addEventListener('abort', onAbort, { once: true })
        })
        const discover = async () => {
            // 同源是宿主原生主通道；宿主首次进入面板时聚合状态/仓库统计偶尔超过旧 1.2s。
            // 用 5s 只等慢首包：超时由 signal 真正取消，期间不扫描其它端口（避免跨沙箱误认 8400）。
            const sameOriginMs = 5000
            while (!cancelled()) {
                const attempt = generation
                try {
                    const j = await fetchStatus(`${MOUNT_PATH}/api/status`, sameOriginMs, controller.signal)
                    if (!cancelled() && attempt === generation && j && j.app === APP_NAME) {
                        setChannel({ kind: 'same-origin', base: MOUNT_PATH })
                        return
                    }
                } catch { /* 本次不可用；开始前/结束后都核对生命周期 */ }
                if (cancelled() || attempt !== generation) return
                for (const port of PORTS) {
                    if (cancelled() || attempt !== generation) return
                    try {
                        const j = await fetchStatus(`http://127.0.0.1:${port}/api/status`, 900, controller.signal)
                        if (!cancelled() && attempt === generation && j && j.app === APP_NAME) {
                            setChannel({ kind: 'port', base: `http://127.0.0.1:${port}` })
                            return
                        }
                    } catch { /* 下一可用端口 */ }
                }
                if (cancelled() || attempt !== generation) return
                await wait(3000)
            }
        }
        void discover()
        return () => {
            // 卸载/effect 重跑：新的代次立刻使旧发现流程失效，并撤销请求与等待计时器。
            generation++
            controller.abort()
        }
    }, [channel])
    return channel
}
