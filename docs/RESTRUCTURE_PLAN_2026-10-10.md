# Mahjong Copilot · 唯一 TODO

产品取舍见 [PRODUCT_DECISIONS.md](../PRODUCT_DECISIONS.md)，开发约束见 [AGENTS.md](../AGENTS.md)，第三方模型声明见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

本文件是**本地 Codex 的唯一执行计划**。不要再把长任务提示放到聊天里，不另建 roadmap、验收矩阵、模型门控或架构文档。复杂任务直接按这里的顺序成批推进；简单 Bug 在执行过程中直接修。 本分支额外包含一次受控的4B端侧视觉模型实验，详见第10.1节；它不改变现有 YOLO/规则/悬浮窗主线。

当前实验分支：`experiment/on-device-vlm-4b`  
实验基线：PR #3 的 head `38b4f5795f2cafe3cf4bca0904923019716b6334`；本分支从该提交新建，保留 PR #3 原分支不动。

---

## 0. 当前基线

已经存在并必须保留：

- 国标与四川手动录牌。
- 13 张进张/待牌分析。
- 14 张出牌推荐。
- 四川定缺。
- 国标 8 番起和判断。
- 撤销与局面保存。
- 固定游戏截图导入、人工修正、新局/续局。
- 真实牌桌照片 Android ONNX YOLO 识别。
- 照片中直接点击检测框切换“手牌 / 牌河 / 忽略”。
- “试选底部 13 张 / 14 张”快捷操作。
- 导入失败就地提示。
- 续局换牌后清除过期和牌上下文。
- 修改截图牌面后清除旧的弃牌确认。
- Android CI 自动从上游 Mahjong-YOLO 获取 ONNX 并打包进 Debug / Release 构建；模型二进制不提交 Git。
- Android 原生推理异常时释放 Bitmap。
- Windows ADB 脚本支持覆盖安装并启动应用。
- Lenovo TB710FU 既有记录：本地含模型 APK 可加载；5 张实拍约 106–134 ms/张。

还没有完成：

- 新照片 UI 在真机上的完整“识别 → 修正 → 导入 → 分析 → 撤销”。
- 国标/四川连续游戏截图完整真机操作。
- MediaProjection 游戏内悬浮窗。
- 游戏内实时点击识别。
- 自动维护牌河/副露。
- 更深的策略模型对照。

---

## 1. 执行原则

### 直接做

- 明确 Bug。
- 小范围 UI 改进。
- Android 原生桥接。
- MediaProjection 悬浮球 MVP。
- 实机发现的问题。
- 当前麻将规则明显错误。
- 当前识别布局的小范围修正。

### 不做过度设计

禁止新增：

- 文件 / APK / ONNX 哈希验证。
- 参数多处交叉对账。
- 源码字符串测试。
- 模型审批流程。
- 分阶段准入门槛。
- 独立 validation framework。
- 新数据库。
- Event Sourcing。
- 通用游戏视觉 Agent。
- RAG、多 VLM 常驻/串联、把 VLM 直接当出牌决策器。
- 自训练 / 微调 / 蒸馏。
- 多头策略网络。
- ISMCTS / CVaR 大型求解。
- 多模型串联。
- 新的 roadmap 文档。
- 每个操作的 confirm dialog。
- 重复“我已核对” checkbox。

只保留真正影响功能的判断：

- 牌数与牌面是否合法。
- 国标 8 番。
- 四川定缺。
- ONNX 能否真正加载和推理。
- Android 必要权限。
- MediaProjection 是否能拿到真实游戏画面。
- 安装是否成功、功能是否能操作。

---

# 2. 第一批：把现有 Android 功能完整跑通并修好

不要停在“构建成功”。

## 2.1 真实牌桌照片

在 Lenovo TB710FU 或当前 Android 设备上直接走完整流程：

```
选择牌桌照片
→ YOLO 检测
→ 直接点击图片中的检测框分配手牌/牌河/忽略
→ 必要时修改识别牌面
→ 补录漏检牌
→ 形成 13 或 14 张本人暗手
→ 导入
→ 自动显示分析
→ 查看进张/出牌建议
→ 撤销
```

实际检查：

