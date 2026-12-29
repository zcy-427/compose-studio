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

Preconditions: 按 [Launch](../SKILL.md#launch) 对目标工作树运行 `run` 或 `editor`，Doctor 返回初始偏好 zh-CN、light、expanded。

- **语言。** 点击 `getByRole('button', {name:'English', exact:true})`，标题变为 Workspace。核实 PATCH settings 成功，GET 读回 en 且修订增加。
- **外观。** 点击 Dark，检查 `html[lang=en][data-theme=dark]` 和 Dark 按钮的 pressed 状态。看 `03-dark.png` 与同名 ARIA 快照。
- **面板和读回。** 点击 Collapse preferences，等待 Expand preferences。关闭本页，新浏览器上下文进入同一地址；`04-reopened` 应显示英文、深色、收起面板。读回相同修订和偏好。
- **反向操作。** 点击 Expand preferences、Light、简体中文，检查 `05-restored` 和操作记录。六次点击应各有一次成功 PATCH 及递增修订，最后恢复初始三项值。
- **实例重建。** 运行 `npm run verify`。保留卷重建并换浏览器，等待 `New browser, persistence and mount permissions OK`，证明设置不只存在原浏览器中。

## Gotchas

- 点击 English 后要使用英文按钮名。顶栏图标的名称随当前开合状态改变。
- 刷新页面不能替代独立上下文。完整回归用旧修订验证 409，不能将该请求计作一次保存成功。
