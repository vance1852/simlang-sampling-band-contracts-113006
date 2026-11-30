# 观察信号语言（OSL）：采样频带声明、抗混叠编译与本地回放

合成机械台架的同一段摆动要交给两种播放器：内部记录是较快的匀速采样，展示端需要降频。
慢端若直接每隔几个点抓一个，快速颤动会因混叠被看成另一次慢摆。本仓库用一门小型
声明式语言 **OSL（Observation Signal Language）** 描述频带与抽取需求，由编译器在编译期
区分三种可表示性，并在本地按实际采样时刻回放、核对告警的有效频带与有证延迟。

## 问题事实（来自 fixtures）

- 源 12Hz、展示端 4Hz，抽取比 M=3；1Hz 慢摆与 5Hz 快速颤动在 4Hz 输出率下
  **折叠到同一基带频率 1Hz**（`foldFrequency(5,4)=foldFrequency(1,4)=1`）。
- 朴素隔点抽取因此把颤动叠加进慢摆（输出出现 ±2 的假幅度）；登记的 `anti` FIR
  在 1Hz 单位增益、在 5Hz 恰为零点，能区分二者。
- `gap` 表示观测不连续；taps 按“当前样本 → 最早样本”排列，`need`/`delay` 以源 tick 计。

## 语言语法

规程由分号结束的声明组成，`#` 起注释。完整示例见 `programs/workbench.osl`。

```
source <名> rate <Hz> band [low,high] phase <p>;
filter <id> taps [表达式, ...] [need N] [delay D];
target <id> history <样本数> delay <源tick> sourceFilter polyphase;
observe <名> = downsample <源> to <Hz> [phase p] keep [low,high]
        [filter <id>] [target <id>] [delay <= N] [deadline N];
alert <名> = on <观察> band [low,high] window <输出样本数>
        threshold <值> deadline <输出tick>;
```

- `band`：声明频带（合成频率，单位 Hz）。
- `phase`：源相位 / 输出网格相位，取值 `0..M-1`。
- `keep`：滤波前后必须保真的目标带。
- `taps`：安全算术表达式（数字、`+ - * /`、括号、`sqrt/abs`、`PI`），不用 `eval`。
- `filter`/`target` 子句决定抽取方式与端侧能力；`delay`/`deadline` 是硬约束。
- 旧 `fixtures/program.txt` 的三行语法仍然兼容（见 `test/lang.test.mjs`）。

## 编译期三级判定

`compileProgram` 对每个 `observe` 给出且仅给出一个判定：

| 判定 | 触发条件 | 含义 |
| --- | --- | --- |
| `BAND_LIMITED_SAFE` | 源频带完全落在输出奈奎斯特内，折叠后只有基带像 | 频带本身足以推断不混叠，允许无滤波直接抽取 |
| `FILTER_GUARANTEED` | 存在异区混叠，但登记/设计的滤波器有证据压制，且时延、空间预算装得下 | 增加滤波才可保证，附有证延迟与两种落地方案 |
| `UNREPRESENTABLE` | 保真带超出输出奈奎斯特；或合格滤波器的延迟/历史超出 `target`/`delay` 预算 | 当前端在时延与空间内没有表示，附具体原因 |

滤波器证据分两档，编译器显式区分：

- **tone 级**：只在登记的离散频率上验证（fixtures 的 `anti`）。有效频带仅限这些音调，
  其余混叠区作为 `residualZones` 列出，结论不能外推到整条保真带。
- **band 级**：自动设计的 Hamming 窗 sinc 低通，在全频带扫描实测通带波纹与阻带衰减
  （过渡带不参与判定），通过后整条保真带有效。

## 两种等价落地方式

对 `FILTER_GUARANTEED` 的观察，编译器同时给出：

1. **源端滤波（sourceFilter）**：快速源端做整带 FIR，只把低频值交给慢端，源端保留
   长度 L 的环形状态。
2. **源窗保留 + 接端多相重组（polyphase）**：源端只保留有界原始样本窗（长度 L），
   接端按恒等式
   `y[n'] = Σ_r Σ_j h[r+jM]·window[r+jM]`
   重组。`test/runtime.test.mjs` 用非对称系数在全部相位上数值核对两种方式逐点相等
   （误差 < 1e-12）。

### 有证延迟

线性相位 FIR 的群延迟恒为 `(L-1)/2`。端到端认证延迟取

`certifiedLatency = 等待窗(L-1) + 输出相位排程 p`（源 tick）

并同时给出秒数。fixtures 中 slow（p=0）= 2 tick、shift（p=1）= 3 tick，均满足 desk 的 3 tick 预算。

### 同滤波器、不同相位不能复用值

两个观察即使共享滤波器、输出频率相同，只要源相位不同，等待窗对齐的样本就不同。
编译器给每个观察发放包含滤波器 id、源、抽取比与相位的 **复用键**
（`anti|arm|M=3|p=0` 与 `...|p=1`），键不同即不得复用对方的输出或滤波状态。

## 信任模型：暖机、跨越、可信

每个输出带三态信任标记，告警只接受 `settled`：

- `warmup`：冷启动缺滤波历史，等待窗（L 个连续样本）未填满，输出含零填充初态，结论待观察。
- `crossing`：跨越不连续窗口。gap 清空连续性计数，等待窗重新被同一连续段样本填满前，
  窗口内含缺口，输出暂不可信。
- `settled`：整个等待窗都来自同一连续段的真实样本，输出在滤波器认证范围内可信。

## 源中断与下一段接入

播放器可 `exportHandoff` 导出有界样例（窗口 + 连续性计数 + taps 校验和），
下一段用 `Player.fromHandoff` 复用。回放报告 `handoff` 演练两条路径：

- **带交接样例**：历史样例可复用，但 gap 已清零连续性，等待窗填满前仍标 `crossing`；
  历史只有在“无 gap 的连续接入”时才能直接产出 `settled`。
- **冷启动（样例丢失）**：缺滤波历史，同样在等待窗填满前 `crossing`，保真结论挂起。
- `crossingCurve` 逐样本给出 `crossing → settled` 的恢复临界点。

## 告警审计

`AlertMonitor` 在慢播放器序列上按固定窗口求 RMS，越阈值即触发：

- 非 `settled` 输出进入 `skipped`，绝不参与告警；
- 每次触发回带 **有效频带**（tone/band 级，含未覆盖区）与 **有证延迟**；
- `displayDeadlineTick/Seconds` 给出固定显示时限（`deadline` 以输出 tick 计）。

## 目录与命令

```
src/lang/      词法、递归下降语法
src/dsp/       表达式求值、频带折叠/混叠、FIR 测量与设计、多相拆分、编译决策
src/runtime/   三种播放器、信号/事件流、告警监测、回放与交接演练
programs/      workbench.osl（主规程）、verdicts.osl（三级判定对照）
test/          node:test 测试（与根目录既有测试一并运行）
```

```bash
node --test                  # 全部 32 个测试（含既有 5 个）
node src/cli.mjs demo        # 端到端中文演示
node src/cli.mjs compile programs/workbench.osl --tones 1,5
node src/cli.mjs replay fixtures        # 完整回放 JSON
```

仅依赖 Node.js 标准库，无第三方依赖。