- 图片框是否容易点击。
- 选中后的颜色是否容易分辨。
- “试选底部13张 / 14张”是否真正节省操作。
- 快捷选错后能否直接修。
- 未分配检测框是否不会阻止导入。
- 忽略框是否不会进入局面。
- 补漏牌是否方便。
- 13 张能否正常显示进张。
- 14 张能否正常显示出牌建议。
- 同种牌超过 4 张时是否正常拒绝。
- 导入错误是否直接显示原因。
- 导入成功是否自动分析。
- 撤销是否恢复导入前状态。
- 撤销后旧分析是否消失。

出现问题直接修，不额外建立自动化 UI 测试平台。

## 2.2 游戏截图连续导入

国标、四川各自实际测试：

### 13 → 14

- 当前手牌 13 张。
- 导入下一张 14 张截图。
- 应视为当前摸牌后的 14 张。
- 自动刷新分析。

### 14 → 13

- 当前 14 张。
- 导入下一张 13 张。
- 只有用户明确选择“减少的牌是我打出的”时才加入已见牌河。
- 没有确认就只更新当前手牌，不推断历史。

### 13 → 13 但牌面不同

- 允许继续本局。
- 不要求构造完整摸打历史。
- 当前手牌正确优先于事件还原。

### 四川

必须保持：

- 定缺。
- 四川牌墙逻辑。
- 四川分析。
- 换牌后不残留旧和牌事件。

### 修改牌面

用户一旦修改任一识别槽：

- 旧“确认这张是弃牌”的状态必须清除。

## 2.3 现有功能实测遇到 Bug

直接修。

优先级：

1. 无法完成导入。
2. 导入后局面错误。
3. 分析错误。
4. 撤销错误。
5. UI 难以操作。
6. 性能明显卡顿或崩溃。

不要因为这些 Bug 再设计新状态框架。

---

# 3. 第二批：直接实现 Android 游戏内悬浮助手 MVP

这部分是当前项目主线，不能再只写计划。

目标：

```
打开 Mahjong Copilot
→ 启动游戏助手
→ Android 请求悬浮窗权限
→ Android 请求 MediaProjection 屏幕共享
→ 切到麻将游戏
→ 出现小悬浮球
→ 点击悬浮球
→ 截取当前游戏画面一帧
→ 识别当前手牌
→ 调用现有规则和出牌建议
→ 悬浮窗显示结果
```

第一版不需要自动刷新。

## 3.1 Android 原生结构

保持简单。

可以新增：

- `GameOverlayPlugin`
- `GameOverlayService`

不要建立额外 service framework。

原生端只负责：

- 检查 / 请求悬浮窗权限。
- 请求 MediaProjection。
- 启动和停止前台 Service。
- 创建悬浮球。
- 悬浮球拖动。
- 点击悬浮球截取当前屏幕一帧。
- 将截图传给 Capacitor / WebView。
- 接收 JS 返回的简短建议文字。
- 更新悬浮窗文字。
- 点击建议区域可回到 Mahjong Copilot。
- 停止时清理悬浮窗和 MediaProjection。

接口尽量少，例如：

```ts
GameOverlay.start()
GameOverlay.stop()
GameOverlay.setText(...)
GameOverlay.addListener('frameCaptured', ...)
```

如果 Android 权限需要单独暴露，再加最少的：

```ts
GameOverlay.canDrawOverlays()
GameOverlay.requestOverlayPermission()
```

不要预先增加大量未来 API。

## 3.2 Android 权限和生命周期

按系统真实要求实现：

- 悬浮窗权限。
- MediaProjection 用户主动授权。
- Android 14+ 所需 mediaProjection 前台服务类型。
- 常驻通知。
- 停止服务时释放 VirtualDisplay / ImageReader / MediaProjection。
- MediaProjection 被系统终止时清理 overlay。
- 屏幕旋转后能够重新取得合理尺寸。
- 不绕过 `FLAG_SECURE`。
- 不自动控制游戏。

这些是系统必要条件，不属于“过度门控”。

---

# 4. 第三批：复用现有识别和策略，不重写系统

第一版优先走最短链路：

