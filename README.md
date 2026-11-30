# 周期观察的采样频带类型与降采样编译

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。

## 交换约定

band 用合成频率。filter 为登记的 FIR 实现。taps 按当前样本到最早样本排列，need 为所需连续样本数，表示等待窗的 delay 以源 tick 为单位。源可执行完整滤波，desk 可分相等价求值。gap 表示观测不连续。

## 读取资料

fixtures/wire.json 含两次 TCP 连接的分片，十六进制内容拼接后为 UTF-8 的换行分隔 JSON。测试只用回环地址重新传送字节。channel 标明记录种类，session 是来源局部键，record 为原记录。分片边界没有消息含义。

使用 Node.js 24.22.2 和标准库。运行 node --test 核对输入及回环通信，运行 node input.mjs 查看输入摘要。读取入口也接受同结构资料目录。manifest.json 保存规程和记录原件的 SHA-256。

## 观察信号语言（OSL）

在上述交换约定之上实现的完整语言、采样适配编译与本地回放：语言声明频带、源相位、
滤波前后保真内容、抽取与目标带；编译器在编译期区分“频带足以推断不混叠 / 需增加滤波
才可保证 / 当前端在时延与空间内无表示”，并给出源端滤波与多相重组两种等价方案、
有证延迟与复用键；回放按实际采样时刻标记 warmup/crossing/settled，审计告警的有效
频带与固定显示时限，并演练源中断后下一段接入的样例复用。

- 设计与用法：见 [docs/OSL.md](docs/OSL.md)
- 规程示例：programs/workbench.osl、programs/verdicts.osl
- 运行：`node src/cli.mjs demo`（端到端演示）、`node src/cli.mjs compile <规程>`、
  `node src/cli.mjs replay fixtures`；测试在 `node --test` 中一并运行。
