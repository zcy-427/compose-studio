# 访问工作空间

用户按实例配置从本机直接进入、输入密码解锁或经受信任代理进入。退出或超时后，旧会话不应继续读取数据。

## Sub-features

- `access-local`：本机可进入，伪造转发来源不能读取目录。
- `access-password`：错误密码被拒，正确密码只解锁当前会话。
- `access-logout`：主动退出后旧会话失效。
- `access-expiry`：闲置超时后须再次解锁。
- `access-proxy`：通过测试网关可进入，直连不可绕过代理。

## How to get to it (user POV)

本机模式打开首页。密码模式在“实例密码”输入框输入后点“解锁工作空间”，从右上角“退出”结束会话。代理模式使用网关地址，不直接访问后端。

## Driving it with Playwright

Preconditions: 运行 `npm run verify`。由脚本在独立卷上设置虚构密码、一分钟超时、测试网关和动态端口。沿用前面保存的英文偏好。

- **本机。** 确认空工作空间可进入，伪造转发来源的 roots 请求被拒。见 `Local workspace, CSRF, settings revision and preferences OK`。
- **解锁。** 锁定时 settings 和 roots 均不可读。`locked.locator('input').fill(value)` 后 `click(locked, '解锁工作空间')`。先看到“密码错误或会话已失效，请重试。”，再用脚本准备的正确值进入 Workspace。另一新上下文仍被拒绝。
- **退出与过期。** `click(locked, 'Sign out')` 后回到“实例密码”，旧会话不能读 settings。再次解锁，进入开发目录的 worker 并开始编辑。闲置 62 秒后 roots 返回 401 或 403，“End editing”消失，后台续期不延长登录。见 `Password, logout and idle expiry OK`。
- **代理。** `trusted.goto(gateway)` 后出现 Workspace；无上游认证的请求得到 401，直连实例的 roots 请求被拒。见 `Reverse proxy and direct access denial OK`。核对所有阶段与最终退出码。

## Gotchas

- 独立取证只有本机模式；它不能替代密码与代理检查。密码测试等待期保留工作台的正常续期，不运行额外探活或刷新。
- 不记录请求头、Cookie、密码、令牌或浏览器状态。上游身份是受控测试凭证，不能据此声称真实身份提供商可用。
