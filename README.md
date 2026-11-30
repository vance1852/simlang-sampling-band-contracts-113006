# 周期观察的采样频带类型与降采样编译

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。

## 交换约定

band 用合成频率。filter 为登记的 FIR 实现。taps 按当前样本到最早样本排列，need 为所需连续样本数，表示等待窗的 delay 以源 tick 为单位。源可执行完整滤波，desk 可分相等价求值。gap 表示观测不连续。

## 读取资料

fixtures/wire.json 含两次 TCP 连接的分片，十六进制内容拼接后为 UTF-8 的换行分隔 JSON。测试只用回环地址重新传送字节。channel 标明记录种类，session 是来源局部键，record 为原记录。分片边界没有消息含义。

使用 Node.js 24.22.2 和标准库。运行 node --test 核对输入及回环通信，运行 node input.mjs 查看输入摘要。读取入口也接受同结构资料目录。manifest.json 保存规程和记录原件的 SHA-256。
