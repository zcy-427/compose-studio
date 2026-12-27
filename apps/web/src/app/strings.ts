export const messages = {
  'zh-CN': {
    workspace: '工作空间', folders: '工作目录', name: '目录名称', access: '访问权限', status: '挂载状态',
    online: '可用', offlineRoot: '离线', RO: '只读', RW: '读写', refresh: '刷新',
    empty: '尚未授权工作目录', guide: '如何添加目录',
    hint: '在部署端挂载存放 Compose 文件的目录，然后重新启动工作台。',
    step1: '在 deploy/roots.json 中声明目录：', step2: '在 Compose 的 studio.volumes 下添加只读挂载，替换左侧路径：',
    step3: '在仓库根目录执行以下命令，再刷新本页：',
    prefs: '实例偏好', language: '语言', theme: '外观', light: '浅色', dark: '深色',
    hide: '收起偏好面板', show: '展开偏好面板', shared: '偏好保存在此实例，所有设备共享。',
    local: '本机访问', password: '密码访问', proxy: '代理访问', logout: '退出', unlock: '解锁工作空间',
    secret: '实例密码', invalid: '密码错误或会话已失效，请重试。', loading: '正在连接实例…',
    offline: '无法连接实例服务', database: '数据库暂不可用', conflict: '偏好已在其他设备更改，请刷新后重新选择。',
    unknown: '无法读取实例状态', denied: '访问已失效，请重新连接。', retry: '重新连接',
    pending: '正在保存…', unsure: '尚未确认偏好已保存，请重新连接后核对。'
  },
  en: {
    workspace: 'Workspace', folders: 'Working directories', name: 'Directory', access: 'Access', status: 'Mount status',
    online: 'Available', offlineRoot: 'Offline', RO: 'Read only', RW: 'Read and write', refresh: 'Refresh',
    empty: 'No directories authorized', guide: 'How to add a directory',
    hint: 'Mount a directory containing Compose files on the host, then restart Studio.',
    step1: 'Declare the directory in deploy/roots.json:', step2: 'Add a read-only mount to studio.volumes, replacing the path on the left:',
    step3: 'Run this from the repository root, then refresh:',
    prefs: 'Instance preferences', language: 'Language', theme: 'Appearance', light: 'Light', dark: 'Dark',
    hide: 'Collapse preferences', show: 'Expand preferences', shared: 'Preferences are shared across devices on this instance.',
    local: 'Local access', password: 'Password access', proxy: 'Proxy access', logout: 'Sign out', unlock: 'Unlock workspace',
    secret: 'Instance password', invalid: 'Incorrect password or expired session. Try again.', loading: 'Connecting…',
    offline: 'Instance unreachable', database: 'Database unavailable', conflict: 'Preferences changed on another device. Refresh and choose again.',
    unknown: 'Could not read instance status', denied: 'Access expired. Reconnect to continue.', retry: 'Reconnect',
    pending: 'Saving…', unsure: 'Save unconfirmed. Reconnect to check your preferences.'
  }
}
export type Copy = typeof messages.en