```
MediaProjection 截图
→ native 压缩成 JPEG/base64
→ frameCaptured 事件
→ TypeScript
→ 现有截图识别
→ planImportedState
→ validateGameState
→ analyzeGame
→ calculateBestDiscard / 现有推荐
→ GameOverlay.setText()
```

不要为了架构整洁重新实现一套 Mahjong Engine。

如果 WebView 切到后台后仍能及时处理事件，就继续沿用。

只有 Lenovo 平板真机证明后台 WebView 无法可靠处理截图时，才考虑把更多识别迁移到原生。

不要提前迁移。

---

# 5. 游戏截图识别适配真实 MediaProjection

目前固定截图识别假设 16:10 示例布局。

接入真实游戏画面后，如果出现：

- 状态栏。
- 导航栏。
- 分辨率缩放。
- 游戏有效区域偏移。
- 横屏安全区变化。

优先做：

- 简单裁切。
- 相对坐标。
- 当前测试游戏的一组默认 ROI。

不要立刻开发通用布局检测器。

允许保存：

- 本人手牌区域。
- 摸入第 14 张区域。
- 后续牌河区域。
- 后续副露区域。

首个目标只是让当前平板上的一款实际麻将 App 能用。

---

# 6. 悬浮窗展示：从“提示器”升级为轻量 Copilot

这部分和悬浮窗 MVP **一起实现**，不要等以后重做 UI。

现有 `AnalysisResult` 已经提供：

- `shanten`
- `bestDiscard.tile / reason / ukeire / ukeireTiles`
- `improvingDraws`
- `waitingTiles`
- `suggestions`
- `patternDetails`
- `scoreEstimate / scoreNote`
- `warnings`

所以第一版直接增加一个很小的 **overlay formatter / view model**，把现有结果整理成悬浮窗内容即可。不要创建新的 AI Agent 或第二套决策引擎。

## 6.1 折叠态：始终显示的即时信息

### 14张，需要弃牌

示例：

```
建议：打 9万
1向听 · 5种12张进张
路线：混一色潜力
```

如果当前最重要的是速度：

```
建议：打 9万
1向听 · 5种12张
路线：牌效率优先
```

### 13张

```
1向听
进张：3万 / 6万 / 9筒
方向：三色同顺潜力
```

13张绝不能显示“建议打哪张”。

### 已听牌

```
结构听牌
待牌：3万 / 6万
国标：8番资格待核
```

### 已成牌

国标只有已确认满足条件时：

```
可以和牌
参考番型：混一色 + 碰碰和
```

如果结构成牌但8番/事件事实不足：

```
结构成牌
起和条件待确认
```

不要错误显示“可以和”。

## 6.2 牌型 / 番型展示规则

这是本轮新增重点。

悬浮窗要告诉用户“现在是什么结构、正在往什么方向发展”，但必须区分：

- **已确认构成**：只用于当前已经真实成立的番型/结构。
- **潜力 / 方向**：`suggestions` 对尚未完成的番型只能显示“混一色潜力”“三色同顺方向”等。
- **结构听牌**：只代表牌形听牌，不等同于国标已经满足8番。
- 四川继续使用四川自己的番/倍率描述，不套国标术语。

优先展示前 1–2 个最重要的 `suggestions`，不要把所有候选番型塞进悬浮窗。

例如：

```
当前结构：1向听
番型方向：混一色
兼容：碰碰和
```

或：

```
当前：结构听牌
潜力：全带幺
缺：1筒 / 9筒
```

## 6.3 展开态：点击悬浮建议后显示

展开卡片仍保持轻量，直接复用主 App 现有分析内容：

```
推荐：打 9万

原因：
减少孤张，保留更多有效进张

效率：
5种 / 12张

牌型：
混一色潜力
碰碰和潜力

关键进张：
3万 6万 2筒

警告：
国标8番资格仍需核对
```

可显示：

- 推荐弃牌理由。
- 向听。
- 有效进张种类/未见张数。
- 结构待牌。
- 最多 1–2 个番型方向。
- 主要缺牌。
- 国标8番/四川定缺等重要 warning。

不要在这里重复主 App 的完整分析页。

## 6.4 三路线展示：保留概念，但先用已有数据实现

用户提出的三种路线：

```
最高番
最高胡率
最佳平衡
```

