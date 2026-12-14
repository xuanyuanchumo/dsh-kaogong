/**
 * client/hooks/useChannel.ts — 通道探测 hook（从 client.tsx 原样外提，语义零变化）
 *
 * 同源 /kaogong/api/status 优先，独立端口兜底；每 3s 重试直到拿到通道。
 * React 与常量经 ui-kit 获取（C24-06 单 require 纪律）。
 */
import { React, MOUNT_PATH, APP_NAME, PORTS } from '../ui-kit.js'

    /** 通道探测：同源 /kaogong/api/status 优先，独立端口兜底 */
    export function useChannel() {
      const [channel, setChannel] = React.useState(null)
      React.useEffect(() => {
        if (channel) return
        let cancelled = false
        ;(async () => {
          while (!cancelled) {
            try {
              const r = await fetch(`${MOUNT_PATH}/api/status`, { signal: AbortSignal.timeout(1200) })
              const j = await r.json()
              if (j && j.app === APP_NAME) { if (!cancelled) setChannel({ kind: 'same-origin', base: MOUNT_PATH }); return }
            } catch {}
            for (const port of PORTS) {
              try {
                const r = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(900) })
                const j = await r.json()
                if (j && j.app === APP_NAME) { if (!cancelled) setChannel({ kind: 'port', base: `http://127.0.0.1:${port}` }); return }
              } catch {}
            }
            await new Promise(r2 => setTimeout(r2, 3000))
          }
        })()
        return () => { cancelled = true }
      }, [channel])
      return channel
    }
