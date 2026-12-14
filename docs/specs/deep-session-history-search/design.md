# Design — Deep session history search

## Current failure

- `sessionHistory` 每工作区最多保留 50 条，因此更早 sidecar 不会到 renderer。
- 每条 renderer preview 最多只有首 4 + 尾 4 条消息，因此会话中段正文也无法由前端过滤命中。

## Search path

1. 空查询继续使用现有 renderer 最近历史，保证菜单秒开。
2. 非空查询 debounce 后调用新的内部历史搜索 bridge。
3. 主进程按需加载或重建 `session-history/catalog.json` 清单与
   `maintenance/session-history-catalog/catalog-segment-*.json` 轻量分段。目录只保存轻量
   摘要、sidecar 文件名和隐藏键，不保存消息正文。
4. 先匹配摘要，未命中时最多并发读取 4 个归档，只检查消息 `content`。目录满后因 capacity 跳过的文件在首次搜索时补读并缓存轻量摘要；损坏或超过安全大小的文件仍跳过。摘要命中的文件只为去重后返回的那一页补查正文，不为宽泛的工作区、模型名查询读取全部归档。
5. 内部结果返回最新 100 条轻量摘要及总命中数，与本地即时结果合并。默认页还列出外部历史的摘要命中，只有同一 provider、同一会话已在内部命中列表中才隐藏外部项。外部历史页仍可单独查看。

## 正文定位

- 列表响应单独携带命中词、前后短文本和消息标识。预览与完整归档复用同一提取函数。若同一归档同时出现在两批结果中，保留本地消息及完整归档的首次命中。
- 仅点片段时向恢复请求传定位信息。优先核对消息 ID，重建 ID 时用时间和原文校验。恢复仍保留末 500 条消息；更早的目标仅额外读取该条供界面显示，不替换尾部，不送给模型。
- 新卡首次显示时展开必要的历史并定位，用户随后仍可自由滚动。一次性定位信息跟随本次恢复的消息数组，不写入持久数据。

## Catalog lifecycle

- 首次打开内部历史且目录缺失时，以硬性文件数/字节数/时间预算切片扫描 sidecar；普通
  启动不等待这件事。已知文件名写入小清单，后续新增归档只跑增量切片。
- 新归档写 sidecar 后，如果目录已经存在则增量 upsert。
- 恢复历史后，通过显式 bridge 记录隐藏 entry/session key。相同 provider session 再次归档时解除该 session key 的隐藏状态。
- 目录写入采用临时文件 + rename，失败时搜索可以回退到重新扫描。

## Safety and performance

- 只返回当前工作区的结果。先匹配，再按 provider 和 session id 保留最新命中副本，避免较新的未命中副本挡住旧记录。
- 文件读取使用固定并发，不 `Promise.all` 无上限打开数千文件。
- 输入停顿 250ms 后查询；不缓存正文。
- 旧请求由 renderer request id 丢弃，避免快速输入时结果倒灌。