可以作为产品方向保留，但**当前不要假装已有三个独立决策器**。

第一步先根据现有可解释信息形成简单路线标签：

- **牌效率优先**：向听 / ukeire 明显占优。
- **番型潜力优先**：某个高价值 `suggestion` 明显且缺牌较少。
- **平衡**：现有默认 `calculateBestDiscard` 推荐。

等以后真的有独立策略模型、模拟器或可靠风险估计，再把三路线升级为真正可切换策略。

禁止现在显示：

- “胜率 +2.4%”
- “72% 胡率”
- “EV +4200”
- “预计4巡听牌”

除非这些数字有实际计算来源。

## 6.5 展示层和决策层不要拆成大型新架构

可以新增一个很小的纯函数，例如：

```ts
formatOverlayAnalysis(result, lang)
```

返回：

```ts
{
  headline,
  summary,
  patternLine,
  detailLines,
  warning
}
```

它只负责**把已有 `AnalysisResult` 变成悬浮文字**。

不要因此新增：

- State Agent
- Strategy Agent
- Risk Agent
- Coach Agent
- Foundation Model
- Monte Carlo 服务
- Universal Mahjong State 新框架

当前项目已经有统一 `GameState` 和 `AnalysisResult`，先用好现有结构。

## 6.6 与用户提供的外部 MahjongCopilot 审视的取舍

用户提供的分析中，以下思想纳入本项目：

- “不只告诉打什么，还解释为什么”。
- 增加牌型/番型理解。
- 显示策略路线与权衡。
- UI 分即时信息、路径、解释三个层级。
- 后续可加入复盘和策略对照。

以下内容**不直接照搬**，因为它描述的是另一个以 Mortal / MJAI / MITM 为基础的日麻项目，也会造成当前项目膨胀：

- Mortal 直接决策层。
- MITM / Proxy 游戏捕获架构。
- 多 Agent。
- 新建 Universal Mahjong State 大重构。
- Monte Carlo 作为 P1 前置。
- 10000局 Benchmark 平台。
- Mahjong Foundation Model。

我们的当前主线仍然是：

```
Android MediaProjection
→ 游戏画面识别
→ 现有 GameState
→ 现有 analyzeGame / calculateBestDiscard
→ 可解释的悬浮 Copilot 展示
```

# 7. 第四批：悬浮点击识别稳定后继续推进自动更新

点击式悬浮识别跑通后，不用等下一轮讨论，可以继续做：

- 防止连续点击导致重复推理。
- 悬浮球拖动。
- 记住悬浮球位置。
- 停止服务后清除旧建议。
- 游戏前后台切换时保持可停止。
- 识别 13 张时不显示“建议打哪张”。

之后加入简单自动刷新：

- 低频观察，约 1–2 fps 可作为起点。
- 或只在画面变化明显时重新识别。
- 频率根据 Lenovo 平板实际发热和流畅度调整。

不要先设计复杂视频流框架。

---

# 8. 第五批：开始维护当前牌局，但不构造复杂事件系统

在悬浮点击识别已经工作后，继续增加：

- 当前手牌。
- 当前可见牌河。
- 当前副露。
- 上一次稳定观察。

不需要完整历史 Event Log。

判断原则：

- 当前画面能直接看到的信息优先。
- 前后帧能够明确确认一张新弃牌时可以更新。
- 无法明确判断时，不猜动作历史。
- 可以重新读取当前牌河代替复原完整时间顺序。

目标：

**当前局面正确即可，不追求完整复原每一步历史。**

---

# 9. 第六批：牌河与副露 ROI

按真实游戏画面增加：

- 本家牌河 ROI。
- 其他玩家公开牌河 ROI。
- 副露 ROI。
- 自己回合提示区域（如果游戏 UI 有明显标记）。

先做当前测试游戏。

牌河追踪主要服务：

- 已见牌数量。
- 有效进张剩余张数。
- 后续轻量防守判断。

不要基于公开牌河虚构其他玩家暗手。

---

# 10. 策略推进

实时悬浮功能第一版继续使用现有：

- `analyzeGame`
- `calculateBestDiscard`
- 国标规则。
- 四川规则。

