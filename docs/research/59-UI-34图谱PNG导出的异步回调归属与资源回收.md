---
title: 59 · UI-34 图谱 PNG 导出的异步回调归属与资源回收
status: current
updated: 2026-12-29
---

# 59 · UI-34 图谱 PNG 导出的异步回调归属与资源回收

> 独立草稿 `feature/UI-34-graph-export-lifecycle`，基于 `origin/develop`（`551388c`，v1.54.1）。
> 仅修 `NativeGraphView` PNG 导出的异步会话与对象 URL 生命周期；不改画图、导出编码、模型/数据或正式桌面环境。

## 1. 真实基线红证

原 `graphViewHandlers.exportPNG` 直接对主 canvas 调 `toBlob(callback, 'image/png')`；回调内创建对象 URL、
挂链接、点击并延时 3 秒 `revokeObjectURL`。它没有观察者归属或取消：组件卸载并不撤回已经提交给浏览器的
toBlob 回调，也没有明确取消尚未到期的释放 timer；创建 URL 后的失败分支只吞异常，不回收资源。

新增 `tests/render/ui34-graph-export-lifecycle.test.mjs` 直接加载真实编译的图谱组件，用真实 React 与
`NativeGraphView`；对合成画布以可控延迟模拟 `canvas.toBlob`，仅以命名清楚的下载桩提供 URL/Blob 和
append/click/remove 边界，不访问正式库、网络或真实下载目录。产品完全未改时，最终夹具红测
**5 条中 3 条失败、2 条正常/兼容对照通过**（`_tmp/ui39-red-final.log`）：

- 正常导出实测对照通过：点击导出时只请求一次 `toBlob('image/png')`；即使设置切换（如着色「社区」）
  引起重渲染，同一编码结果返回后也生成 `kaogong-graph-2x1.png`，append→click→remove，仅于 3000ms
  后 revoke；未提前释放。空/无实际 blob 的结果不创建下载 URL，后续导出仍可正常。
- 在 toBlob 仍挂起时卸载图谱，以后传入真实桩 Blob，原始回调仍创建对象 URL、向 document append 并click，
  实测产生了迟到下载；这是**已有异步回调在组件卸载后才落地仍执行导出副作用**，不声称实际浏览器必然
  还会完成下载文件或取消编码底层计算。
- 已下载但尚未到 3000ms 的 URL 在卸载后仍等待旧延迟计划，实测当刻 revoke 列表为空（未提前回收），
  卸载时 timer 资产也不随之清理。重新挂载后的正常 URL 仍保留到自己的 3 秒到期，且不被旧代释放。
- 模拟 `document.body.appendChild` 抛错（链接还没挂入文档）后，实际已调 `URL.createObjectURL`，但
  revoke 列表仍空。还模拟 click 抛错，基准红测在 failAppend 先停止；failClick 的 remove/单次/重挂载
  断言是修复后的补充回归，不写成原版每一项都逐条执行到。

夹具开发过程不计入产品红证：最初文本读取器处理了空节点，随后发现初始 `/graph` 合成响应的形状须与
当前顶层 `nodes/edges/metrics/analytics` 对齐（不是 `{graph:…}`），且 Blob 类型要用桩构造后的对象检查；
最终正常/空结果两对照均绿后才确认三条失败是生命周期缺口。对照文件名实际输出2x1；不是据此修改原命名规则。

## 2. 修复与保留语义

- **观察者拥有的异步会话**：`graph-interactions.tsx` 新增 `graphExportSession()`，以挂载实例的局部状态保存
  处置标记、递增序号及各次导出任务；`graph-view.tsx` 在 hooks 区为每个已挂载 `NativeGraphView` 创建会话，
  在其 effect 的真实卸载 cleanup 里调用 `dispose()`。同一组件普通重渲染不重置仍合法的在途编码，
  会话由挂载实例持有；activate 仅供 effect 挂载重放恢复，旧挂载 dispose 后的迟到回调不因新图谱挂载复活。
- **回调、链接与失败收尾**：`exportPNG` 启动任务并把句柄交给 toBlob 回调；回调先验该任务仍属于挂载会话。
  若已卸载/被取消、或blob为空，则不建链接/不滞留URL。正常流程保留原 `canvas.toBlob(...,'image/png')`、
  PNG blob类型不改、下载名与原指标一致；append成功后点击，无论click是否抛错都至少尽力移除已追加节点。
  任意建链/追加/触发异常均清掉该任务的对象 URL 和计时资产，继续向界面降级（不新增alert/开发态提示）。
  dispose/失败清理幂等，每URL最多一次revoke；取消独立任务不会误撤其它正常URL。
- **延迟释放归属**：下载触发Done的正常任务保留3000ms再revoke（不中断真实浏览器的正常下载窗口）；
  卸载时撤掉未到点计时并立即归还本会话仍持有的URL。旧代计时不得清掉新代的对象 URL；成功后从会话移除，
  不让任务表一直保留已释放的句柄。新依赖/API端点/版本不变，不改画布引擎销毁或图谱交互计算。

## 3. 实跑验证与边界

- 终稿新测 **5/5 passed、960ms**（`_tmp/ui39-green-1.log`）：正常导出+重渲染不丢回调、空结果后可再用、挂起toBlob后卸载不产生下载或URL、
  已触发下载的URL随卸载即时释放且新挂载URL到期独立、append/click异常回收已创建URL并移除已挂载链接。
  `_tmp/ui39-green-debug.log` 为已修正硬编码序号后的中间通过记录；最终指定日志是 green-1。原版红测的对照/失败
  复现见 `_tmp/ui39-red-final.log`，其中3条中UI34-03在原版提前检查即止，不把修后额外 failClick/重挂载细节算原版已到。
- `npm run build` exit0（tsc+bundle，72模块combo OK、编译 `graph-interactions.js`/client combo 均含
  `graphExportSession`及cleanup，`_tmp/ui39-build-1.log`）；独立 `npx tsc --noEmit` exit0（`_tmp/ui39-tsc.log`）；
  重点回归 **6 文件 / 93 条 passed、3.99秒**（`_tmp/ui39-target-2.log`：新增真实组件回归、graph-journey、
  ghost-journey、hot-reload-lifecycle、client-arch、cycle-guards）。整套 `npx vitest run` **123 文件 / 1032 条
  passed、0 failed/skipped、exit0，127.21秒**（`_tmp/ui39-final-suite.log`，只读 KG_REPOS_DIR，不写正式数据或配置）。
  真 Cordis Loader **21/21 passed、exit0**（`_tmp/ui39-final-loader.log`），隔离 PID/端口/数据根/入口，临时目录
  与 entry 已清，新隔离残留0。四道文档门 exit0（87篇 C1–C7、7类可派生事实、README事实同步、83端点）；
  `git diff --check` exit0。各分项实跑，不把合并式 `npm run test:all` 统一标绿；仓库 hooks 与远端结果按实查，不预称通过。
- 只在 React TestRenderer 的合成画布/下载桩+假时钟上验证。浏览器是否真正完成保存、toBlob能否被更底层取消、
  URL即时撤销对真实客户端下载的最终落盘结果、长期批量导出性能，不由此报告认证。保留已开始下载的3秒
  窗口，卸载早于到期只取消旧屏端资源不再等待；不声称已探测真实浏览器下载完成或已取消底层编码。未改任何其它原草稿、
  正式数据/安装，不合并或升版本；更广整体目标仍 active。
