# 实例共享偏好

用户更换语言、主题和面板状态，换一个浏览器仍能看到上次保存的选择。

## Sub-features

- `preferences-language`：在简体中文与 English 之间切换。
- `preferences-theme`：切换浅色和深色。
- `preferences-panel`：收起并重新展开面板。
- `preferences-persistence`：另一浏览器或重建后的实例读回相同设置。

## How to get to it (user POV)

首页右侧“实例偏好”选择语言和外观。用顶栏“收起偏好面板”或“展开偏好面板”切换面板。另开浏览器访问同一实例。

## Driving it with Playwright

按 [Launch](../SKILL.md#launch) 运行 `run` 或 `editor`。对照 `03-dark`、`04-reopened`、`05-restored` 及同名 ARIA 快照，在 `proof.jsonl` 中区分点击、保存与跨浏览器读回。实例重建后的持久性只看完整回归的 `New browser, persistence and mount permissions OK`。

## Gotchas

- 点击 English 后要使用英文按钮名。顶栏图标的名称随当前开合状态改变。
- 刷新页面不能替代独立上下文。完整回归用旧修订验证 409，不能将该请求计作一次保存成功。