不要因为策略模型研究阻塞悬浮窗。

与此同时可调查现成策略模型，但只做简单记录：

- 来源。
- 许可证。
- 输入。
- 输出。
- 是否支持国标。
- 是否有现成权重。
- Android 是否容易运行。

如果模型非常容易接入，可另做简单对照。

不要：

- 自己训练。
- 把旧评分器当训练真值。
- 无标定地把两个分数线性混合。
- 为模型建新的服务架构。

---

# 10.1 端侧 4B 视觉语言模型实验（本分支新增）

本分支用于验证一个可选的端侧视觉模型，不替代 YOLO，也不阻塞悬浮窗主线。

## 目标与边界

- 让模型理解游戏画面、定位本人手牌/牌河/副露/回合区域，并辅助解释模糊视觉信息。
- YOLO ONNX 继续负责快速检测；4B VLM 只在用户点击、布局变化或识别不确定时调用，不做每帧推理。
- VLM 只返回视觉候选和简单描述。牌数、牌面合法性、国标8番、四川定缺、弃牌推荐仍走现有代码。
- 4B 权重不打进基础 APK。模型按需下载到应用私有目录，下载后离线使用；没有模型时原有功能照常运行。
- 不训练、微调、蒸馏，不引入 RAG，不同时接入多个运行时。

## 候选顺序

1. **Gemma 4 E4B + LiteRT-LM**：优先验证 Android 运行。LiteRT-LM 官方支持 Android，模型约 3.65GB。官方速度数据来自 Samsung S26 Ultra，只作参考。
2. **Xiaomi-Lens-0 + MNN INT4**：优先验证它的区域定位/分割价值。社区包约 4.1GB，公开 CPU 测试峰值 RSS 约 20GB、单图约 53 秒（Apple M5 Pro），不应假设能在 TB710FU 上运行。
3. **Qwen3.5-4B + MNN**：标准多模态基线，MNN 已支持 Qwen3.5 系列。
4. **SmolVLM2-2.2B Qualcomm**：若4B模型资源占用太高，再作为较小回退候选。

TB710FU 是 Snapdragon 8 Gen 3 平板，公开规格有 8GB/12GB 版本。先通过 ADB 看实际内存，不按型号猜测。

## 实际推进顺序

1. 用少量已有麻将截图和实拍照片先在开发机运行 Xiaomi-Lens-0 MNN INT4，观察手牌/牌河/副露区域定位、牌面候选和遮挡表现。
2. 在 TB710FU 上先运行 Gemma 4 E4B LiteRT-LM Android 示例，输入同一张游戏截图；再视情况试 Qwen3.5-4B MNN。只选一个运行时继续集成。
3. 若 Xiaomi-Lens-0 MNN 设备内存不适合，停止移植，不要为了它改造整个应用；保留它作为视觉研究候选。
4. 选定运行时后，新增最小 Android 原生桥接：加载本地模型、传入当前截图/裁剪区域、返回文字和框/掩码；TypeScript 将结果转成现有观察数据。
5. 将模型用于区域理解和识别纠错，不让它直接产生未经规则验证的出牌动作。悬浮窗继续复用现有 `AnalysisResult` 展示牌型、番型潜力、向听、进张和推荐理由。
6. 若4B模型影响游戏流畅度或内存，改用 SmolVLM2 或继续使用 YOLO/模板，不影响主线。

## 本地实验命令

开发机先试 Xiaomi-Lens-0（首次会下载约 4.1GB，CPU 推理内存需求很高）：

```powershell
uvx xiaomi-lens-mnn --image "D:\\mahjong\\sample.png" --precision int4 --describe "Locate the player's hand tiles, discard rivers and exposed melds. Return boxes and masks."
```

Android 侧读取目标设备基本信息：

```powershell
adb devices
adb shell getprop ro.soc.model
adb shell cat /proc/meminfo
```

Gemma 4 E4B 的 Android 示例和模型入口见 [LiteRT-LM 官方文档](https://developers.google.com/edge/litert-lm/models/gemma-4)。不要将模型权重放进 `android/app/src/main/assets` 或基础 APK。
# 11. 规则继续补，但不重构引擎

实际使用发现明显错误就直接修。

## 国标

重点：

- 结构和牌与 8 番起和分开。
- 逐张待牌的 8 番资格。
- 番种排除关系明显错误。
- 摸牌 / 点炮上下文不要因截图更新错误继承。

## 四川

重点：

- 定缺。
- 血战已胡玩家状态。
- 查叫 / 花猪 / 海底等已有 TODO 中真正影响结果的部分。
- 完整结算后续再补，但不要重写现有规则系统。

---

# 12. 本轮可以顺手完成的实际体验改进

如果主线顺利，继续做，不必等下一轮：

1. 悬浮球可拖动。
2. 保存悬浮球位置。
3. 点击提示打开 App。
4. 推理时显示“识别中…”。
5. 阻止重复推理。
6. 停止共享后立即隐藏旧建议。
7. 旋转屏幕后继续工作。
8. 相册照片支持重新选图。
9. 导入成功后适当收起照片面板。
10. 截图导入成功后适当减少重复操作。
11. 13 张 / 14 张状态在 UI 上更明显。
12. 识别失败给出简单可执行提示，不输出技术栈错误。

---

# 13. 开源模型与 APK

Mahjong-YOLO / Shin Zhang / @nikmomo 来源与许可证已经写在：

`THIRD_PARTY_NOTICES.md`

当前处理方式：

- 模型二进制不提交仓库。
- Android CI 构建时从上游下载 ONNX。
- APK 内置 ONNX。
- 安装后离线运行。
- 不需要为本项目增加许可证审批系统。
- 正式公开包保留必要开源声明和源码入口。

不要恢复哈希验证、模型审批或额外 license gate。

---

# 14. 测试方式

一批修改完成后统一运行一次：

```powershell
npm test
npm run typecheck
npm run build

npx cap sync android

Push-Location android
.\gradlew.bat assembleDebug
Pop-Location
```

然后真机：

```powershell
.\scripts\check_android_device.ps1 -Install -Launch
```

遇到实际错误才看：

```powershell
.\scripts\check_android_device.ps1 -Logs
```

不要每改一个文件跑一次全套。

不要要求哈希、截图证据包或性能测试矩阵。

真机只记录：

- 能否安装。
- 能否打开。
- 照片是否能识别。
- 能否导入。
- 建议是否正确出现。
- 撤销是否工作。
- 悬浮球是否出现。
- MediaProjection 是否拿到游戏画面。
- 点击悬浮球是否产生建议。
- 是否崩溃。
- 大概是否卡顿。

---

# 15. Git 提交

本轮实验继续在：

`experiment/on-device-vlm-4b`

不要修改 `main`，不要把实验提交推回 PR #3 原分支。

不要每个小修改一个 commit。

一个完整批次控制在少量提交，例如：

```
feat(android): complete real-table import and bundled offline model
feat(overlay): add MediaProjection floating in-game advice
fix(android): resolve device issues found during overlay testing
```

推送本实验分支；本轮不合并 PR #3、不修改其原分支、不创建 Tag。实验完成后再决定是否单独开 PR。

---

# 16. 本地 Codex 本轮最终报告

完成本轮后只报告实际结果：

- 修改的主要文件。
- 照片完整导入是否真机成功。
- 国标截图连续导入是否成功。
- 四川截图连续导入是否成功。
- MediaProjection 是否实际获取游戏画面。
- 悬浮球是否实际显示在麻将游戏上方。
- 点击悬浮球是否实际产生建议。
- 识别大概耗时。
- 出现的真实 Bug 与已修问题。
- 尚未解决的真实阻塞。
- 最终 commit SHA。
- 当前实验分支 CI 结果。
- 测试的 VLM、推理运行时和模型大小。
- Lenovo TB710FU 是否成功加载、单图延迟、内存和对游戏流畅度的影响。
- 是否值得继续集成，或退回 YOLO/SmolVLM2。

不要重新写一篇架构设计。

---

# 当前最重要的交付目标

```
Android 平板
+ 实际麻将游戏前台
+ Mahjong Copilot 悬浮球
+ 点击截图识别
+ 当前手牌
+ 出牌 / 进张建议
```

完成这个闭环后，再继续牌河、副露和自动刷新。